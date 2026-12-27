// Background task coordinators of the session manager and the leaves their tools reach.
import {
  setBackgroundShellResultAcknowledger,
  setBackgroundShellSink,
  setBackgroundShellSpawner,
} from '../../toolkit/run/backgroundShellSink'
import { setSideTaskSink, type ForkTaskStart } from '../../backgroundTasks/sideTaskSink'
import { mintTaskHandle } from '../../backgroundTasks/taskId'
import { SUBAGENT_TASK_FILE_NAME } from './subAgentTaskFile'
import { snapshotNeedsAnswer } from '../../utils/sessionNeedsAnswer'
import { ToolDetailLoader } from './ToolDetailLoader'
import { SUBMIT_PRIORITY } from './submitPriority'
import { recordedForkPrompt } from '../../utils/sidechainTranscripts'
import type { SessionWorkerInboundMessage } from './sharedWorkerProtocol'
import type { NexusTaskKind } from '../bridge/protocol/ui'
import { TaskDeliveryQueue } from './TaskDeliveryQueue'
import { SideTaskCoordinator } from './SideTaskCoordinator'
import { RoutineCoordinator } from './RoutineCoordinator'
import { getRoutineRegistry } from '../../routines/RoutineRegistry'
import { listSessionTimers } from '../../routines/sessionTimers'
import { BackgroundShellCoordinator } from './BackgroundShellCoordinator'
import { SuperShellTaskCoordinator } from './SuperShellTaskCoordinator'
import { PLUGIN_TASK_DIR, PluginTaskCoordinator } from './PluginTaskCoordinator'
import { setPluginTaskController } from '../../backgroundTasks/pluginTaskController'
import { setSuperShellTaskSink } from '../../backgroundTasks/superShellTaskSink'
import { BackgroundShellHostBridge } from './BackgroundShellHostBridge'
import { SubAgentCoordinator } from './SubAgentCoordinator'
import { SessionFeedPublisher } from './SessionFeedPublisher'
import { modSlotFor, noteModSessionState } from '../../mods/modSlotRegistry'
import { agentReportInputOf } from '../../mods/modAgents'
import { ENGINE_PROVIDER } from '../../mods/agentEvents'
import { TaskControlSurface } from './TaskControlSurface'
import type { NexusTaskDeliveryResult } from './taskTypes'
import {
  extractFinalAssistantText,
  projectSubAgentTranscript,
  forkDisplayLabel,
  fastCallDisplayLabel,
  runJsDisplayLabel,
  formatTaskNotifications,
  taskDeliveryKey,
} from './taskProjection'
import type { SharedWorkerSessionManager } from './SharedWorkerSessionManager'

export function createToolDetailLoader(manager: SharedWorkerSessionManager): ToolDetailLoader {
  return new ToolDetailLoader({
    sessions: manager.sessions,
    portHub: manager.portHub,
    toolDetails: manager.toolDetails,
    recoveredRunJs: manager.recoveredRunJs,
    recoveredBash: manager.recoveredBash,
    recoveredSuperShell: manager.recoveredSuperShell,
    recoveredTitles: manager.recoveredTitles,
    lifetimeStartedAt: manager.lifetimeStartedAt,
    backgroundRecoveries: manager.backgroundRecoveries,
    skillEventsWriteTimers: manager.skillEventsWriteTimers,
    skillEventsRecovery: manager.skillEventsRecovery,
    storageCoordinator: manager.storageCoordinator,
    getStorage: () => manager.storage,
    getFsSummaries: () => manager.fsSummaries,
    taskRegistry: manager.taskRegistry,
    pluginTaskRestores: manager.pluginTaskRestores,
    getFeed: () => manager.feed,
    getPluginTasks: () => manager.pluginTasks,
    getSubAgents: () => manager.subAgents,
    notifyToolDetailReady: (toolCallId, detail) => manager.notifyToolDetailReady(toolCallId, detail),
  })
}

