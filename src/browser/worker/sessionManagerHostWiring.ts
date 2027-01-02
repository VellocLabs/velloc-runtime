// Host bridge, runtime hub, host capabilities and boot services of the session manager.
import { createNativePrimitives } from '../bridge/nativePrimitives'
import { createSystemBrowser } from '../runtimeHub/systemBrowser'
import { installTrayPlanUsage } from '../runtimeHub/trayPlanUsage'
import { PLAN_USAGE_PRIMITIVE } from '../bridge/protocol/systemPrefs'
import { APP_WINDOW_PRIMITIVE, FOCUS_APP_WINDOW_PRIMITIVE } from '../bridge/protocol/appWindow'
import { cliOfTypeInAnyChannel } from '../../prompting/templateCatalog'
import {
  FsxSearchService,
  RuntimeHub,
  installSessionSurface,
  registerCustomizePageCapability,
  registerFsxCapability,
  registerTerminalCapability,
} from '../runtimeHub'
import { CustomizePageService } from '../../customize/CustomizePageService'
import { createCustomizePageHostSource } from '../../customize/customizePageHost'
import { createFileViewerWindow } from '../runtimeHub/fileViewerWindow'
import { createDirectoryOfferDeps } from '../../customize/directoryOfferHost'
import { getWebUiBridgeHandler } from './webUiBridge/registry'
import { initBuiltinWebUiBridgeHandlers } from './webUiBridge/initBuiltinHandlers'
import { refreshUnwatchedCatalogs } from './sessionCatalogRefresh'
import { hostEnvironmentOf } from './sessionOpenComposer'
import { NEXUS_INTERFACE_VERSION } from '../bridge/protocol/interfaceVersion'
import { refreshTraceGates, takePublishedEnvironment } from './liveTraceGates'
import { releaseIdleReviewSessions } from '../../codeReview/review-channel'
import { retireRuntimeRealm } from './runtimeAliveLock'
import { BridgeRequestRouter } from './BridgeRequestRouter'
import { ManagerBootServices } from './ManagerBootServices'
import type { SharedWorkerSessionManager } from './SharedWorkerSessionManager'

export function createBridgeRouter(manager: SharedWorkerSessionManager): BridgeRequestRouter {
  return new BridgeRequestRouter({
    getSessionWorker: sessionId => manager.sessions.get(sessionId)?.worker,
    listSessionIds: () => manager.sessions.keys(),
    hasLiveTurn: () =>
      [...manager.sessions.values()].some(entry => entry.worker.isBusy() || entry.worker.isHaltedOnUser()),
    hasRunningTurn: () => [...manager.sessions.values()].some(entry => entry.worker.isBusy()),
    onHostPortDead: () => manager.bootServices.onHostPortDead(),
    onDirectTransportChanged: transport => {
      manager.runtimeHub.handleDirectTransportChanged(transport)
      if (transport) {
        manager.bootServices.onDirectTransportAttached(transport)
        manager.maybeAdoptPersistentShells()
        manager.notifySessionsOfHostTransport()
        void manager.storageCoordinator
          .handleDirectTransportAttached()
          .catch(error => {
            manager.tracer.event('worker.manager.storage.refreshFailed', {
              attrs: {
                message:
                  error instanceof Error ? error.message : String(error),
              },
            })
          })
      } else {
        manager.storageCoordinator.handleDirectTransportDetached()
        manager.bootServices.onDirectTransportDetached()
      }
    },
  })
}

