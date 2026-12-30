// Worker events, page ports, session frames, init and permission relay of the session manager.
import { SessionFrameRouter } from './SessionFrameRouter'
import { WorkerEventRouter } from './WorkerEventRouter'
import { PortMessageRouter } from './PortMessageRouter'
import { noteModSessionStop } from '../../mods/modSlotRegistry'
import { SessionInitOrchestrator } from './SessionInitOrchestrator'
import { currentRenderCachePolicy } from '../../renderCache/runtimeRenderCache'
import { PermissionRelayRouter } from './PermissionRelayRouter'
import type { SharedWorkerSessionManager } from './SharedWorkerSessionManager'

export function createEventRouter(manager: SharedWorkerSessionManager): WorkerEventRouter {
  return new WorkerEventRouter(manager.summaryRepo, {
    isCurrentInstance: (sessionId, instanceId) => {
      // Instance guard. A stale worker (disposed and replaced for
      // the same sessionId) may still emit late events. Drop them if the
      // instanceId no longer matches the current session entry.
      const entry = manager.sessions.get(sessionId)
      if (!entry || entry.instanceId !== instanceId) return false
      return true
    },
    captureRuntimeGlobalsOnReady: sessionId =>
      manager.captureRuntimeGlobalsOnReady(sessionId),
    trackNeedsAnswerFromSnapshot: (sessionId, snapshot) =>
      manager.trackNeedsAnswerFromSnapshot(sessionId, snapshot),
    refreshSessionStatus: sessionId => {
      manager.feed.emitStatus(sessionId)
      currentRenderCachePolicy()?.noteBusyChanged()
      manager.idleWaiters.check(sessionId)
      manager.bridgeRouter.onSessionStatusChanged()
    },
    interceptHeadlessEmit: (sessionId, message) =>
      manager.routines.interceptEmit(sessionId, message),
    interceptSubAgentEmit: (sessionId, message) =>
      manager.subAgents.interceptEmit(sessionId, message),
    observeSessionEvent: (sessionId, message) =>
      manager.childReports.observe(sessionId, message),
    routeBridgeRequest: (sessionId, payload) =>
      manager.routeBridgeRequest(sessionId, payload),
    recordPersistedToolDetail: (toolCallId, detail) => {
      manager.toolDetails.set(toolCallId, detail)
      manager.notifyToolDetailReady(toolCallId, detail)
    },
    broadcastToSessionPorts: (sessionId, message) => {
      const session = manager.sessions.get(sessionId)
      if (!session) return
      const tagged = { ...message, sessionId }
      for (const port of session.ports) {
        port.postMessage(tagged)
      }
    },
  })
}

export function createPortRouter(manager: SharedWorkerSessionManager): PortMessageRouter {
  return new PortMessageRouter({
    handleSessionMessage: (port, message) =>
      manager.frameRouter.handleSessionMessage(port, message),
    setHostBridgePort: (port, fromRuntimeHost, holdPage) =>
      manager.bridgeRouter.setHostPort(port, { fromRuntimeHost, holdPage }),
    hostBridgePortGone: port => manager.bridgeRouter.windowPortGone(port),
    runtimeHostSaid: (isAppStart, use) => manager.runtimeHub.appStart.told(isAppStart, use),
    handlePortDisconnect: port => manager.handlePortDisconnect(port),
    attachRuntimePort: (port, homeDir, panelId, delegate) =>
      manager.runtimeHub.attachPort(port, homeDir, panelId, delegate),
    buildSessionListPayload: () => manager.buildSessionListPayload(),
    detachSessionPort: (sessionId, port) =>
      manager.detachSessionPort(sessionId, port),
    deleteSession: (port, sessionId, requestId) =>
      void manager.listMutations.enqueueSessionDelete(port, sessionId, requestId),
    retitleSession: (port, sessionId, title, requestId) =>
      void manager.listMutations.handleSessionRename(port, sessionId, title, requestId),
    pinSession: (port, sessionId, pinned, requestId) =>
      void manager.listMutations.handleSessionPin(port, sessionId, pinned, requestId),
    detachSession: (port, sessionId, requestId) =>
      void manager.listMutations.handleSessionDetach(port, sessionId, requestId),
    archiveSession: (port, sessionId, archived, requestId) =>
      void manager.listMutations.handleSessionArchive(port, sessionId, archived, requestId),
    forkSession: (
      port,
      fromSessionId,
      cutUuid,
      requestId,
      moveCutMessageToDraft,
      title,
      replacesSource,
      retarget,
      sideChat,
    ) =>
      void manager.listMutations.handleSessionFork(
        port,
        fromSessionId,
        cutUuid,
        requestId,
        moveCutMessageToDraft,
        title,
        replacesSource,
        retarget,
        sideChat,
      ),
    handleTaskStop: (port, message) => manager.handleTaskStop(port, message),
    handleTaskResume: (port, message) => manager.handleTaskResume(port, message),
    handleTaskTranscript: (port, message) =>
      manager.handleTaskTranscript(port, message),
    handleTaskTurnDiff: (port, message) => {
      const { sessionId, requestId, turnIndex } = message
      port.postMessage({
        type: 'task.turnDiff',
        payload: {
          sessionId,
          requestId,
          turnIndex,
          files: manager.subAgents.turnDiffFiles(sessionId, turnIndex),
        },
      })
    },
    handleSessionTranscript: (port, message) =>
      manager.handleSessionTranscript(port, message),
    handleRecoverBackground: message =>
      void manager.backgroundRows.handleRecoverBackground(message.sessionId),
    handleSubscribe: (port, all, sessionIds) =>
      manager.handleSubscribe(port, all, sessionIds),
    handleUnsubscribe: (port, all, sessionIds) =>
      manager.handleUnsubscribe(port, all, sessionIds),
    handleToolDetailSubscribe: (port, toolCallIds, sessionIdHint) =>
      manager.toolDetailLoader.handleToolDetailSubscribe(port, toolCallIds, sessionIdHint),
    handleToolDetailUnsubscribe: (port, toolCallIds) =>
      manager.toolDetailLoader.handleToolDetailUnsubscribe(port, toolCallIds),
    handleTraceFlush: (port, requestId) =>
      manager.handleTraceFlush(port, requestId),
    handleTraceSubscribe: (port, traceId) =>
      manager.handleTraceSubscribe(port, traceId),
    handleTraceUnsubscribe: port => manager.handleTraceUnsubscribe(port),
  })
}

