/**
 * Contract: SubAgentCoordinator — background sub-agent spawn / resume, single-turn drive, finalize /
 * stop / teardown with owner-globals restore, record retention, TaskOutput waiters and emit
 * interception (the emit path never finalizes). Invariants:
 * - waiters resolve exactly once
 * - owner globals are restored BEFORE the parent turn resumes
 * - finalize is idempotent
 */
import type { TaskRegistry } from './TaskRegistry'
import type { AgentRuntimeWorkerHandle } from './AgentRuntimeWorkerHandle'
import type {
  AgentRuntimeWorkerInitPayload,
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
} from './workerProtocol'
import type { SessionWorkerInboundMessage } from './sharedWorkerProtocol'
import type { BrowserLlmSelection } from '../bridge/protocol/nexus_llm'
import type { BrowserConversationStorageBackend } from '../../sessions/sessionStore'
import { setConversationStore } from '../../sessions/sessionStore'
import { installProcessFs } from '../../utils/fs/runtimeFs'
import {
  createSidechainAgentId,
  setActiveSidechainStore,
} from '../../utils/sidechainTranscripts'
import { mintTaskHandle } from '../../backgroundTasks/taskId'
import {
  taskFileFromFinishedRecord,
  taskFileFromRunState,
} from './subAgentTaskFile'
import type { SubAgentSpawnParams } from '../../team/subAgentSpawner'
import {
  subAgentLoopId,
  type SubAgentStopResult,
  type SubAgentResumeResult,
} from '../../team/subAgentController'
import {
  MAX_SUBAGENT_DEPTH,
  MAX_FINISHED_SUBAGENTS,
  MAX_SUBAGENT_CHANGE_DETAILS,
  type SubAgentRunState,
  type FinishedSubAgentRecord,
  type OwnerRuntimeGlobals,
  type NexusTaskDeliveryResult,
  type SubAgentReportSettlement,
  type SubAgentResult,
} from './taskTypes'
import {
  subAgentRunStats,
  extractFinalAssistantText,
  isSubAgentSessionId,
  finishedRecordToSnapshot,
  projectSubAgentTranscript,
  resolveTaskOrigin,
  type TaskOriginLink,
} from './taskProjection'
import type { NexusAgentChangeSection } from '../bridge/protocol/ui'
import { routedViaOfRow } from '../../models/drivers/providerRouter'
import {
  byTurnStartDesc,
  toTurnDiffMeta,
  type TurnFileChange,
  type TurnFullDiff,
} from '../../utils/turnDiffs'

/** The parent's result for a background sub-agent stopped by the person's Deny (F-13). */
export const SUBAGENT_STOPPED_BY_DENIAL =
  'Stopped: the user denied a permission request from this sub-agent, so it was stopped before it finished. It returned no report.'

// --- Types ---

export type SubAgentSnapshot = {
  sessionId: string
  status: 'running' | 'success' | 'error' | 'stopped'
  description: string
  taskType?: 'local_agent' | 'local_bash' | 'local_supershell' | 'local_plugin'
  output: string
  exitCode?: number | null
  startedAt: number
  updates?: number
  lastActivityAt?: number
  agentType?: string
  /** A running sub-agent between turns: its background shells still running. */
  awaitingShells?: number
}

export type SubAgentListEntry = {
  sessionId: string
  status: 'running' | 'success' | 'error' | 'stopped'
  description: string
  agentType?: string
  startedAt: number
  updates?: number
  loopId?: string
}

type WaiterResolver = (snap: SubAgentSnapshot | null) => void

/**
 * The PARENT session's own project binding, read from its committed init
 * (not from `lastInitTemplate`, which is whichever UI session booted LAST).
 * `cwd` is set only when the parent's working dir has diverged from its
 * project root — i.e. the parent is itself worktree-isolated — so a nested
 * spawn stays in that worktree.
 */
export type ParentSessionBinding = {
  projectRoot?: string
  templateType?: string
  cwd?: string
}

// --- Host interface ---

export interface SubAgentHost {
  getSnapshot(sessionId: string): SubAgentSnapshot | null
  stop(sessionId: string): void
  // --- Lifecycle capabilities ---
  /** The reusable UI init payload; null before any UI session booted. */
  getInitTemplate(): AgentRuntimeWorkerInitPayload | null
  /** The parent session's LIVE model selection (not the boot template's). */
  getParentModelSelection(spawnerSessionId: string): BrowserLlmSelection | null
  /**
   * The parent's own projectRoot / templateType / worktree cwd, or null when
   * the parent has no live entry. The init template is a per-realm
   * "most recent UI boot" snapshot, so a sub-agent that inherited its
   * projectRoot/templateType from it ran in whichever project the user
   * opened LAST — not the parent's. The parent's binding overrides those
   * fields on spawn and resume.
   */
  getParentSessionBinding(spawnerSessionId: string): ParentSessionBinding | null
  /** The parent's captured per-runtime globals (falling back to the parent
   *  worker's live report — never the shared process slot). */
  getOwnerGlobals(spawnerSessionId: string): OwnerRuntimeGlobals | undefined
  /** Route + stamp the run's per-session storage backend. */
  prepareWorkerStorage(
    sessionId: string,
    payload: AgentRuntimeWorkerInitPayload,
    spawnerSessionId?: string,
  ): BrowserConversationStorageBackend | null
  /** Allocate a worker via the SessionWorkerFactory recipe. */
  createWorker(
    sessionId: string,
    backend: BrowserConversationStorageBackend | null,
  ): { worker: AgentRuntimeWorkerHandle; instanceId: string }
  /** Register the background-run session entry (no ports). `binding` is the
   *  run's own projectRoot / templateType, so a sub-agent that spawns a
   *  sub-agent of its own is a parent `getParentSessionBinding` can answer for. */
  registerSessionEntry(
    sessionId: string,
    worker: AgentRuntimeWorkerHandle,
    instanceId: string,
    binding?: { projectRoot?: string; templateType?: string },
  ): void
  getSessionWorker(sessionId: string): AgentRuntimeWorkerHandle | undefined
  /** Synchronous entry removal + delivery drop + async dispose. */
  reapSessionEntry(sessionId: string): void
  /** Unified disposal (fire C++ stop, clear ports, await dispose, delete). */
  disposeManagedSession(
    sessionId: string,
    opts: { fireStop: boolean },
  ): Promise<void>
  /** Queue a finished result for delivery into the parent turn. */
  deliverTaskResult(
    spawnerSessionId: string,
    result: NexusTaskDeliveryResult,
  ): void
  /** Route a live run's `worker.bridgeRequest` to the host bridge. */
  routeBridgeRequest(sessionId: string, payload: unknown): void
  scheduleSummary(): void
  /** Best-effort write of the sub-agent's on-disk `task.json` (see
   *  subAgentTaskFile.ts) — the restart-restore seed. Never awaited. */
  persistSubAgentTaskFile(
    spawnerSessionId: string,
    sessionId: string,
    json: string,
  ): void
  /**
   * A run reached its terminal record (finished, failed or stopped): ask the
   * owning session's hooks about its report. `parentAgentId` is the public id
   * of the sub-agent that launched it, absent for a session's own. Undefined
   * when nothing is to be asked; the promise never rejects. Optional.
   */
  reportSubAgent?(
    record: FinishedSubAgentRecord,
    parentAgentId: string | undefined,
  ): Promise<SubAgentReportSettlement> | undefined
  /** The file changes of a sub-agent owned by `ownerSessionId` changed. */
  agentChangesChanged?(ownerSessionId: string): void
  /** Running background shells the session owns. Absent = none are tracked. */
  runningShellCount?(sessionId: string): number
  /** Public task ids of the background shells the session owns that are
   *  still running. */
  runningShellTaskIds?(sessionId: string): string[]
  /** Whether a task result is queued for the session. */
  hasTaskNotifications?(sessionId: string): boolean
  /** Take every task result queued for the session as one notification
   *  prompt, or null when none is queued. */
  takeTaskNotifications?(sessionId: string): string | null
  /** Move every task result queued for `fromSessionId` to `toSessionId`'s queue. */
  handOverTaskResults?(fromSessionId: string, toSessionId: string): void
  /** Kill the background shells the session owns (a stopped run). */
  stopOwnedShells?(sessionId: string): void
  /** Poll the session's running shells at the normal cadence until the
   *  returned release is called. */
  holdShellPolling?(sessionId: string): () => void
}