export function createRuntimeHub(manager: SharedWorkerSessionManager): RuntimeHub {
  return new RuntimeHub({
    getDirectBridgeTransport: () => manager.bridgeRouter.getDirectTransport(),
    createBridgeRequestId: () => manager.generateBridgeRequestId(),
    applyAgentSettingsToAllSessions: config =>
      manager.applyAgentSettingsToAllSessions(config),
    reloadPluginsOnAllSessions: () => manager.reloadPluginsOnAllSessions(),
    reloadModsOnAllSessions: () => manager.reloadModsOnAllSessions(),
    onProvidersChanged: () => refreshUnwatchedCatalogs(manager.sessions.values()),
    whenSessionIdle: (sessionId, signal, onWaiting) => manager.idleWaiters.wait(sessionId, signal, onWaiting),
    submitToSession: (sessionId, payload) => {
      if (!manager.sessions.has(sessionId) || !manager.runtimeSessionSurface) return false
      manager.runtimeSessionSurface.submit(sessionId, payload)
      return true
    },
    runtimeVersion: `interface-${NEXUS_INTERFACE_VERSION}`,
    resolveHomeDir: () => manager.storageCoordinator.resolveHomeDir(),
    readStoredReviewSnapshot: sessionId => manager.metaRecords.readStoredReviewSnapshot(sessionId),
    // A client started viewing a session: it needs that session's full status,
    // not a delta against a state it never saw.
    onPresenceChanged: change => {
      if (change.viewing) manager.feed.announceStatus(change.viewing)
    },
    sessionProjectRoots: () => manager.sessionProjectRoots(),
    panelOfSession: sessionId => manager.panelOfSession.get(sessionId),
  })
}

export function createFsxSearch(manager: SharedWorkerSessionManager): FsxSearchService {
  return new FsxSearchService({
    spawner: () => {
      const transport = manager.bridgeRouter.getDirectTransport()
      if (!transport) return null
      const manifest = manager.hostEnvironment?.hostManifest ?? manager.lastInitTemplate?.hostManifest ?? undefined
      const primitives = createNativePrimitives({
        transport,
        createRequestId: () => manager.generateBridgeRequestId(),
        manifest,
      })
      return (spec, handlers) => primitives.shell.spawnArgvStream(spec, handlers)
    },
    publish: (id, payload, opts) => manager.runtimeHub.broker.publish(id, payload, opts),
    dropTopic: id => manager.runtimeHub.broker.dropTopic(id),
    connections: () => manager.runtimeHub.list(),
  })
}

