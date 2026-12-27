/**
 * Contract: SubAgentCoordinator — background sub-agent spawn / resume, single-turn drive, finalize /
 * stop / teardown with owner-globals restore, record retention, TaskOutput waiters and emit
 * interception (the emit path never finalizes). Invariants:
 * - waiters resolve exactly once
 * - owner globals are restored BEFORE the parent turn resumes
 * - finalize is idempotent
 */
import type { TaskRegistry } from './TaskRegistry'
import type {
  AgentRuntimeWorkerInitPayload,
  AgentWorkerOutboundMessage,
} from './workerProtocol'
import type { SessionWorkerInboundMessage } from './sharedWorkerProtocol'
import { setConversationStore } from '../../sessions/sessionStore'
import { installProcessFs } from '../../utils/fs/runtimeFs'
import { setActiveSidechainStore } from '../../utils/sidechainTranscripts'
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
  finishedRecordToSnapshot,
  projectSubAgentTranscript,
} from './taskProjection'
import type { NexusAgentChangeSection } from '../bridge/protocol/ui'
import type { TurnFileChange } from '../../utils/turnDiffs'
import type { SubAgentHost, SubAgentListEntry, SubAgentSnapshot } from './subAgentHost'
import { spawnRunLaunch, resumeRunLaunch } from './subAgentLaunchPayload'
import { runSubAgentTurn, submitTurn } from './subAgentTurnDrive'
import { SubAgentShellWaits } from './SubAgentShellWaits'
import { SubAgentChangeRollup } from './SubAgentChangeRollup'
import { SubAgentEmitInterceptor } from './SubAgentEmitInterceptor'

/** The parent's result for a background sub-agent stopped by the person's Deny (F-13). */
export const SUBAGENT_STOPPED_BY_DENIAL =
  'Stopped: the user denied a permission request from this sub-agent, so it was stopped before it finished. It returned no report.'

type WaiterResolver = (snap: SubAgentSnapshot | null) => void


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
  private readonly shells: SubAgentShellWaits
  private readonly changeRollup: SubAgentChangeRollup
  private readonly emitInterceptor: SubAgentEmitInterceptor

  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly registry: TaskRegistry<any, any>,
    private readonly host: SubAgentHost,
  ) {
    this.shells = new SubAgentShellWaits(host, id => this.agentTask(id))
    this.changeRollup = new SubAgentChangeRollup(
      registry,
      host,
      id => this.agentTask(id),
      id => this.finishedAgent(id),
    )
    this.emitInterceptor = new SubAgentEmitInterceptor(
      host,
      id => this.agentTask(id),
      spawnerSessionId => this.changeRollup.notifyChanges(spawnerSessionId),
    )
  }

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
    const { spawnerSessionId } = params

    // Recursion cap. A top-level UI parent is absent from the live map
    // (depth 0); a sub-agent spawning a sub-agent is depth+1 (its own run
    // state is still live when its tool fires). Reject runaway nesting.
    const parentDepth = this.agentTask(spawnerSessionId)?.depth ?? 0
    if (parentDepth >= MAX_SUBAGENT_DEPTH) return null

    const { sessionId, taskId, initPayload, state } = spawnRunLaunch(
      params,
      template,
      parentDepth,
      this.host.getParentModelSelection(spawnerSessionId),
      this.host.getParentSessionBinding(spawnerSessionId),
    )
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
    const { initPayload, state } = resumeRunLaunch(rec, template, parent, sessionId, prompt)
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
      ...(initPayload.scratchpadSessionId ? { scratchpadSessionId: initPayload.scratchpadSessionId } : {}),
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
      let terminal = await runSubAgentTurn(
        worker,
        sessionId,
        initPayload,
        state,
      )
      while (terminal.status === 'success' && !abort.signal.aborted) {
        if (this.shells.runningShells(sessionId) === 0 && !this.host.hasTaskNotifications?.(sessionId)) break
        this.reportTurn(state, terminal.summary, this.host.runningShellTaskIds?.(sessionId) ?? [])
        if (!(await this.shells.awaitShellResult(sessionId, state, abort.signal))) break
        const prompt = this.host.takeTaskNotifications?.(sessionId) ?? null
        if (!prompt) break
        installRuntimeGlobals(worker.getRuntimeGlobals?.())
        terminal = await submitTurn(worker, state, prompt, 'task_delivery')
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

  /** See `SubAgentShellWaits.runningShellsChanged`, which holds the call-order contract. */
  runningShellsChanged(sessionId: string, running: number): void {
    this.shells.runningShellsChanged(sessionId, running)
  }

  /** See `SubAgentShellWaits.taskResultQueued`. */
  taskResultQueued(sessionId: string): void {
    this.shells.taskResultQueued(sessionId)
  }

  /** A live run's results stay queued for its own follow-up turn. */
  holdsDeliveryFor(sessionId: string): boolean {
    return this.agentTask(sessionId) !== undefined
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
    this.shells.releaseShells(sessionId, state.spawnerSessionId, true)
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
      scratchpadSessionId: state.scratchpadSessionId,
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
      scratchpadSessionId: run.scratchpadSessionId,
      ...(run.workDir ? { workDir: run.workDir } : {}),
      ...(run.changes ? { changes: run.changes } : {}),
    }
    // Restore the owner runtime's process globals BEFORE the parent's turn
    // continues (TaskStop returns synchronously, so the parent's very next
    // step reads fs/storage). Without this, the reaped sub-agent's fs stays
    // installed as the global and the parent's next read hangs on a dropped
    // bridge response — the same deadlock TaskOutput(block) hit.
    this.restoreOwnerGlobals(run)
    this.shells.releaseShells(nativeId, run.spawnerSessionId, true)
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
    if (state) this.shells.releaseShells(sessionId, state.spawnerSessionId, false)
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
    this.changeRollup.dropOldChangeHunks()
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
    if (record.changes?.length) this.changeRollup.notifyChanges(record.spawnerSessionId)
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

  /** See `SubAgentChangeRollup.ownerSessionOf`. */
  ownerSessionOf(spawnerSessionId: string): string | null {
    return this.changeRollup.ownerSessionOf(spawnerSessionId)
  }

  /** See `SubAgentChangeRollup.changeSections`. */
  changeSections(ownerSessionId: string): NexusAgentChangeSection[] {
    return this.changeRollup.changeSections(ownerSessionId)
  }

  /** See `SubAgentChangeRollup.turnDiffFiles`. */
  turnDiffFiles(taskId: string, turnIndex: number): TurnFileChange[] | null {
    return this.changeRollup.turnDiffFiles(taskId, turnIndex)
  }

  // --- Live-run emit interception ---

  /** See `SubAgentEmitInterceptor.interceptEmit`. */
  interceptEmit(
    sessionId: string,
    message: AgentWorkerOutboundMessage,
  ): boolean {
    return this.emitInterceptor.interceptEmit(sessionId, message)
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
