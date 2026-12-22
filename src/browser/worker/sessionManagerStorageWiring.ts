// Session storage, summaries, meta records and list mutations of the session manager.
import { SessionStorageCoordinator } from './SessionStorageCoordinator'
import { SessionSummaryRepository } from './SessionSummaryRepository'
import { SessionListMutations } from './SessionListMutations'
import { SessionMetaRecords } from './SessionMetaRecords'
import { SessionArchiveSettler } from './SessionArchiveSettler'
import { withRecentFolder } from '../../utils/workspaceState'
import { isSandboxProjectRoot } from '../webview/projectTree'
import { EnvironmentAtOpen } from './environmentAtOpen'
import type { SharedWorkerSessionManager } from './SharedWorkerSessionManager'

export function createStorageCoordinator(manager: SharedWorkerSessionManager): SessionStorageCoordinator {
  return new SessionStorageCoordinator({
    getDirectBridgeTransport: () => manager.bridgeRouter.getDirectTransport(),
    onStorageReady: () => {
      // Sidebar summary preload — background, throttled; nothing on the
      // boot-critical path awaits it (the worker.init reconcile does its own
      // targeted read, see `reconcilePersistedSessionBinding`).
      void manager.summaryRepo.preloadFsSummaries()
      // Provider trust is needed synchronously when a frame is rendered, so
      // it is cached here. The AUTHORITATIVE read is the async one the spawn
      // path does (SpawnAgentTool) — this cache only labels messages.
      void manager.refreshProviderTrust()
      manager.bootServices.onStorageReady()
    },
  })
}

export function createSummaryRepo(manager: SharedWorkerSessionManager): SessionSummaryRepository {
  return new SessionSummaryRepository(
    manager.storageCoordinator,
    {
      tracer: manager.tracer,
      isSessionLive: sessionId => manager.sessions.has(sessionId),
      onPreloadComplete: () => {
        // After preload, send each fs-only session to list subscribers so
        // their sidebar snaps from "live only" to the full list. Per-session
        // subscribers already see their targets via the subscribe handler's
        // immediate flush, so they don't need anything here.
        const listSubscribers = manager.getListSubscribers()
        if (listSubscribers.length === 0) return
        const snapshot = {
          type: 'session.list' as const,
          payload: { sessions: manager.buildSessionInfoList() },
        }
        for (const port of listSubscribers) {
          port.postMessage(snapshot)
        }
      },
      notifySessionUpserted: sessionId => manager.notifySessionUpserted(sessionId),
    },
  )
}

export function createMetaRecords(manager: SharedWorkerSessionManager): SessionMetaRecords {
  return new SessionMetaRecords({
    sessions: manager.sessions,
    runtimeHub: manager.runtimeHub,
    storageCoordinator: manager.storageCoordinator,
    deletingSessions: manager.deletingSessions,
    startStates: manager.startStates,
    taskDelivery: manager.taskDelivery,
    tracer: manager.tracer,
    getStorage: () => manager.storage,
    getGroupedStorage: () => manager.groupedStorage,
    getFsSummaries: () => manager.fsSummaries,
    getHostEnvironment: () => manager.hostEnvironment,
    getTeams: () => manager.teams,
    awaitsStoreBind: (...args) => manager.awaitsStoreBind(...args),
    patchSessionRecord: (...args) => manager.patchSessionRecord(...args),
    readPersistedEntries: (...args) => manager.readPersistedEntries(...args),
  })
}

export function createArchiveSettler(manager: SharedWorkerSessionManager): SessionArchiveSettler {
  return new SessionArchiveSettler({
    sessions: manager.sessions,
    worktreeSettles: manager.worktreeSettles,
    bridgeRouter: manager.bridgeRouter,
    taskRegistry: manager.taskRegistry,
    getTeams: () => manager.teams,
    getCloseTerminalsForSession: () => manager.closeTerminalsForSession,
    getStorage: () => manager.storage,
    getFsSummaries: () => manager.fsSummaries,
    interruptSessionTurn: (...args) => manager.interruptSessionTurn(...args),
    stopRunningSubAgentsForParent: (...args) => manager.stopRunningSubAgentsForParent(...args),
    patchSessionRecord: (...args) => manager.patchSessionRecord(...args),
    sessionTerminalCwd: (...args) => manager.sessionTerminalCwd(...args),
    generateBridgeRequestId: (...args) => manager.generateBridgeRequestId(...args),
  })
}

export function createEnvironmentAtOpen(manager: SharedWorkerSessionManager): EnvironmentAtOpen {
  return new EnvironmentAtOpen({
    fs: () => manager.bootServices.getManagerFs(),
    homeDir: () => manager.homeDir ?? undefined,
    waitForInit: async sessionId => {
      await manager.sessions.get(sessionId)?.worker.waitForInit?.()
    },
    projectRoot: sessionId => manager.getSessionProjectRoot(sessionId),
    hasMessages: sessionId => manager.sessionHasMessages(sessionId),
    write: (sessionId, copy) => manager.writeEnvironmentNow(sessionId, copy),
    noteFolder: async path => {
      if (!isSandboxProjectRoot(path)) await manager.runtimeHub.workspace.update(state => withRecentFolder(state, path, Date.now()))
    },
  })
}

export function createListMutations(manager: SharedWorkerSessionManager): SessionListMutations {
  return new SessionListMutations({
    sessions: manager.sessions,
    deletingSessions: manager.deletingSessions,
    dirtySessionCounters: manager.dirtySessionCounters,
    legacyStreamEndedSessions: manager.legacyStreamEndedSessions,
    recoveredRunJs: manager.recoveredRunJs,
    recoveredBash: manager.recoveredBash,
    recoveredSuperShell: manager.recoveredSuperShell,
    recoveredTitles: manager.recoveredTitles,
    backgroundRecovered: manager.backgroundRecovered,
    skillEventsWriteTimers: manager.skillEventsWriteTimers,
    recordedCliConversations: manager.recordedCliConversations,
    startStates: manager.startStates,
    panelOfSession: manager.panelOfSession,
    summaryRepo: manager.summaryRepo,
    bundles: manager.bundles,
    taskDelivery: manager.taskDelivery,
    toolDetailLoader: manager.toolDetailLoader,
    getStorage: () => manager.storage,
    getGroupedStorage: () => manager.groupedStorage,
    getSessionMeta: () => manager.sessionMeta,
    getFsSummaries: () => manager.fsSummaries,
    getBootServices: () => manager.bootServices,
    getCloseTerminalsForSession: () => manager.closeTerminalsForSession,
    getRuntimeSessionSurface: () => manager.runtimeSessionSurface,
    getFeed: () => manager.feed,
    getTeams: () => manager.teams,
    getChildReports: () => manager.childReports,
    getProposals: () => manager.proposals,
    getFamily: () => manager.family,
    buildSessionInfo: sessionId => manager.buildSessionInfo(sessionId),
    getSubscribersFor: sessionId => manager.getSubscribersFor(sessionId),
    cascadeSubAgentsOnParentClose: sessionId => manager.cascadeSubAgentsOnParentClose(sessionId),
    awaitsStoreBind: entry => manager.awaitsStoreBind(entry),
    patchSessionRecord: (sessionId, patch, opts) => manager.patchSessionRecord(sessionId, patch, opts),
    cliConversationStore: () => manager.cliConversationStore(),
    sessionTerminalCwd: sessionId => manager.sessionTerminalCwd(sessionId),
  })
}