export function wireHostCapabilities(manager: SharedWorkerSessionManager): void {
  manager.runtimeHub.broker.registerProvider(manager.fsxSearch.topicProvider())
  const hostPrimitives = () => {
    const transport = manager.bridgeRouter.getDirectTransport()
    if (!transport) return null
    const manifest = manager.hostEnvironment?.hostManifest ?? manager.lastInitTemplate?.hostManifest ?? undefined
    return {
      manifest,
      primitives: createNativePrimitives({
        transport,
        createRequestId: () => manager.generateBridgeRequestId(),
        manifest,
      }),
    }
  }
  manager.runtimeHub.setSystemBrowser(createSystemBrowser({
    spawner: () => {
      const host = hostPrimitives()
      return host ? (spec, handlers) => host.primitives.shell.spawnArgvStream(spec, handlers) : null
    },
    homeDir: () => manager.homeDir ?? null,
    opener: () => {
      const host = hostPrimitives()
      if (!host?.manifest?.primitives?.includes('ui.openExternal')) return null
      return url => host.primitives.ui.openExternal(url)
    },
    appWindows: () => {
      const host = hostPrimitives()
      if (!host?.manifest?.primitives?.includes(APP_WINDOW_PRIMITIVE)) return null
      const canFocus = () => host.manifest?.primitives?.includes(FOCUS_APP_WINDOW_PRIMITIVE) === true
      return {
        canFocus,
        list: () => host.primitives.ui.listAppBrowsers(),
        open: (browser, url) => host.primitives.ui.openAppWindow(browser, url),
        focus: async (browser, url, skip) =>
          canFocus() && host.primitives.ui.focusAppWindow(browser, url, skip),
      }
    },
  }))
  installTrayPlanUsage(() => {
    const host = hostPrimitives()
    if (!host?.manifest?.primitives?.includes(PLAN_USAGE_PRIMITIVE)) return null
    return groups => host.primitives.systemPrefs.setPlanUsage(groups)
  }, () => manager.bridgeRouter.getDirectTransport())
  // `fsx`: client file access, resolved against the session's own cwd,
  // project root and scratchpad as its worker last reported them.
  registerFsxCapability(manager.runtimeHub.registry, {
    sessionRoots: sessionId => {
      const entry = manager.sessions.get(sessionId)
      if (!entry) return null
      const snapshot = entry.worker.getSnapshot()
      const cwd = snapshot?.cwd ?? entry.projectRoot
      if (!cwd) return null
      const projectRoot = snapshot?.projectRoot ?? entry.projectRoot
      const scratchpadDir = snapshot?.scratchpadDir
      return { cwd, ...(projectRoot ? { projectRoot } : {}), ...(scratchpadDir ? { scratchpadDir } : {}) }
    },
    showInViewer: createFileViewerWindow(() => {
      const transport = manager.bridgeRouter.getDirectTransport()
      const manifest = manager.hostEnvironment?.hostManifest ?? manager.lastInitTemplate?.hostManifest ?? undefined
      if (!transport || !manifest?.capabilities.includes('webWindow')) return null
      return createNativePrimitives({
        transport,
        createRequestId: () => manager.generateBridgeRequestId(),
        manifest,
      }).webWindow
    }),
  }, manager.fsxSearch)
  // `customizePage` (F-35): this window's Customize tab, its page channel,
  // the plugin or connector the page shows, looked up and installed on Add.
  registerCustomizePageCapability(
    manager.runtimeHub.registry,
    manager.runtimeHub.broker,
    new CustomizePageService(
      createCustomizePageHostSource({
        getTransport: () => manager.bridgeRouter.getDirectTransport(),
        getManifest: () => manager.hostEnvironment?.hostManifest ?? manager.lastInitTemplate?.hostManifest ?? undefined,
        createRequestId: () => manager.generateBridgeRequestId(),
      }),
      createDirectoryOfferDeps({
        getContext: () => manager.runtimeHub.context.webUiBridge,
        getHandler: capability => {
          initBuiltinWebUiBridgeHandlers()
          return getWebUiBridgeHandler(capability)
        },
        createRequestId: () => manager.generateBridgeRequestId(),
      }),
    ),
  )
  manager.runtimeSessionSurface = installSessionSurface(manager.runtimeHub, {
    dispatch: (port, data) =>
      manager.portRouter.handle(port, { data } as MessageEvent),
    attachSessionPort: (sessionId, port) => {
      const session = manager.sessions.get(sessionId)
      if (!session) return false
      session.ports.add(port)
      return true
    },
    detachSessionPort: (sessionId, port) => manager.detachSessionPort(sessionId, port),
    subscribeSessionList: port => manager.portHub.subscribe(port, true, []),
    unsubscribeSessionList: port => manager.portHub.unsubscribe(port, true, []),
    getSessionSnapshot: sessionId =>
      manager.sessions.get(sessionId)?.worker.getSnapshot() ?? null,
    getAgentChanges: sessionId => manager.subAgents.changeSections(sessionId),
    buildSessionInfoList: () => manager.buildSessionInfoList(),
    isSessionListComplete: () => manager.summaryRepo.isListComplete(),
    buildSessionSummary: () => manager.feed.buildSummaryPayload(),
    loadToolDetail: (sessionId, toolCallId) =>
      manager.toolDetailLoader.loadToolDetailForRuntime(sessionId, toolCallId),
    loadPersistedTranscript: sessionId =>
      manager.loadPersistedTranscript(sessionId),
    openSession: (port, open, panelId) => manager.frameRouter.openSession(port, open, panelId),
    knownProjectRoots: sessionScope => manager.runtimeHub.knownProjectRoots(sessionScope),
    publishHostEnvironment: environment => {
      const taken = takePublishedEnvironment(manager.hostEnvironment, hostEnvironmentOf(environment))
      manager.hostEnvironment = taken.environment
      refreshTraceGates(manager.sessions.values())
      // A publish that only states the trace gates changes nothing below.
      if (taken.gatesOnly) return
      manager.bootServices.onHostManifestChanged()
      // Manifest gate: arm the runtime's remoteAccess driver only when
      // the host advertises the capability. An older binary (no
      // 'remoteAccess' in capabilities) leaves it disarmed so ZERO host
      // calls are made — the no-interface-version-bump rule.
      manager.runtimeHub.setRemoteAccessSupported(
        manager.hostEnvironment.hostManifest?.capabilities?.includes('remoteAccess') ?? false,
      )
      // Same gate for the tab pictures a paired device may watch (F-24).
      manager.runtimeHub.setBrowserViewSupported(
        manager.hostEnvironment.hostManifest?.capabilities?.includes('browserView') ?? false,
      )
      // The manifest says whether the host serves the persistent shells the
      // background-shell registry is built on.
      manager.maybeAdoptPersistentShells()
    },
    getRestartReadinessInputs: () => manager.restartReadinessInputs(),
    retireRuntime: () => retireRuntimeRealm(() => manager.runtimeHub.dispose()),
    flushTrace: () => ({
      records: manager.tracer.drain(),
      logEntries: manager.workerLogBuffer.drain(),
    }),
  })
}