export function createTaskDelivery(manager: SharedWorkerSessionManager): TaskDeliveryQueue<NexusTaskDeliveryResult> {
  return new TaskDeliveryQueue<NexusTaskDeliveryResult>({
    turnSink: {
      enqueueDeliveryTurn: (spawnerSessionId, prompt) => {
        // Report the outcome explicitly. A missing
        // entry in the SharedWorker means the session was DELETED (page
        // reload/detach never removes entries), so the queue drops the
        // batch instead of parking it forever.
        const session = manager.sessions.get(spawnerSessionId)
        if (!session) return 'parent_gone' as const
        session.worker.enqueueSubmit(
          {
            type: 'worker.submitMessage',
            sessionId: spawnerSessionId,
            payload: { prompt },
          } as SessionWorkerInboundMessage,
          SUBMIT_PRIORITY.delivery,
        )
        return 'accepted' as const
      },
    },
    stateReader: {
      isBusy: (sessionId) => {
        if (manager.subAgents?.holdsDeliveryFor(sessionId)) return true
        const session = manager.sessions.get(sessionId)
        return session ? session.worker.isBusy() : false
      },
      needsAnswer: (sessionId) => {
        const session = manager.sessions.get(sessionId)
        if (!session) return false
        return snapshotNeedsAnswer(session.worker.getSnapshot())
      },
    },
    formatBatch: (results) => formatTaskNotifications(results),
    taskIdOf: (result) => taskDeliveryKey(result),
  })
}

export function createFeed(manager: SharedWorkerSessionManager): SessionFeedPublisher {
  return new SessionFeedPublisher(manager.taskRegistry, {
    getSessionEntry: sessionId => manager.sessions.get(sessionId),
    sessionEntries: () => manager.sessions.entries(),
    sessionActivity: (sessionId, activity) =>
      noteModSessionState(
        sessionId,
        activity.waitingFor !== undefined
          ? { status: 'waiting', waitingFor: activity.waitingFor }
          : { status: activity.isBusy ? 'busy' : 'idle' },
      ),
    getSubscribersFor: sessionId => manager.getSubscribersFor(sessionId),
    getListSubscribers: () => manager.getListSubscribers(),
    isViewed: sessionId => manager.runtimeHub.presence.isViewed(sessionId),
    notifyTurnEnd: (sessionId, prevPhase, nextPhase) =>
      manager.maybeNotifyTurnEnd(sessionId, prevPhase, nextPhase),
    getFsSummaries: () => manager.fsSummaries,
    routineTasks: () => manager.routines.all(),
    sessionTimers: () => listSessionTimers(getRoutineRegistry()?.list() ?? []),
    recoveredRunJsRows: () => manager.recoveredRunJs.entries(),
    recoveredBashRows: () => manager.recoveredBash.entries(),
    recoveredSuperShellRows: () => manager.recoveredSuperShell.entries(),
    recoveredTitleRows: () => manager.recoveredTitles.entries(),
    isCliBusy: sessionId => manager.bootServices.terminals.cliBusy(sessionId),
  })
}

export function createSideTasks(manager: SharedWorkerSessionManager): SideTaskCoordinator {
  return new SideTaskCoordinator(manager.taskRegistry, {
    scheduleSummary: () => manager.feed.scheduleSummary(),
    mintTaskHandle: (prefix) => mintTaskHandle(prefix as NexusTaskKind),
    forkDisplayLabel: (start) => forkDisplayLabel(start as ForkTaskStart),
    fastCallDisplayLabel: (qs) => fastCallDisplayLabel(qs),
    runJsDisplayLabel: () => runJsDisplayLabel(),
    extractFinalAssistantText: (msgs) => extractFinalAssistantText(msgs),
    projectSubAgentTranscript: (msgs) => projectSubAgentTranscript(msgs),
    evictFinishedOverCap: (kind, cap, onEvict, filter) =>
      manager.evictFinishedOverCap(
        kind as NexusTaskKind,
        cap,
        onEvict,
        filter,
      ),
  })
}

