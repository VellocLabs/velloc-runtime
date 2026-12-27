/**
 * Contract: the worker init payload and live run state a sub-agent boots with, for a fresh spawn
 * and for a resume. Pure apart from minting the run's ids: the caller reads the host and launches.
 */
import type { AgentRuntimeWorkerInitPayload } from './workerProtocol'
import type { BrowserLlmSelection } from '../bridge/protocol/nexus_llm'
import { createSidechainAgentId } from '../../utils/sidechainTranscripts'
import { mintTaskHandle } from '../../backgroundTasks/taskId'
import type { SubAgentSpawnParams } from '../../team/subAgentSpawner'
import type { SubAgentRunState, FinishedSubAgentRecord } from './taskTypes'
import type { ParentSessionBinding } from './subAgentHost'

/** What `launchWorker` needs for one run. */
export type SubAgentLaunch = {
  sessionId: string
  initPayload: AgentRuntimeWorkerInitPayload
  state: SubAgentRunState
}

/**
 * A fresh spawn's launch, one level below `parentDepth`. `parentSelection` and `parent` are the
 * spawner's live model selection and project binding, null when it has none.
 */
export function spawnRunLaunch(
  params: SubAgentSpawnParams,
  template: AgentRuntimeWorkerInitPayload,
  parentDepth: number,
  parentSelection: BrowserLlmSelection | null,
  parent: ParentSessionBinding | null,
): SubAgentLaunch & { taskId: string } {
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

  const agentId = params.agentId ?? createSidechainAgentId(agentType ?? description ?? 'subagent')
  const sessionId = `subagent-${agentId}`
  // Public kind-prefixed task id (`a…`) — the model/drawer/control handle returned
  // to the SpawnAgentTool. The worker/storage/routing all keep the native `sessionId`
  // (`subagent-…`); the registry indexes `taskId → sessionId`.
  const taskId = mintTaskHandle('local_agent')

  // A sub-agent without `model` runs on the PARENT's live selection (the template only holds the boot
  // model); an explicit `model` wins.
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
  const boundProjectRoot = projectRoot ?? parent?.projectRoot
  const boundCwd = cwd ?? parent?.cwd
  // One scratchpad for the whole family, so a file can be handed over by its path (F-13).
  const scratchpadSessionId = parent?.scratchpadSessionId ?? spawnerSessionId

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
    scratchpadSessionId,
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
    scratchpadSessionId,
    onCleanup,
    ...((boundCwd ?? boundProjectRoot) ? { workDir: boundCwd ?? boundProjectRoot } : {}),
  }
  return { sessionId, taskId, initPayload, state }
}

/**
 * The launch of a finished run resumed with a follow-up `prompt`: same identity, scope and depth.
 * `parent` is the original spawner's live project binding, null when it has none.
 */
export function resumeRunLaunch(
  rec: FinishedSubAgentRecord,
  template: AgentRuntimeWorkerInitPayload,
  parent: ParentSessionBinding | null,
  sessionId: string,
  prompt: string,
): SubAgentLaunch {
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
    // A record without one ran on its own scratchpad and keeps it.
    scratchpadSessionId: rec.scratchpadSessionId,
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
    scratchpadSessionId: rec.scratchpadSessionId,
    priorStats: rec.stats,
  }
  return { sessionId, initPayload, state }
}