export function createPermissionRelay(manager: SharedWorkerSessionManager): PermissionRelayRouter {
  return new PermissionRelayRouter({
    workerOf: sessionId => manager.sessions.get(sessionId)?.worker,
    sessionIds: () => manager.sessions.keys(),
    isHeadless: sessionId => manager.routines.has(sessionId),
    subAgentOf: sessionId => {
      const run =
        manager.taskRegistry.getLiveByType(sessionId, 'local_agent') ??
        manager.taskRegistry.getFinishedByType(sessionId, 'local_agent')
      if (!run) return undefined
      const live = manager.taskRegistry.getLiveByType(sessionId, 'local_agent')
      return {
        spawnerSessionId: run.spawnerSessionId,
        taskId: run.taskId,
        description: run.description,
        agentType: run.agentType,
        ...(live?.background ? { background: true } : {}),
      }
    },
    stopForDeniedAsk: sessionId => {
      manager.subAgents.stopRun(sessionId, { deniedAsk: true })
    },
    teammateOf: sessionId => {
      const entry = manager.sessions.get(sessionId)
      return entry?.spawnerSessionId
        ? { leadSessionId: entry.spawnerSessionId, ...(entry.teammateName ? { name: entry.teammateName } : {}) }
        : undefined
    },
  })
}

export function createFrameRouter(manager: SharedWorkerSessionManager): SessionFrameRouter {
  return new SessionFrameRouter({
    panelOfSession: manager.panelOfSession,
    sessions: manager.sessions,
    runtimeHub: manager.runtimeHub,
    taskDelivery: manager.taskDelivery,
    tracer: manager.tracer,
    getInitOrchestrator: () => manager.initOrchestrator,
    getProposals: () => manager.proposals,
    getChildReports: () => manager.childReports,
    getFsSummaries: () => manager.fsSummaries,
    getHostEnvironment: () => manager.hostEnvironment,
    getLastInitTemplate: () => manager.lastInitTemplate,
    interruptCascade: (...args) => manager.interruptCascade(...args),
    stopAsked: sessionId =>
      noteModSessionStop(sessionId, { isTurnRunning: manager.sessions.get(sessionId)?.worker.isBusy() === true }),
    startEnvironmentAtOpen: (sessionId, templateType, replace, built) =>
      manager.environmentAtOpen.start(sessionId, templateType, replace, built),
    folderExists: async path => {
      const fs = manager.bootServices.getManagerFs()
      return fs ? (await fs.stat(path)).isDirectory() : true
    },
  })
}

export function createInitOrchestrator(manager: SharedWorkerSessionManager): SessionInitOrchestrator {
  return new SessionInitOrchestrator({
    getEntry: sessionId => manager.sessions.get(sessionId),
    ensureStorage: storagePath =>
      manager.storageCoordinator.ensureStorage(storagePath),
    reconcilePersistedSessionBinding: (sessionId, payload) =>
      manager.summaryRepo.reconcilePersistedSessionBinding(sessionId, payload),
    prepareWorkerStorageTarget: (sessionId, payload) =>
      manager.storageCoordinator.prepareWorkerStorageTarget(sessionId, payload),
    prepareWorkerStorage: (sessionId, payload) =>
      manager.storageCoordinator.prepareWorkerStorage(sessionId, payload),
    createWorker: (sessionId, backend) =>
      manager.workerFactory.create(sessionId, backend),
    registerEntry: (sessionId, worker, instanceId, ports) =>
      manager.registerSessionEntry(sessionId, {
        worker,
        instanceId,
        ports,
      }),
    isSessionMarkedShutdown: sessionId =>
      manager.isSessionMarkedShutdown(sessionId),
    markSessionShutdown: (sessionId, shutdownAt, opts) =>
      manager.markSessionShutdown(sessionId, shutdownAt, opts),
    wasTeammateTornDown: sessionId => manager.teams.wasTornDown(sessionId),
    projectRouteOf: sessionId =>
      manager.groupedStorage?.projectRouteOf(sessionId),
    deleteSessionInDir: (projectDir, sessionId) =>
      manager.groupedStorage?.deleteSessionInDir(projectDir, sessionId) ??
      Promise.resolve(),
    setLastInitTemplate: payload => {
      manager.lastInitTemplate = payload
      manager.bootServices.onHostManifestChanged()
    },
    announceSessionStatus: sessionId => manager.feed.announceStatus(sessionId),
    notifySessionUpserted: sessionId => manager.notifySessionUpserted(sessionId),
    trace: (event, traceId, attrs) =>
      manager.tracer.event(event, { traceId, attrs }),
  })
}