export function createShells(manager: SharedWorkerSessionManager): BackgroundShellCoordinator {
  // Transport-facing shell plumbing (the persistent-shell + fs primitives,
  // output-file path resolution) lives in the host bridge;
  // the coordinator — the worker's background-shell registry
  // — owns the start/poll/exit/stop lifecycle on top of it.
  const shellBridge = new BackgroundShellHostBridge({
    getTransport: () => manager.bridgeRouter.getDirectTransport(),
    getManifest: () =>
      manager.hostEnvironment?.hostManifest ??
      manager.lastInitTemplate?.hostManifest ??
      null,
    createRequestId: () => manager.generateBridgeRequestId(),
    getHomeDir: () => manager.homeDir,
    storageRoot: () => manager.storagePath,
    getSessionProjectRoot: spawnerSessionId =>
      manager.sessions.get(spawnerSessionId)?.projectRoot,
    // The committed storage routing is authoritative for
    // where the parent's files live; the entry's templateType feeds the
    // unrouted fallback so a non-default-type unbound session's shell
    // output never lands in the DEFAULT type's workspace.
    projectRouteOf: spawnerSessionId =>
      manager.groupedStorage?.projectRouteOf(spawnerSessionId),
    getSessionTemplateType: spawnerSessionId =>
      manager.sessions.get(spawnerSessionId)?.templateType,
  })
  return new BackgroundShellCoordinator(
    manager.taskRegistry,
    shellBridge,
    {
      scheduleSummary: () => manager.feed.scheduleSummary(),
      deliverResult: (spawnerSessionId, result) =>
        manager.deliverTaskResult(spawnerSessionId, result),
      dropPendingResult: (pred) => manager.dropPendingTaskResult(pred),
      getOutputPath: (spawnerSessionId, taskId, providedPath) =>
        shellBridge.getOutputPath(spawnerSessionId, taskId, providedPath ?? undefined),
      evictFinishedOverCap: (kind, cap, onEvict, filter) =>
        manager.evictFinishedOverCap(kind as NexusTaskKind, cap, onEvict, filter),
      runningShellsChanged: (spawnerSessionId, running) =>
        manager.subAgents?.runningShellsChanged(spawnerSessionId, running),
    },
  )
}

export function createSuperShells(manager: SharedWorkerSessionManager): SuperShellTaskCoordinator {
  return new SuperShellTaskCoordinator(manager.taskRegistry, {
    scheduleSummary: () => manager.feed.scheduleSummary(),
    mintTaskHandle: () => mintTaskHandle('local_supershell'),
    deliverResult: (spawnerSessionId, result) =>
      manager.deliverTaskResult(spawnerSessionId, result),
    dropPendingResult: (pred) => manager.dropPendingTaskResult(pred),
    evictFinishedOverCap: (kind, cap) => manager.evictFinishedOverCap(kind, cap),
  })
}

export function createPluginTasks(manager: SharedWorkerSessionManager): PluginTaskCoordinator {
  return new PluginTaskCoordinator(manager.taskRegistry, {
    scheduleSummary: () => manager.feed.scheduleSummary(),
    mintTaskHandle: () => mintTaskHandle('local_plugin'),
    deliverResult: (spawnerSessionId, result) =>
      manager.deliverTaskResult(spawnerSessionId, result),
    dropPendingResult: (pred) => manager.dropPendingTaskResult(pred),
    evictFinishedOverCap: (kind, cap) => manager.evictFinishedOverCap(kind, cap),
    persist: (spawnerSessionId, taskId, json) =>
      manager.storageCoordinator.writeSubAgentTaskFile(
        spawnerSessionId,
        PLUGIN_TASK_DIR,
        `${taskId}.json`,
        json,
      ),
    raiseStop: (spawnerSessionId, e) => modSlotFor(spawnerSessionId)?.taskStop?.(e),
    stopAgent: (agentId) => {
      manager.stopSubAgent(agentId)
    },
  })
}

export function createRoutines(manager: SharedWorkerSessionManager): RoutineCoordinator {
  return new RoutineCoordinator(manager.taskRegistry, {
    getInitTemplate: () => manager.lastInitTemplate,
    prepareWorkerStorage: (sessionId, payload) =>
      manager.storageCoordinator.prepareWorkerStorage(sessionId, payload),
    createWorker: (sessionId, backend) =>
      manager.workerFactory.create(sessionId, backend),
    registerSessionEntry: (sessionId, worker, instanceId, binding) => {
      manager.registerSessionEntry(sessionId, {
        worker,
        instanceId,
        background: true,
        ...(binding?.projectRoot ? { projectRoot: binding.projectRoot } : {}),
        ...(binding?.templateType
          ? { templateType: binding.templateType }
          : {}),
      })
    },
    getSessionWorker: sessionId => manager.sessions.get(sessionId)?.worker,
    reapSessionEntry: sessionId => manager.listMutations.reapSessionEntrySync(sessionId),
    routeBridgeRequest: (sessionId, payload) =>
      manager.routeBridgeRequest(sessionId, payload),
    scheduleSummary: () => manager.feed.scheduleSummary(),
  })
}