export function createBootServices(manager: SharedWorkerSessionManager): ManagerBootServices {
  return new ManagerBootServices({
    getDirectBridgeTransport: () => manager.bridgeRouter.getDirectTransport(),
    createBridgeRequestId: () => manager.generateBridgeRequestId(),
    getHomeDir: () => manager.homeDir,
    resolveHomeDir: () => manager.storageCoordinator.resolveHomeDir(),
    getLocale: () => manager.hostEnvironment?.locale ?? manager.lastInitTemplate?.locale,
    reloadPluginsOnAllSessions: () => manager.reloadPluginsOnAllSessions(),
    getHostEnvironment: () => manager.hostEnvironment,
    getHostManifest: () =>
      manager.hostEnvironment?.hostManifest ?? manager.lastInitTemplate?.hostManifest ?? null,
    storageRoot: () => manager.storagePath,
    spawnHeadlessSession: params =>
      manager.routines.spawnHeadlessSession(params),
    spawnAppRun: job => manager.routines.spawnAppRun(job),
    deliverRoutineToSession: params => manager.deliverRoutineToSession(params),
    canDeliverRoutineToSession: sessionId =>
      manager.canDeliverRoutineToSession(sessionId),
    scheduleSummary: () => manager.feed.scheduleSummary(),
    isAnySessionBusy: () =>
      [...manager.sessions.values()].some(entry => entry.worker.isBusy()),
    releaseIdleSessionCaches: () => {
      releaseIdleReviewSessions(sessionId => manager.sessions.get(sessionId)?.worker.isBusy() ?? false)
      manager.taskRegistry.compactSharedText()
    },
    getSessionCwd: sessionId => manager.sessionTerminalCwd(sessionId),
    cliConversations: manager.cliConversationStore(),
    trace: (event, data) =>
      manager.tracer.event(event, { attrs: data ?? {} }),
  })
}

export function wireTerminals(manager: SharedWorkerSessionManager): void {
  // The `terminal` capability and its topics (F-31), over the runtime's own
  // terminal service: `manager`, and a CLI session's terminals `full` (F-34).
  registerTerminalCapability(manager.runtimeHub.registry, manager.runtimeHub.broker, {
    service: manager.bootServices.terminals,
    isCliSession: sessionId => cliOfTypeInAnyChannel(manager.sessions.get(sessionId)?.templateType) !== undefined,
  })
  // A CLI session's running indicator follows its CLI (F-34).
  manager.bootServices.terminals.subscribe(event => {
    if (event.kind === 'cliBusy') manager.feed.scheduleSummary()
  })
}