/** Install one runtime's process-global singletons. No-op without a snapshot. */
function installRuntimeGlobals(globals: OwnerRuntimeGlobals | undefined): void {
  if (!globals) return
  installProcessFs(globals.fs)
  if (globals.conversationStore) setConversationStore(globals.conversationStore)
  setActiveSidechainStore(globals.sidechainStore)
}

// --- Coordinator ---

export class SubAgentCoordinator {
  private readonly waiters = new Map<string, WaiterResolver[]>()
  /** Terminal records whose report is still with the hooks, by native id:
   *  waiters and the parent read the record once it settled. */
  private readonly reportsSettling = new Map<string, { settled: Promise<void>; after: Array<() => void> }>()
  /** Live runs a waiter holds the result of (`holdResult`), by native id. */
  private readonly holds = new Map<
    string,
    { count: number; consumed: boolean; withheld?: { spawnerSessionId: string; result: NexusTaskDeliveryResult } }
  >()
  // Per-sub-agent abort controllers. Aborting one fires a
  // `worker.interrupt` at the sub-agent's worker; used by `TaskStop` and the
  // parent-close cascade to stop orphaned in-flight sub-agents. Removed on
  // completion.
  private readonly aborts = new Map<string, AbortController>()
  private readonly pendingTeardowns = new Map<string, Promise<void>>()
  /** Runs between turns, woken by a shell result or the last shell ending,
   *  by native id. */
  private readonly shellWaits = new Map<string, () => void>()

  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly registry: TaskRegistry<any, any>,
    private readonly host: SubAgentHost,
  ) {}

  // --- Registry narrowing (local mirrors of the Manager accessors) ---

  private agentTask(id: string): SubAgentRunState | undefined {
    return this.registry.getLiveByType(id, 'local_agent')
  }

  private finishedAgent(id: string): FinishedSubAgentRecord | undefined {
    return this.registry.getFinishedByType(id, 'local_agent')
  }

  // --- Waiter management ---

  /**
   * Park a resolver for a sub-agent's terminal snapshot. Called by
   * waitForCompletion; resolved by recordFinishedSubAgent or cascade.
   */
  addWaiter(sessionId: string, resolver: WaiterResolver): void {
    const list = this.waiters.get(sessionId) ?? []
    list.push(resolver)
    this.waiters.set(sessionId, list)
  }

  /**
   * Remove a specific resolver (e.g. on timeout). Preserves co-waiters.
   */
  removeWaiter(sessionId: string, resolver: WaiterResolver): void {
    const remaining = (this.waiters.get(sessionId) ?? []).filter(r => r !== resolver)
    if (remaining.length > 0) this.waiters.set(sessionId, remaining)
    else this.waiters.delete(sessionId)
  }

  /**
   * Resolve + reap all parked waiters for a session. Called by
   * recordFinishedSubAgent (terminal record) and cascade (parent close).
   */
  resolveWaiters(sessionId: string): void {
    const waiters = this.waiters.get(sessionId)
    if (!waiters) return
    this.waiters.delete(sessionId)
    const snap = this.host.getSnapshot(sessionId)
    for (const resolve of waiters) resolve(snap)
  }

  hasWaiters(sessionId: string): boolean {
    return this.waiters.has(sessionId)
  }

  // --- Queries ---

  /**
   * Enumerate background sub-agents launched from `spawnerSessionId`:
   * in-flight runs first (oldest-running first), then terminal records
   * (most-recently-finished first).
   */
  list(spawnerSessionId: string): SubAgentListEntry[] {
    const running: SubAgentListEntry[] = []
    for (const run of this.registry.liveByType('local_agent')) {
      if (run.spawnerSessionId !== spawnerSessionId) continue
      running.push({
        sessionId: run.taskId ?? run.sessionId,
        loopId: subAgentLoopId(run.sessionId),
        status: 'running',
        description: run.description,
        agentType: run.agentType,
        startedAt: run.startedAt,
        updates: run.messages?.length ?? 0,
      })
    }
    const finished: SubAgentListEntry[] = []
    for (const rec of this.registry.finishedByType('local_agent')) {
      if (rec.spawnerSessionId !== spawnerSessionId) continue
      finished.push({
        sessionId: rec.taskId ?? rec.sessionId,
        loopId: subAgentLoopId(rec.sessionId),
        status: rec.status,
        description: rec.description,
        agentType: rec.agentType,
        startedAt: rec.startedAt,
      })
    }
    // Running first (oldest-running first), then finished (most-recent first).
    running.sort((a, b) => a.startedAt - b.startedAt)
    finished.sort((a, b) => b.startedAt - a.startedAt)
    return [...running, ...finished]
  }

  // --- Wait ---

  /**
   * Block until a sub-agent reaches a terminal state, or resolve with its
   * current snapshot after `timeoutMs`. Resolves null for an unknown id.
   * `signal` (the calling turn's abort) unblocks immediately AND stops the
   * sub-agent on Stop.
   */
  waitForCompletion(
    sessionId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<SubAgentSnapshot | null> {
    const initial = this.host.getSnapshot(sessionId)
    if (!initial) return Promise.resolve(null)
    if (initial.status !== 'running') return this.onceReported(sessionId)
    if (signal?.aborted) {
      this.host.stop(sessionId)
      return this.onceReported(sessionId)
    }
    return new Promise((resolve) => {
      let settled = false
      const finish = (snap: SubAgentSnapshot | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.removeWaiter(sessionId, finish)
        resolve(snap)
      }
      // A record whose report is with the hooks resolves the parked waiter
      // when it settles.
      const finishNow = (): void => {
        if (!this.reportsSettling.has(sessionId)) finish(this.host.getSnapshot(sessionId))
      }
      const onAbort = (): void => {
        this.host.stop(sessionId)
        finishNow()
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.addWaiter(sessionId, finish)
      const timer = setTimeout(finishNow, timeoutMs)
    })
  }

  /** Settles when the hooks answered about the ended run's report; undefined
   *  when none is being asked. */
  reportSettled(sessionId: string): Promise<void> | undefined {
    return this.reportsSettling.get(sessionId)?.settled
  }

  /** The snapshot of a run that ended, read once its report settled. */
  private onceReported(sessionId: string): Promise<SubAgentSnapshot | null> {
    const settling = this.reportsSettling.get(sessionId)
    if (!settling) return Promise.resolve(this.host.getSnapshot(sessionId))
    return settling.settled.then(() => this.host.getSnapshot(sessionId))
  }

  // --- Spawn / resume lifecycle ---

  /**
   * Spawn a background, worker-hosted sub-agent; returns its taskId synchronously (the parent does not
   * block) and its final text is delivered as a later parent turn. Null with no init template or at the
   * depth cap.
   */
  spawn(params: SubAgentSpawnParams): string | null {
    const template = this.host.getInitTemplate()
    if (!template) return null
    const {
      spawnerSessionId,
      prompt,
      description,
      agentType,
      systemPrompt,
      model,
      modelProviderId,
      modelThinkingTier,
      allowTools,
      disallowTools,
      declaredMode,
      projectRoot,
      cwd,
      onCleanup,
      forkSeedMessages,
      forkExactTools,
      forkNotOffered,
      routineOriginId,
      background,
    } = params

    // Recursion cap. A top-level UI parent is absent from the live map
    // (depth 0); a sub-agent spawning a sub-agent is depth+1 (its own run
    // state is still live when its tool fires). Reject runaway nesting.
    const parentDepth = this.agentTask(spawnerSessionId)?.depth ?? 0
    if (parentDepth >= MAX_SUBAGENT_DEPTH) return null

    const agentId = params.agentId ?? createSidechainAgentId(agentType ?? description ?? 'subagent')
    const sessionId = `subagent-${agentId}`
    // Public kind-prefixed task id (`a…`) — the model/drawer/control handle returned
    // to the SpawnAgentTool. The worker/storage/routing all keep the native `sessionId`
    // (`subagent-…`); the registry indexes `taskId → sessionId`.
    const taskId = mintTaskHandle('local_agent')

    // A sub-agent without `model` runs on the PARENT's live selection (the template only holds the boot
    // model); an explicit `model` wins.
    const parentSelection = this.host.getParentModelSelection(spawnerSessionId)
    // A TIER-resolved spawn (`modelProviderId` set — the Agent tool's
    // `model: 'fast'|'balanced'|'best'` param) carries the full pair so the
    // worker takes the exact requestedSelection path, plus the parent's live
    // selection as `modelFallbackSelection`: if the requested pair is not
    // enabled in the live catalog, resolution falls back to the PARENT's
    // model — a tier request must never land on a third, unrelated model
    // (the bare-id path below keeps its historical defaultSelection
    // fallback).
    const modelOverride: Partial<AgentRuntimeWorkerInitPayload> = model
      ? modelProviderId
        ? {
            userSpecifiedProviderId: modelProviderId,
            userSpecifiedModel: model,
            // A USER pin's declared effort (specific policy / dictionary
            // pin). Plain tier spawns omit it and boot the model's catalog
            // default tier.
            ...(modelThinkingTier
              ? { userSpecifiedThinkingTier: modelThinkingTier }
              : {}),
            ...(parentSelection ? { modelFallbackSelection: parentSelection } : {}),
          }
        : { userSpecifiedModel: model }
      : parentSelection
        ? {
            userSpecifiedProviderId: parentSelection.providerId,
            userSpecifiedModel: parentSelection.modelId,
            ...(parentSelection.thinkingTier
              ? { userSpecifiedThinkingTier: parentSelection.thinkingTier }
              : {}),
          }
        : {}
    // The model this run effectively boots on (for the detail view's "Model"
    // line): the explicit `model` when set, else the inherited parent selection.
    // This is the spawn-time GUESS — `setModel` refreshes it with the
    // selection the worker actually applied (catalog fallback truth).
    const effectiveModel = model ?? parentSelection?.modelId
    // The effort this run boots on (for the detail view's "Effort" line): a
    // tier-resolved spawn's declared tier wins; an inherited run shows the
    // parent's live tier. Absent when the run uses the model's catalog default.
    const effort = modelThinkingTier ?? parentSelection?.thinkingTier
    // Project binding comes from the PARENT, not the template. The template
    // is the most recent UI `worker.init` of ANY session, so with two projects
    // open a sub-agent spawned from A ran in B's project on B's template. An
    // explicit worktree `projectRoot` (canonical repo root) still wins; no
    // live parent (test seeds, a spawn racing its parent's teardown) keeps
    // the template's fields as before.
    const parent = this.host.getParentSessionBinding(spawnerSessionId)
    const boundProjectRoot = projectRoot ?? parent?.projectRoot
    const boundCwd = cwd ?? parent?.cwd

    const initPayload: AgentRuntimeWorkerInitPayload = {
      ...template,
      sessionId,
      // Fresh isolated context: a named subagent_type's own system prompt
      // REPLACES the default. The model comes from `modelOverride` above — an
      // explicit `model` wins, else the parent's LIVE selection (not the stale
      // boot model frozen in the template).
      ...(systemPrompt ? { customSystemPrompt: systemPrompt } : {}),
      ...modelOverride,
      // Per-agent tool scope — applied worker-side in
      // createBrowserRuntime after dynamic tools are built. `isSubAgent` gates
      // the plan-tool strip there (a general-purpose subagent sets no
      // allow/deny, so the scope lists alone can't flag it as a subagent).
      isSubAgent: true,
      // Its tool calls pass the mods of the slot it runs under.
      modParentSessionId: spawnerSessionId,
      ...(allowTools ? { subAgentAllowTools: allowTools } : {}),
      ...(disallowTools ? { subAgentDisallowTools: disallowTools } : {}),
      ...(declaredMode ? { subAgentDeclaredMode: declaredMode } : {}),
      // Background FORK: seed the parent's conversation as the worker's initial
      // messages and keep the parent's exact tool pool, so the fork continues
      // the parent's context with a cache-compatible prefix (it boots from the
      // same template, so prompt + tools reconstruct the parent's).
      ...(forkSeedMessages ? { forkSeedMessages } : {}),
      ...(forkExactTools ? { forkExactTools: true } : {}),
      ...(forkNotOffered && forkNotOffered.length > 0 ? { forkNotOffered } : {}),
      // Its loop's `tool.offer` names the type.
      ...(agentType ? { subAgentType: agentType } : {}),
      // Worktree isolation: storage/memory stay on the repo root (`projectRoot`), only the cwd moves
      // (`cwdOverride`). With a live parent these OVERRIDE the template's values, `undefined` included.
      ...(parent
        ? { projectRoot: boundProjectRoot, templateType: parent.templateType }
        : boundProjectRoot
          ? { projectRoot: boundProjectRoot }
          : {}),
      ...(boundCwd ? { cwdOverride: boundCwd } : {}),
      // Own trace lineage; not a routine/teammate run.
      traceId: undefined,
      isHeadless: undefined,
      routineId: undefined,
      // ...but routine PROVENANCE is inherited, unlike the two fields above.
      // The sub-agent is not a routine session (no RoutineSignal, no headless
      // boot branch) yet its work is still the routine's, so the recursion
      // guard must see it: without this a routine could register more
      // routines simply by asking the Agent tool to.
      routineOriginId,
      isTeammate: undefined,
      teamName: undefined,
      teammateName: undefined,
    }

    const state: SubAgentRunState = {
      type: 'local_agent',
      taskId,
      spawnerSessionId,
      sessionId,
      agentId,
      description,
      agentType,
      prompt,
      messages: [],
      completed: false,
      depth: parentDepth + 1,
      ...(background ? { background: true } : {}),
      startedAt: Date.now(),
      lastActivityAt: Date.now(),
      systemPrompt,
      model,
      modelProviderId,
      effectiveModel,
      effort,
      allowTools,
      disallowTools,
      declaredMode,
      // The bound root (worktree repo root, else the parent's), so a resume
      // re-anchors on the same project even once the parent is gone.
      projectRoot: boundProjectRoot,
      routineOriginId,
      onCleanup,
      ...((boundCwd ?? boundProjectRoot) ? { workDir: boundCwd ?? boundProjectRoot } : {}),
    }
    this.launchWorker(sessionId, initPayload, state)
    return taskId
  }

  /**
   * Re-launch a FINISHED background sub-agent into its persisted transcript
   * with a follow-up `prompt` (`AgentResume`, G4). The resumed run keeps the original agent identity
   * (system prompt / model / tool scope / worktree) and depth, and delivers its
   * new result back to the original parent like any background sub-agent.
   */
  resume(publicId: string, prompt: string): SubAgentResumeResult {
    // `publicId` is the `a…` taskId; the worker/storage key is the native sessionId.
    const sessionId = this.registry.resolveNative(publicId)
    if (this.pendingTeardowns.has(sessionId)) {
      return { ok: false, reason: 'still_running' }
    }
    if (this.agentTask(sessionId)) {
      return { ok: false, reason: 'still_running' }
    }
    const rec = this.finishedAgent(sessionId)
    if (!rec) return { ok: false, reason: 'not_found' }
    const template = this.host.getInitTemplate()
    if (!template) return { ok: false, reason: 'unavailable' }
    // Same rule as `spawn`: the run's recorded root wins, else the parent's
    // own binding — never the template's, which may be another session's.
    const parent = this.host.getParentSessionBinding(rec.spawnerSessionId)
    const boundProjectRoot = rec.projectRoot ?? parent?.projectRoot

    const initPayload: AgentRuntimeWorkerInitPayload = {
      ...template,
      sessionId,
      ...(rec.systemPrompt ? { customSystemPrompt: rec.systemPrompt } : {}),
      ...(rec.model ? { userSpecifiedModel: rec.model } : {}),
      // Tier-resolved runs stored the provider pair — re-inject it so the
      // resume boots the exact same selection (no modelFallbackSelection on
      // resume: generic catalog resolution applies).
      ...(rec.modelProviderId ? { userSpecifiedProviderId: rec.modelProviderId } : {}),
      // Subagent resume — same plan-tool-strip gate as the fresh spawn above.
      isSubAgent: true,
      modParentSessionId: rec.spawnerSessionId,
      ...(rec.agentType ? { subAgentType: rec.agentType } : {}),
      ...(rec.allowTools ? { subAgentAllowTools: rec.allowTools } : {}),
      ...(rec.disallowTools ? { subAgentDisallowTools: rec.disallowTools } : {}),
      ...(rec.declaredMode ? { subAgentDeclaredMode: rec.declaredMode } : {}),
      ...(parent
        ? { projectRoot: boundProjectRoot, templateType: parent.templateType }
        : boundProjectRoot
          ? { projectRoot: boundProjectRoot }
          : {}),
      ...(parent?.cwd ? { cwdOverride: parent.cwd } : {}),
      traceId: undefined,
      isHeadless: undefined,
      routineId: undefined,
      // A resume continues the SAME logical run, so it keeps that run's
      // routine provenance (recorded at spawn) — the spawning turn is long
      // gone and cannot be re-read.
      routineOriginId: rec.routineOriginId,
      isTeammate: undefined,
      teamName: undefined,
      teammateName: undefined,
    }
    const state: SubAgentRunState = {
      type: 'local_agent',
      taskId: rec.taskId,
      spawnerSessionId: rec.spawnerSessionId,
      sessionId,
      agentId: rec.agentId,
      description: rec.description,
      agentType: rec.agentType,
      prompt,
      messages: [],
      completed: false,
      // Resuming continues the same logical run — it does NOT deepen nesting.
      depth: rec.depth,
      // A resumed run is not waited on: it reports to its parent when done.
      background: true,
      startedAt: Date.now(),
      lastActivityAt: Date.now(),
      systemPrompt: rec.systemPrompt,
      model: rec.model,
      // The finished record written when this run settles copies these off
      // the live state; dropping them here lost the provider pair and the
      // detail view's "Model" line on every resumed run.
      modelProviderId: rec.modelProviderId,
      effectiveModel: rec.effectiveModel,
      effort: rec.effort,
      ...(rec.servedBy ? { servedBy: rec.servedBy } : {}),
      allowTools: rec.allowTools,
      disallowTools: rec.disallowTools,
      declaredMode: rec.declaredMode,
      projectRoot: boundProjectRoot,
      // Keep the provenance on the live state too, so a SECOND resume (which
      // reads the record written when this one finishes) still carries it.
      routineOriginId: rec.routineOriginId,
      priorStats: rec.stats,
    }
    // No longer terminal — it's live again. (A fresh terminal record is written
    // when this resumed run finalizes.)
    this.registry.deleteFinished(sessionId)
    this.launchWorker(sessionId, initPayload, state)
    return { ok: true, sessionId: rec.taskId }
  }

  /**
   * Allocate the worker for a sub-agent run and drive its single turn (spawn and `AgentResume`; a
   * resume reuses the sessionId and rehydrates). Completion goes through `finalizeSubAgentRun`.
   */
  private launchWorker(
    sessionId: string,
    initPayload: AgentRuntimeWorkerInitPayload,
    state: SubAgentRunState,
  ): void {
    // Snapshot the PARENT's own captured globals (never the shared slot) for restore at the sub-agent's
    // terminal transition.
    state.ownerGlobals = this.host.getOwnerGlobals(state.spawnerSessionId)
    this.registry.registerLive(sessionId, state)
    // Index the public `a…` taskId → native sessionId (shared by spawn + resume;
    // a resume reuses the same taskId, so this is idempotent).
    this.registry.indexTaskId(state.taskId, sessionId)
    // Surface the new (or resumed) running sub-agent on the human-facing
    // Background Tasks drawer right away (UI-F1); coalesced by scheduleSummary.
    this.host.scheduleSummary()

    // Pass the parent so a sub-agent session nests under
    // `<spawnerSessionId>/subagents/` (covers both fresh spawn and AgentResume —
    // both reach here via `state.spawnerSessionId`).
    const backend = this.host.prepareWorkerStorage(
      sessionId,
      initPayload,
      state.spawnerSessionId,
    )
    // Restart-restore seed: record the run on disk as `running` now (routing
    // for its dir was just committed above), so a run the app's death kills
    // still restores — as `stopped`/interrupted — on the next start.
    this.host.persistSubAgentTaskFile(
      state.spawnerSessionId,
      sessionId,
      JSON.stringify(taskFileFromRunState(state)),
    )
    const { worker, instanceId } = this.host.createWorker(sessionId, backend)
    this.host.registerSessionEntry(sessionId, worker, instanceId, {
      ...(initPayload.projectRoot ? { projectRoot: initPayload.projectRoot } : {}),
      ...(initPayload.templateType
        ? { templateType: initPayload.templateType }
        : {}),
    })

    // Per-sub-agent abort: aborting interrupts the worker. Used
    // by `TaskStop` (G1) and the parent-close cascade to stop an in-flight run.
    const abort = new AbortController()
    this.aborts.set(sessionId, abort)
    abort.signal.addEventListener(
      'abort',
      () => {
        const w = this.host.getSessionWorker(sessionId)
        if (w) {
          void w.receiveFrame({
            type: 'worker.interrupt',
            sessionId,
            payload: {},
          } as SessionWorkerInboundMessage)
        }
      },
      { once: true },
    )

    // Single terminal authority: drive init + one turn using submitAndWait, compute ONE
    // terminal result, and finalize exactly once. The emit interceptor no
    // longer finalizes — it only accumulates stream events, marks
    // `completed`, and records a `worker.error` summary for this path to
    // consume — so the emit path can never reap the session while
    // executeSubmit is still unwinding.
    void (async () => {
      let terminal = await this.runSubAgentTurn(
        worker,
        sessionId,
        initPayload,
        state,
      )
      while (terminal.status === 'success' && !abort.signal.aborted) {
        if (this.runningShells(sessionId) === 0 && !this.host.hasTaskNotifications?.(sessionId)) break
        this.reportTurn(state, terminal.summary, this.host.runningShellTaskIds?.(sessionId) ?? [])
        if (!(await this.awaitShellResult(sessionId, state, abort.signal))) break
        const prompt = this.host.takeTaskNotifications?.(sessionId) ?? null
        if (!prompt) break
        installRuntimeGlobals(worker.getRuntimeGlobals?.())
        terminal = await this.submitTurn(worker, state, prompt, 'task_delivery')
      }
      this.finalizeSubAgentRun(sessionId, terminal.status, terminal.summary)
    })()
  }

  /**
   * Contract: deliver an interim report of a turn that ended while the run
   * still has work coming — background shells running (`runningShells`, public
   * ids) or shell results not yet read. The parent's globals go back in place
   * first, since the report may start a parent turn. A run whose result is
   * held for a waiter sends none: the waiter reads only how it ends. (F-2)
   */
  private reportTurn(state: SubAgentRunState, summary: string, runningShells: string[]): void {
    this.restoreOwnerGlobals(state)
    if (this.holds.has(state.sessionId)) return
    state.reports = (state.reports ?? 0) + 1
    this.host.deliverTaskResult(state.spawnerSessionId, {
      type: 'local_agent',
      taskId: state.taskId,
      agentId: state.agentId,
      description: state.description,
      agentType: state.agentType,
      status: 'success',
      summary,
      report: state.reports,
      interim: { runningShells },
    })
  }

  /**
   * Contract: hold a run between turns until a shell result is queued for it
   * or its last running shell ends; false when the run was aborted meanwhile.
   * No timeout: a shell that never ends keeps the run waiting until it is
   * stopped. `awaitingShells` shows the running count meanwhile. (F-2)
   */
  private async awaitShellResult(
    sessionId: string,
    state: SubAgentRunState,
    signal: AbortSignal,
  ): Promise<boolean> {
    const ready = (): boolean =>
      (this.host.hasTaskNotifications?.(sessionId) ?? false) || this.runningShells(sessionId) === 0
    if (ready()) return !signal.aborted
    state.awaitingShells = this.runningShells(sessionId)
    this.host.scheduleSummary()
    const releasePolling = this.host.holdShellPolling?.(sessionId)
    await new Promise<void>(resolve => {
      const done = (): void => {
        if (this.shellWaits.get(sessionId) === done) this.shellWaits.delete(sessionId)
        signal.removeEventListener('abort', done)
        releasePolling?.()
        resolve()
      }
      const check = (): void => {
        if (signal.aborted || ready()) done()
      }
      this.shellWaits.set(sessionId, check)
      signal.addEventListener('abort', done, { once: true })
      check()
    })
    delete state.awaitingShells
    this.host.scheduleSummary()
    return !signal.aborted
  }

  /** The count of running background shells `sessionId` owns changed; called
   *  after the ended shell's result, if any, was queued. */
  runningShellsChanged(sessionId: string, running: number): void {
    const state = this.agentTask(sessionId)
    if (!state || state.awaitingShells === undefined) return
    state.awaitingShells = running
    this.host.scheduleSummary()
    this.shellWaits.get(sessionId)?.()
  }

  /** A task result was queued for `sessionId`: wake it if it is between turns. */
  taskResultQueued(sessionId: string): void {
    this.shellWaits.get(sessionId)?.()
  }

  private runningShells(sessionId: string): number {
    return this.host.runningShellCount?.(sessionId) ?? 0
  }

  /**
   * Contract: a run that ends kills its running shells (each kept as a
   * `stopped` record) and, unless its parent is going away with it, hands any
   * result still queued for it to the parent, so nothing is lost with the
   * session.
   */
  private releaseShells(sessionId: string, spawnerSessionId: string, handOver: boolean): void {
    if (this.runningShells(sessionId) > 0) this.host.stopOwnedShells?.(sessionId)
    if (handOver) this.host.handOverTaskResults?.(sessionId, spawnerSessionId)
  }

  /** A live run's results stay queued for its own follow-up turn. */
  holdsDeliveryFor(sessionId: string): boolean {
    return this.agentTask(sessionId) !== undefined
  }

  /**
   * Drive a sub-agent run's init + single turn and compute its terminal
   * result. NEVER finalizes — the caller owns the single
   * `finalizeSubAgentRun` call site. A `worker.error` recorded by the emit
   * interceptor outranks a clean-looking settle.
   */
  private async runSubAgentTurn(
    worker: AgentRuntimeWorkerHandle,
    sessionId: string,
    initPayload: AgentRuntimeWorkerInitPayload,
    state: SubAgentRunState,
  ): Promise<{ status: 'success' | 'error' | 'stopped'; summary: string }> {
    try {
      await worker.receiveFrame({
        type: 'worker.init',
        sessionId,
        payload: initPayload,
      } as SessionWorkerInboundMessage)
    } catch (err) {
      return {
        status: 'error',
        summary: err instanceof Error ? err.message : String(err),
      }
    }

    return this.submitTurn(worker, state, state.prompt, 'user')
  }

  /** Drive one turn of a booted run and compute its terminal result. */
  private async submitTurn(
    worker: AgentRuntimeWorkerHandle,
    state: SubAgentRunState,
    prompt: string,
    source: 'user' | 'task_delivery',
  ): Promise<{ status: 'success' | 'error' | 'stopped'; summary: string }> {
    try {
      const result = worker.submitAndWait
        ? await worker.submitAndWait(
            { type: 'worker.submitMessage', payload: { prompt } } as Extract<AgentWorkerInboundMessage, { type: 'worker.submitMessage' }>,
            source,
          )
        : { status: 'completed' as const }

      if (result.status === 'failed') {
        return { status: 'error', summary: result.message }
      }
      if (result.status === 'aborted') {
        return {
          status: 'stopped',
          summary: extractFinalAssistantText(state.messages),
        }
      }
    } catch (err) {
      return {
        status: 'error',
        summary: err instanceof Error ? err.message : String(err),
      }
    }

    // Turn settled as completed. A worker.error the emit interceptor
    // recorded mid-run outranks the clean settle — the run surfaced an
    // error the parent must see (the removed emit-path finalize used to
    // report it immediately; it is now reported once, here).
    if (state.emitErrorSummary !== undefined) {
      return { status: 'error', summary: state.emitErrorSummary }
    }
    return {
      status: 'success',
      summary: extractFinalAssistantText(state.messages),
    }
  }

  // --- Terminal transitions ---

  /**
   * Finalize a background sub-agent: reap its session entry, record a terminal
   * `FinishedSubAgentRecord` (so `TaskOutput`/`AgentResume` can reach it after
   * reaping + resolve any blocking `TaskOutput` waiters), and — unless this is a
   * `stopped` run — queue its result for delivery into the parent. Idempotent:
   * the run state is removed on first call so a duplicate `worker.completed` is
   * a no-op.
   */
  private finalizeSubAgentRun(
    sessionId: string,
    status: 'success' | 'error' | 'stopped',
    summary: string,
    opts: { deliver?: boolean } = {},
  ): void {
    const state = this.agentTask(sessionId)
    if (!state) return
    this.releaseShells(sessionId, state.spawnerSessionId, true)
    this.registry.deleteLive(sessionId)
    this.aborts.delete(sessionId)
    // Restore the owner runtime's process globals BEFORE `recordFinishedSubAgent`
    // resolves any blocking `TaskOutput` waiter — the waiter's resolution lets
    // the parent's turn resume, and it must resume against its OWN (live) fs /
    // storage, not this just-reaped sub-agent's.
    this.restoreOwnerGlobals(state)
    // Synchronously remove the session entry so a resume can immediately
    // re-register. Worker dispose is async; the instance guard drops
    // any late events from the old worker.
    this.host.reapSessionEntry(sessionId)
    const record: FinishedSubAgentRecord = {
      type: 'local_agent',
      taskId: state.taskId,
      sessionId,
      agentId: state.agentId,
      spawnerSessionId: state.spawnerSessionId,
      description: state.description,
      agentType: state.agentType,
      status,
      summary,
      // Capture the full projected transcript before the run is reaped so the
      // detail view stays readable when finished (not just while running).
      transcript: projectSubAgentTranscript(state.messages),
      stats: subAgentRunStats(state),
      prompt: state.prompt,
      startedAt: state.startedAt,
      finishedAt: Date.now(),
      depth: state.depth,
      systemPrompt: state.systemPrompt,
      model: state.model,
      modelProviderId: state.modelProviderId,
      effectiveModel: state.effectiveModel,
      effort: state.effort,
      ...(state.servedBy ? { servedBy: state.servedBy } : {}),
      allowTools: state.allowTools,
      disallowTools: state.disallowTools,
      declaredMode: state.declaredMode,
      projectRoot: state.projectRoot,
      routineOriginId: state.routineOriginId,
      ...(state.workDir ? { workDir: state.workDir } : {}),
      ...(state.changes ? { changes: state.changes } : {}),
    }
    this.recordFinishedSubAgent(record)
    // Worktree cleanup (G7): remove the sub-agent's worktree if it has no
    // changes (the closure, built by SpawnAgentTool with a git-capable context,
    // decides). Best-effort, fire-and-forget.
    void state.onCleanup?.()
    // A stopped run is not delivered to the parent (the model invoked TaskStop,
    // so it already knows); success/error deliver as before.
    const deliver = opts.deliver ?? status !== 'stopped'
    if (!deliver) return
    this.deliverAfterReport(record, status === 'error' ? 'error' : 'success', state.reports)
  }

  /**
   * Deliver a finished record to its spawner once its report settled: one a
   * hook took is delivered to nobody, and one whose run was resumed meanwhile
   * is the new run's to make. A held result waits for its waiter and is
   * delivered only if no waiter consumed it (`releaseResult`).
   */
  private deliverAfterReport(
    record: FinishedSubAgentRecord,
    status: SubAgentResult['status'],
    reports: number | undefined,
  ): void {
    const sessionId = record.sessionId
    this.afterReport(sessionId, () => {
      if (record.reportConsumed !== undefined || this.registry.getFinished(sessionId) !== record) return
      const result: NexusTaskDeliveryResult = {
        type: 'local_agent',
        // Carry the PUBLIC `a…` taskId so the delivery turn (and the dedup + the
        // `acknowledgeSubAgentResult` filter) key on what the model sees, letting
        // it correlate to TaskOutput / AgentResume.
        taskId: record.taskId,
        agentId: record.agentId,
        description: record.description,
        agentType: record.agentType,
        status,
        summary: record.summary,
        ...(reports ? { report: reports + 1 } : {}),
      }
      const hold = this.holds.get(sessionId)
      if (hold) hold.withheld = { spawnerSessionId: record.spawnerSessionId, result }
      else this.host.deliverTaskResult(record.spawnerSessionId, result)
    })
  }

  /** Run `work` now, or once the record's report settled, after its waiters. */
  private afterReport(sessionId: string, work: () => void): void {
    const settling = this.reportsSettling.get(sessionId)
    if (settling) settling.after.push(work)
    else work()
  }

  /**
   * Hold the result of a LIVE run for a waiter (`$.agent.wait`); false when
   * the run is not live. Each hold is paired with one `releaseResult`.
   */
  holdResult(sessionId: string): boolean {
    if (!this.agentTask(sessionId)) return false
    const hold = this.holds.get(sessionId) ?? { count: 0, consumed: false }
    hold.count += 1
    this.holds.set(sessionId, hold)
    return true
  }

  /**
   * Release one hold. `consumed`: this waiter read the terminal result, so
   * the parent is not told again. The last release of a result no waiter
   * consumed delivers it, so an abandoned wait loses nothing.
   */
  releaseResult(sessionId: string, consumed: boolean): void {
    const hold = this.holds.get(sessionId)
    if (!hold) return
    if (consumed) hold.consumed = true
    hold.count -= 1
    if (hold.count > 0) return
    this.holds.delete(sessionId)
    if (hold.withheld && !hold.consumed) {
      this.host.deliverTaskResult(hold.withheld.spawnerSessionId, hold.withheld.result)
    }
  }

  /**
   * Abort + reap a running background sub-agent (`TaskStop`, G1) — the
   * sub-agent branch of the Manager's kind-agnostic `stopSubAgent`. Records a
   * `stopped` terminal state (readable via `TaskOutput`). A stop by request
   * delivers nothing to the parent; `deniedAsk` (the person denied one of its
   * relayed asks, F-13) delivers a `stopped` result that says so, with no
   * report. No-op-safe on a non-live id.
   */
  stopRun(nativeId: string, opts: { deniedAsk?: boolean } = {}): SubAgentStopResult {
    const run = this.agentTask(nativeId)
    if (!run) return { status: 'not_found' }
    const description = run.description
    const partial = opts.deniedAsk ? '' : extractFinalAssistantText(run.messages)
    const record: FinishedSubAgentRecord = {
      type: 'local_agent',
      taskId: run.taskId,
      sessionId: nativeId,
      agentId: run.agentId,
      spawnerSessionId: run.spawnerSessionId,
      description: run.description,
      agentType: run.agentType,
      status: 'stopped',
      summary: opts.deniedAsk
        ? SUBAGENT_STOPPED_BY_DENIAL
        : partial
          ? `Stopped by request. Partial output:\n${partial}`
          : 'Stopped by request (no output produced yet).',
      // Keep the partial transcript readable after the run is reaped.
      transcript: projectSubAgentTranscript(run.messages),
      stats: subAgentRunStats(run),
      prompt: run.prompt,
      startedAt: run.startedAt,
      finishedAt: Date.now(),
      depth: run.depth,
      systemPrompt: run.systemPrompt,
      model: run.model,
      modelProviderId: run.modelProviderId,
      effectiveModel: run.effectiveModel,
      effort: run.effort,
      ...(run.servedBy ? { servedBy: run.servedBy } : {}),
      allowTools: run.allowTools,
      disallowTools: run.disallowTools,
      declaredMode: run.declaredMode,
      projectRoot: run.projectRoot,
      routineOriginId: run.routineOriginId,
      ...(run.workDir ? { workDir: run.workDir } : {}),
      ...(run.changes ? { changes: run.changes } : {}),
    }
    // Restore the owner runtime's process globals BEFORE the parent's turn
    // continues (TaskStop returns synchronously, so the parent's very next
    // step reads fs/storage). Without this, the reaped sub-agent's fs stays
    // installed as the global and the parent's next read hangs on a dropped
    // bridge response — the same deadlock TaskOutput(block) hit.
    this.restoreOwnerGlobals(run)
    this.releaseShells(nativeId, run.spawnerSessionId, true)
    // Prevent an immediate resume from reusing this session id until native
    // teardown and worktree cleanup have both settled.
    const teardown = this.teardown(nativeId)
      .catch(() => {})
      .then(() => Promise.resolve(run.onCleanup?.()).catch(() => {}))
    this.pendingTeardowns.set(nativeId, teardown)
    void teardown.finally(() => {
      if (this.pendingTeardowns.get(nativeId) === teardown) {
        this.pendingTeardowns.delete(nativeId)
      }
    })
    this.recordFinishedSubAgent(record)
    if (opts.deniedAsk) this.deliverAfterReport(record, 'stopped', run.reports)
    return { status: 'stopped', description }
  }

  /**
   * Forcefully tear down an in-flight background sub-agent —
   * abort (interrupt the worker), fire the C++ `session_deleted` cascade (tab
   * cleanup), and reap all bookkeeping. Unlike `finalizeSubAgentRun`, it does
   * NOT deliver a result or hand queued results over (used when the parent is
   * going away). Idempotent: the
   * run-state delete makes a later `finalizeSubAgentRun`/emit a no-op.
   */
  async teardown(sessionId: string): Promise<void> {
    // Read the run state BEFORE the registry delete drops it — the
    // owner-globals snapshot rides on it.
    const state = this.agentTask(sessionId)
    this.aborts.get(sessionId)?.abort()
    this.aborts.delete(sessionId)
    if (state) this.releaseShells(sessionId, state.spawnerSessionId, false)
    this.registry.deleteLive(sessionId)
    // Finalize and stopRun both restore the owner runtime's
    // process globals — but this path (the parent-close cascade) did NOT,
    // so the realm's global fs/store could stay pointed at the disposed
    // child's transport. Any OTHER live session reading the globals (shell
    // output persistence, settings writes) would then hang on a dropped
    // bridge response. Idempotent on the stopRun route, which restored the
    // same owner snapshot before calling us.
    if (state) {
      this.restoreOwnerGlobals(state)
    }
    // The running sub-agent just vanished from the bar (parent-close cascade) —
    // push the change (UI-F1). Fires even on the early `!worker` return below.
    this.host.scheduleSummary()
    const worker = this.host.getSessionWorker(sessionId)
    if (!worker) return
    void worker.receiveFrame({
      type: 'worker.interrupt',
      sessionId,
      payload: {},
    } as SessionWorkerInboundMessage)
    // Unified disposal (fire C++ stop, clear ports, await dispose, delete).
    await this.host.disposeManagedSession(sessionId, { fireStop: true })
  }

  /**
   * Restore the process-global runtime singletons to the parent's snapshot (`state.ownerGlobals`),
   * before the parent resumes (`finalizeSubAgentRun`, `stopRun`). No-op if nothing was captured.
   */
  private restoreOwnerGlobals(state: SubAgentRunState): void {
    installRuntimeGlobals(state.ownerGlobals)
  }

  /**
   * Seed a registry record restored from disk (app restart lost the in-memory
   * registry; the manager re-reads `task.json` / `meta.json` — see
   * `ToolDetailLoader.restoreFinishedSubAgentsFromDisk`). Skipped if
   * the session is already known (live or finished). Deliberately does NOT go
   * through `recordFinishedSubAgent`: a restore must not resolve waiters or
   * re-persist the file it was just read from.
   */
  seedRestoredRecord(record: FinishedSubAgentRecord): boolean {
    if (
      this.agentTask(record.sessionId) ||
      this.finishedAgent(record.sessionId)
    ) {
      return false
    }
    this.registry.recordFinished(record.sessionId, record)
    this.registry.indexTaskId(record.taskId, record.sessionId)
    this.registry.evictFinishedOverCap('local_agent', MAX_FINISHED_SUBAGENTS)
    return true
  }

  /**
   * Store a terminal sub-agent record (FIFO-capped) and resolve any blocking
   * `TaskOutput` waiters parked on this sub-agent. Insertion order is
   * chronological, so the oldest key is the eviction target.
   */
  private recordFinishedSubAgent(record: FinishedSubAgentRecord): void {
    this.registry.recordFinished(record.sessionId, record)
    this.registry.evictFinishedOverCap('local_agent', MAX_FINISHED_SUBAGENTS)
    this.dropOldChangeHunks()
    // Restart-restore seed: flip the on-disk `task.json` from `running` to the
    // terminal record (status/summary/finishedAt). Best-effort.
    this.host.persistSubAgentTaskFile(
      record.spawnerSessionId,
      record.sessionId,
      JSON.stringify(taskFileFromFinishedRecord(record)),
    )
    // A terminal transition (running → success/error/stopped) changes the
    // bar's rows; push it (UI-F1). Single point for both finalize and stop.
    this.host.scheduleSummary()
    if (record.changes?.length) this.notifyChanges(record.spawnerSessionId)
    const asked = this.host.reportSubAgent?.(record, this.agentTask(record.spawnerSessionId)?.taskId)
    if (!asked) {
      this.resolveWaiters(record.sessionId)
      return
    }
    // This run's waiters, taken now: a resume meanwhile parks its own.
    const waiting = this.waiters.get(record.sessionId) ?? []
    this.waiters.delete(record.sessionId)
    const settling = { settled: Promise.resolve(), after: [] as Array<() => void> }
    settling.settled = asked
      .catch((): SubAgentReportSettlement => ({ text: record.summary }))
      .then(settlement => {
        if (this.reportsSettling.get(record.sessionId) === settling) this.reportsSettling.delete(record.sessionId)
        // A run resumed meanwhile makes its own report: this one is dropped,
        // and its waiters read the run they waited for.
        const current = this.registry.getFinished(record.sessionId) === record
        if (current) this.applyReport(record, settlement)
        const snap = current ? this.host.getSnapshot(record.sessionId) : finishedRecordToSnapshot(record)
        for (const resolve of waiting) resolve(snap)
        if (current) for (const work of settling.after) work()
      })
    this.reportsSettling.set(record.sessionId, settling)
  }

  /** Write what the hooks made of a report into its record. */
  private applyReport(record: FinishedSubAgentRecord, settlement: SubAgentReportSettlement): void {
    if ('consumed' in settlement) record.reportConsumed = settlement.consumed
    else if (settlement.text !== record.summary) record.summary = settlement.text
    else return
    this.host.persistSubAgentTaskFile(
      record.spawnerSessionId,
      record.sessionId,
      JSON.stringify(taskFileFromFinishedRecord(record)),
    )
    this.host.scheduleSummary()
  }

  // --- File changes rolled up to the owning session (F-2) ---

  /** The user-facing session a sub-agent launched from `spawnerSessionId`
   *  belongs to, or null when the chain is broken. */
  ownerSessionOf(spawnerSessionId: string): string | null {
    if (!isSubAgentSessionId(spawnerSessionId)) return spawnerSessionId || null
    return resolveTaskOrigin(spawnerSessionId, id => this.originLink(id))?.ownerSessionId ?? null
  }

  /** The file-change sections of every sub-agent `ownerSessionId` owns that
   *  changed a file: newest-started first, each turn newest first, no hunks. */
  changeSections(ownerSessionId: string): NexusAgentChangeSection[] {
    const sections: Array<NexusAgentChangeSection & { startedAt: number }> = []
    const add = (
      run: ChangeSource,
      status: NexusAgentChangeSection['status'],
    ): void => {
      const turns = run.changes?.filter(turn => turn.files.length > 0) ?? []
      if (turns.length === 0) return
      if (this.ownerSessionOf(run.spawnerSessionId) !== ownerSessionId) return
      sections.push({
        taskId: run.taskId,
        description: run.description,
        ...(run.agentType ? { agentType: run.agentType } : {}),
        status,
        ...(run.workDir ? { workDir: run.workDir } : {}),
        turns: turns.map(toTurnDiffMeta).sort(byTurnStartDesc),
        startedAt: run.startedAt,
      })
    }
    for (const run of this.registry.liveByType('local_agent')) add(run, 'running')
    for (const rec of this.registry.finishedByType('local_agent')) add(rec, rec.status)
    sections.sort((a, b) => b.startedAt - a.startedAt)
    return sections.map(({ startedAt: _startedAt, ...section }) => section)
  }

  /** One turn's file changes (with hunks, when kept) of a sub-agent by its
   *  public task id; null when the agent or the turn is unknown. */
  turnDiffFiles(taskId: string, turnIndex: number): TurnFileChange[] | null {
    const id = this.registry.resolveNative(taskId)
    const changes = (this.agentTask(id) ?? this.finishedAgent(id))?.changes
    return changes?.find(turn => turn.turnIndex === turnIndex)?.files ?? null
  }

  private originLink(nativeSessionId: string): TaskOriginLink | undefined {
    return this.agentTask(nativeSessionId) ?? this.finishedAgent(nativeSessionId)
  }

  private notifyChanges(spawnerSessionId: string): void {
    const owner = this.ownerSessionOf(spawnerSessionId)
    if (owner) this.host.agentChangesChanged?.(owner)
  }

  /** Keeps the hunks of the newest {@link MAX_SUBAGENT_CHANGE_DETAILS}
   *  finished records that have changes; older ones keep counts only. */
  private dropOldChangeHunks(): void {
    // Newest recorded first; reversed before the stable sort so runs that
    // finished in the same millisecond keep the later-recorded one.
    const withHunks: FinishedSubAgentRecord[] = [...this.registry.finishedByType('local_agent')]
      .reverse()
      .filter(rec => rec.changes?.some(hasHunks))
      .sort((a, b) => b.finishedAt - a.finishedAt)
    for (const rec of withHunks.slice(MAX_SUBAGENT_CHANGE_DETAILS)) {
      rec.changes = rec.changes!.map(withoutHunks)
    }
  }

  // --- Live-run emit interception ---

  /**
   * Background sub-agent interception (worker-hosted Agent tool). Mirrors the
   * headless interceptor: accumulate stream events for final-text extraction,
   * RECORD terminal signals (the single finalizer in the
   * submitAndWait path consumes them), still route bridge requests so
   * the sub-agent's model / fs.* requests reach the host. No ports → no broadcast.
   * Returns false when the session is not a live sub-agent run.
   */
  interceptEmit(
    sessionId: string,
    message: AgentWorkerOutboundMessage,
  ): boolean {
    const subAgentState = this.agentTask(sessionId)
    if (!subAgentState) return false
    if (message.type === 'worker.stream') {
      const event = (message.payload as { event?: unknown })?.event
      if (event !== undefined) {
        subAgentState.messages.push(event)
        const via = routedViaOfRow(event)
        if (via) subAgentState.servedBy = via
        // Liveness (G5): record activity so TaskOutput/AgentList can show the
        // run is making progress (and how long since the last update).
        subAgentState.lastActivityAt = Date.now()
        // Push the bumped update count to the human-facing
        // Background Tasks drawer (UI-F1) — coalesced by scheduleSummary, so
        // a burst of stream events flushes at most once per SUMMARY_COALESCE_MS.
        this.host.scheduleSummary()
      }
    } else if (message.type === 'worker.turnDiffHistory') {
      const full = message.payload.full
      if (full) {
        subAgentState.changes = full
        this.notifyChanges(subAgentState.spawnerSessionId)
      }
    } else if (message.type === 'worker.completed') {
      // Mark only — the submitAndWait resolution path
      // (`runSubAgentTurn`) settles for this same turn and finalizes exactly
      // once, so the emit path can never reap the session mid-unwind.
      subAgentState.completed = true
    } else if (message.type === 'worker.error') {
      // Record for the single finalizer to consume. First error wins — a
      // cascade of follow-on errors must not overwrite the root cause.
      subAgentState.completed = true
      if (subAgentState.emitErrorSummary === undefined) {
        const payload = message.payload as { code?: string; message?: string }
        subAgentState.emitErrorSummary = `Sub-agent failed: ${payload?.code ?? 'unknown'} — ${payload?.message ?? ''}`
      }
    }
    if (message.type === 'worker.bridgeRequest') {
      this.host.routeBridgeRequest(sessionId, message.payload)
    }
    return true
  }

  // --- Lifecycle ---

  dispose(): void {
    this.waiters.clear()
    this.aborts.clear()
  }

  /** Test/internal visibility: whether a per-run abort is registered. */
  hasAbort(sessionId: string): boolean {
    return this.aborts.has(sessionId)
  }
}

/** What a change section is built from: a live run or a finished record. */
type ChangeSource = Pick<
  FinishedSubAgentRecord,
  'taskId' | 'spawnerSessionId' | 'description' | 'agentType' | 'workDir' | 'changes' | 'startedAt'
>

function hasHunks(turn: TurnFullDiff): boolean {
  return turn.files.some(file => file.hunks.length > 0)
}

/** A turn's changes with the hunks dropped and the counts kept. */
function withoutHunks(turn: TurnFullDiff): TurnFullDiff {
  return { ...turn, files: turn.files.map(file => ({ ...file, hunks: [] })) }
}