export function createSubAgents(manager: SharedWorkerSessionManager): SubAgentCoordinator {
  return new SubAgentCoordinator(manager.taskRegistry, {
    getSnapshot: (id) => manager.getSubAgentSnapshot(id),
    stop: (id) => { void manager.stopSubAgent(id) },
    // --- Lifecycle capabilities ---
    getInitTemplate: () => manager.lastInitTemplate,
    getParentModelSelection: spawnerSessionId =>
      manager.sessions.get(spawnerSessionId)?.model ?? null,
    getParentSessionBinding: spawnerSessionId =>
      manager.getSessionBinding(spawnerSessionId),
    // The parent's captured per-runtime snapshot, falling back to the
    // parent worker's live report (a spawn racing the parent's
    // `worker.ready`) — never the shared process slot.
    getOwnerGlobals: spawnerSessionId => {
      const ownerSession = manager.sessions.get(spawnerSessionId)
      return (
        ownerSession?.runtimeGlobals ??
        ownerSession?.worker.getRuntimeGlobals?.()
      )
    },
    prepareWorkerStorage: (sessionId, payload, spawnerSessionId) =>
      manager.storageCoordinator.prepareWorkerStorage(
        sessionId,
        payload,
        spawnerSessionId,
      ),
    createWorker: (sessionId, backend) =>
      manager.workerFactory.create(sessionId, backend),
    registerSessionEntry: (sessionId, worker, instanceId, binding) => {
      manager.registerSessionEntry(sessionId, {
        worker,
        instanceId,
        background: true,
        ...(binding?.projectRoot ? { projectRoot: binding.projectRoot } : {}),
        ...(binding?.templateType
          ? { templateType: binding.templateType }
          : {}),
        ...(binding?.scratchpadSessionId ? { scratchpadSessionId: binding.scratchpadSessionId } : {}),
      })
    },
    getSessionWorker: sessionId => manager.sessions.get(sessionId)?.worker,
    reapSessionEntry: sessionId => manager.listMutations.reapSessionEntrySync(sessionId),
    disposeManagedSession: (sessionId, opts) =>
      manager.listMutations.disposeManagedSession(sessionId, opts),
    deliverTaskResult: (spawnerSessionId, result) =>
      manager.deliverTaskResult(spawnerSessionId, result),
    routeBridgeRequest: (sessionId, payload) =>
      manager.routeBridgeRequest(sessionId, payload),
    scheduleSummary: () => manager.feed.scheduleSummary(),
    persistSubAgentTaskFile: (spawnerSessionId, sessionId, json) => {
      void manager.storageCoordinator.writeSubAgentTaskFile(
        spawnerSessionId,
        sessionId,
        SUBAGENT_TASK_FILE_NAME,
        json,
      )
    },
    // `agent.report` on the mod slot the parent belongs to.
    reportSubAgent: (record, parentAgentId) => {
      const slot = modSlotFor(record.spawnerSessionId)
      if (!slot?.agentReport || !slot.hasAgentReportHooks?.()) return undefined
      return slot.agentReport(agentReportInputOf(record, ENGINE_PROVIDER, parentAgentId))
    },
    agentChangesChanged: ownerSessionId => manager.publishAgentChanges(ownerSessionId),
    runningShellCount: sessionId => manager.shells.runningCount(sessionId),
    runningShellTaskIds: sessionId => manager.shells.runningTaskIds(sessionId),
    hasTaskNotifications: sessionId => manager.taskDelivery.hasPending(sessionId),
    takeTaskNotifications: sessionId =>
      manager.drainMidTurnTaskNotifications(sessionId, { includeLater: true })?.prompt ?? null,
    handOverTaskResults: (fromSessionId, toSessionId) => {
      for (const result of manager.taskDelivery.drain(fromSessionId, () => true)) {
        manager.taskDelivery.enqueue(toSessionId, result)
      }
      manager.subAgents?.taskResultQueued(toSessionId)
    },
    stopOwnedShells: sessionId => manager.shells.stopOwned(sessionId),
    holdShellPolling: sessionId => manager.shells.holdPolling(sessionId),
  })
}

export function createTaskControl(manager: SharedWorkerSessionManager): TaskControlSurface {
  return new TaskControlSurface(
    manager.taskRegistry,
    manager.subAgents,
    manager.shells,
    manager.sideTasks,
    manager.routines,
    manager.taskDelivery,
    {
      getFs: () => manager.bootServices.getManagerFs(),
      getStorage: () => manager.storage,
      dropSessionRouting: sessionId =>
        manager.storageCoordinator.dropSessionRouting(sessionId),
      scheduleSummary: () => manager.feed.scheduleSummary(),
      loadRunJsSidecar: toolCallId => manager.toolDetailLoader.loadRunJsSidecar(toolCallId),
      loadSuperShellSidecar: toolCallId =>
        manager.toolDetailLoader.loadSuperShellSidecar(toolCallId),
      loadRecoveredShell: taskId => manager.toolDetailLoader.loadRecoveredShell(taskId),
      loadRecoveredShellDetail: toolCallId =>
        manager.toolDetailLoader.loadRecoveredShellDetail(toolCallId),
      loadRecoveredTitle: taskId => manager.toolDetailLoader.loadRecoveredTitle(taskId),
      loadForkPrompt: async (spawnerSessionId, agentId) => {
        const owner = manager.sessions.get(spawnerSessionId)
        const store = (owner?.runtimeGlobals ?? owner?.worker.getRuntimeGlobals?.())?.sidechainStore
        return store ? recordedForkPrompt(await store.load(spawnerSessionId, agentId)) : undefined
      },
    },
    [manager.superShells, manager.pluginTasks],
  )
}

export function wireTaskLeaves(manager: SharedWorkerSessionManager): void {
  // Register the background-shell sink — the Bash tool (in-process, no manager
  // handle) notifies this leaf when a `run_in_background` launch returns a
  // shell_id, so the manager can mirror it as a `local_bash` task in the
  // Background Tasks drawer. See toolkit/run/backgroundShellSink.ts.
  setBackgroundShellSink((launch) => manager.registerBackgroundShell(launch))
  // …and starts it: the Bash / PowerShell tool hands every background
  // command to the worker's registry, which spawns it as a persistent host
  // child.
  setBackgroundShellSpawner({
    canSpawn: () => manager.shells.canSpawn(),
    isKnown: () => manager.shells.isSpawnKnown(),
    spawn: request => manager.shells.spawn(request),
  })
  // SuperShell invocations mirror as `local_supershell` tasks (drawer row,
  // TaskOutput/TaskStop, delivery once they finish in the background). See
  // backgroundTasks/superShellTaskSink.ts.
  setSuperShellTaskSink({
    started: (start) => manager.superShells.register(start),
    finished: (finish) => manager.superShells.finish(finish),
  })
  // A session's mods drive `local_plugin` tasks through this leaf (`$.task`).
  setPluginTaskController({
    start: (start) => manager.pluginTasks.start(start),
    progress: (spawner, plugin, taskId, update) =>
      manager.pluginTasks.progress(spawner, plugin, taskId, update),
    finish: (spawner, plugin, taskId, outcome) =>
      manager.pluginTasks.finish(spawner, plugin, taskId, outcome),
    adoptChild: (spawner, plugin, taskId, agentId) =>
      manager.pluginTasks.adoptChild(spawner, plugin, taskId, agentId),
    list: async (spawner, plugin) => {
      await manager.toolDetailLoader.restorePluginTasksFromDisk(spawner)
      return manager.pluginTasks.list(spawner, plugin)
    },
  })
  setBackgroundShellResultAcknowledger((shellId) =>
    manager.acknowledgeBackgroundShellResult(shellId),
  )
  // Register the side-task sink — in-process forks (`launchFork`) and
  // fast-model one-shots (`queryFastModel`) notify this leaf so the manager
  // mirrors them as `local_fork` / `local_fast` tasks in the Background
  // Tasks drawer. See backgroundTasks/sideTaskSink.ts.
  setSideTaskSink({
    forkStarted: (start) => manager.registerForkTask(start),
    forkProgress: (agentId, message) =>
      manager.progressForkTask(agentId, message),
    forkFinished: (finish) => manager.finishForkTask(finish),
    fastCallStarted: (start) => manager.registerFastCall(start),
    fastCallFinished: (finish) => manager.finishFastCall(finish),
    runJsStarted: (start) => manager.registerRunJsTask(start),
    runJsFinished: (finish) => manager.finishRunJsTask(finish),
    forkTaskId: (agentId) => manager.sideTasks.forkTaskId(agentId),
  })
}
