import type { BackgroundShellLaunch } from '../../toolkit/run/backgroundShellSink'
import {
  type FastCallFinish,
  type FastCallStart,
  type ForkTaskFinish,
  type ForkTaskStart,
  type RunJsTaskFinish,
  type RunJsTaskStart,
} from '../../backgroundTasks/sideTaskSink'
import { snapshotNeedsAnswer, snapshotTakesNoTurn, snapshotWaitingFor } from '../../utils/sessionNeedsAnswer'
import { SessionBundleWriter } from './SessionBundleWriter'
import { SessionFrameRouter } from './SessionFrameRouter'
import { SUBMIT_PRIORITY } from './submitPriority'
import { SessionMetaRecords } from './SessionMetaRecords'
import { SessionArchiveSettler } from './SessionArchiveSettler'
import { BackgroundRowRecovery } from './BackgroundRowRecovery'
import { SessionWorkerFactory } from './SessionWorkerFactory'
import { projectSessionInfo } from './sessionInfoProjection'
import type {
  BrowserConversationStore,
  BrowserSessionCounters,
  BrowserSessionMetadata,
} from '../../sessions/sessionStore'
import { isMessageLike } from '../../sessions/sessionStore'
import { readableRows } from '../../sessions/sessionRecords'
import {
  familyOf,
  lineageInputFromRelationFields,
  type ChildReport,
  type ChildStartState,
  type SessionLineageInput,
} from '../../sessions/sessionLineage'
import {
  setChildSessionSpawner,
  type ChildSessionSpawnParams,
} from '../../sessions/childSessionSpawner'
import { ProposalBoard, setProposalBoard } from '../../sessions/proposalBoard'
import { ChapterBook, setChapterBook } from '../../sessions/chapterBook'
import type { SessionEnvironment } from '../../sessions/sessionEnvironment'
import { matchKnownProjectRoot } from '../runtimeHub/knownProjects'
import type { CliConversationRecord, CliConversationStore } from '../../terminal/TerminalService'
import { createCliConversationStore } from './cliConversationStore'
import type { BrowserToolCallDetailRecord } from '../../utils/toolCallDetails'
import { installSessionTracer } from '../../utils/sessionTrace'
import { loadSessionTrustResolver } from '../../team/sessionTrust'
import type { ProviderTrust } from '../../settings/providerTrust'
import { installWorkerLogCapture } from '../../utils/workerLogBuffer'
import type { AgentRuntimeWorkerOptions } from './AgentRuntimeWorker'
import type { Message } from '../../runtime/RuntimeTypes'
import type { AgentToolKind } from './AgentTurnState'
import type { AgentRuntimeWorkerHandle } from './AgentRuntimeWorkerHandle'
export type { AgentRuntimeWorkerHandle } from './AgentRuntimeWorkerHandle'
import type {
  AgentRuntimeWorkerInitPayload,
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
  AgentRuntimeWorkerSnapshot,
} from './workerProtocol'
import { DEFAULT_TEMPLATE_TYPE } from './workerProtocol'
import type {
  SharedWorkerInboundMessage,
  SessionWorkerInboundMessage,
  SessionCard,
  SessionListPayload,
} from './sharedWorkerProtocol'
import { cliOfTypeInAnyChannel } from '../../prompting/templateCatalog'
import type { BrowserLlmSelection } from '../bridge/protocol/nexus_llm'
import type {
  NexusCurrentSessionPhase,
  NexusTaskInfo,
  NexusTaskKind,
  NexusTaskTranscriptEntry,
} from '../bridge/protocol/ui'
import {
  DEFAULT_PANEL_ID,
  FsxSearchService,
  type HostEnvironment,
  type SessionProjectRoot,
  type SessionSurface,
} from '../runtimeHub'
import { setTeammateSpawner } from '../../team/teammateSpawner'
import type { SubAgentSpawnParams } from '../../team/subAgentSpawner'
import {
  type SubAgentSnapshot,
  type SubAgentStopResult,
  type SubAgentResumeResult,
  type SubAgentListEntry,
} from '../../team/subAgentController'
import { TeamCoordinator } from './TeamCoordinator'
import { ChildSessionCoordinator } from './ChildSessionCoordinator'
import { SessionFamilyCoordinator } from './SessionFamilyCoordinator'
import { firstSentence } from '../../sessions/replyExcerpt'
import { setSessionDirectory } from '../../sessions/sessionDirectory'
import { ChildReportCoordinator } from './ChildReportCoordinator'
import type { SpawnTeammateParams } from '../../team/teamTypes'
import {
  raiseDesktopAlert,
  type DesktopAlert,
} from '../../notifications/desktopNotify'
import {
  TURN_END_HOOK_NOTIFICATION_TYPE,
  buildTurnEndNotification,
} from '../../notifications/turnEndNotification'
import { getProductName } from '../../branding/productName'
import { LruMap } from './LruMap'
import { DiagnosticsHub } from './DiagnosticsHub'
import type { TraceGates } from './liveTraceGates'
import { SharedWorkerPortHub } from './SharedWorkerPortHub'
import { TaskRegistry } from './TaskRegistry'
import { SideTaskCoordinator } from './SideTaskCoordinator'
import { RoutineCoordinator } from './RoutineCoordinator'
import type { RestartWorkInputs } from '../runtimeHub/restartReadiness'
import type { DeliverRoutineToSession } from '../../routines/SessionDeliveryRunner'
import { BackgroundShellCoordinator } from './BackgroundShellCoordinator'
import { SuperShellTaskCoordinator } from './SuperShellTaskCoordinator'
import { PluginTaskCoordinator } from './PluginTaskCoordinator'
import { SubAgentCoordinator } from './SubAgentCoordinator'
import { SessionFeedPublisher } from './SessionFeedPublisher'
import type { RecoveredRunJsRow } from './recoverRunJsRows'
import type { RecoveredTitleRow } from './recoverTitleRows'
import type { RecoveredBashRow } from './recoverBashRows'
import type { RecoveredSuperShellRow } from './recoverSuperShellRows'
import { setSkillEventLogPersister } from '../../skillLibrary/skillInvocationLog'
import { ManagerBootServices } from './ManagerBootServices'
import { SessionInitOrchestrator } from './SessionInitOrchestrator'
import { setMcpHostProvider, type McpHostAccess } from '../../mcp/mcpHost'
import { TaskControlSurface } from './TaskControlSurface'
import {
  ZERO_COUNTERS,
  type SubAgentRunState,
  type NexusTaskDeliveryResult,
  type NexusTaskState,
  type NexusFinishedTaskRecord,
} from './taskTypes'
import {
  formatTaskNotifications,
  isNextPriorityTaskResult,
  isSubAgentSessionId,
  isTeammateSessionId,
} from './taskProjection'
import { SessionIdleWaiters } from './sessionIdleWaiters'
import type { RelayInit } from './PermissionRelayRouter'
import type { ApprovalRelay } from './AgentPermissionCoordinator'
import type { RuleEdit } from '../../permissions/ruleUpdates'

import {
  createBridgeRouter,
  createRuntimeHub,
  createFsxSearch,
  wireHostCapabilities,
  createBootServices,
  wireTerminals,
} from './sessionManagerHostWiring'
import {
  createStorageCoordinator,
  createSummaryRepo,
  createMetaRecords,
  createArchiveSettler,
  createEnvironmentAtOpen,
  createListMutations,
} from './sessionManagerStorageWiring'
import {
  createEventRouter,
  createPortRouter,
  createPermissionRelay,
  createFrameRouter,
  createInitOrchestrator,
} from './sessionManagerRoutingWiring'
import {
  createToolDetailLoader,
  createTaskDelivery,
  createFeed,
  createSideTasks,
  createShells,
  createSuperShells,
  createPluginTasks,
  createRoutines,
  createSubAgents,
  createTaskControl,
  wireTaskLeaves,
} from './sessionManagerTaskWiring'
import {
  createTeams,
  createChildSessions,
  createProposals,
  createChapters,
  wireFamilyLeaves,
  createFamily,
} from './sessionManagerFamilyWiring'
import { isPluginTemplateId } from '../../mods/ui/uiManifest'
import { reopening, type SessionEntry } from './sessionEntry'

const TOOL_DETAIL_CACHE_MAX = 64


export type SharedWorkerSessionManagerOptions = {
  createWorker: (options: AgentRuntimeWorkerOptions) => AgentRuntimeWorkerHandle
  /**
   * Ends a session's terminals when its runtime ends (F-31). Default: the
   * manager's own terminal service; a test passes a recorder.
   */
  closeTerminalsForSession?: (sessionId: string) => void
}

export class SharedWorkerSessionManager {
  // The single worker-allocation recipe: instance-token mint +
  // emit closure + storage-backend pass-through live in the factory; the
  // sessions map (whose entry shape differs per caller) stays here.
  // Assigned in the constructor — it wraps `options.createWorker`.
  readonly workerFactory: SessionWorkerFactory
  readonly bootServices: ManagerBootServices
  /** Ends a session's terminals with its runtime (F-31); assigned in the constructor. */
  readonly closeTerminalsForSession: (sessionId: string) => void
  /** The `fsx` file search (F-9): its children run on the runtime's host port. */
  readonly fsxSearch: FsxSearchService
  readonly initOrchestrator: SessionInitOrchestrator
  readonly taskControl: TaskControlSurface
  readonly sessions = new Map<string, SessionEntry>()
  /** Requests waiting for a session's turn to end (`theme.useLook`). */
  readonly idleWaiters = new SessionIdleWaiters(sessionId => this.sessions.get(sessionId)?.worker.isBusy() ?? false)
  readonly worktreeSettles = new Map<string, Promise<void>>()
  /** Which panel opened each session — where its boot progress is published. */
  readonly panelOfSession = new Map<string, string>()
  /** Sessions whose in-memory counters changed during the current turn. */
  readonly dirtySessionCounters = new Set<string>()
  /** Sessions a `session.delete` is tearing down; metadata writes for them are refused. */
  readonly deletingSessions = new Set<string>()
  /** Compatibility state for worker handles without explicit boundary returns. */
  readonly legacyStreamEndedSessions = new Set<string>()
  readonly bridgeRouter = createBridgeRouter(this)
  // The UI ⇄ Runtime protocol hub: one ClientConnection per `bridge.attachRuntimePort`.
  // `runtimeVersion` is the bridge interface version.
  readonly runtimeHub = createRuntimeHub(this)
  // The protocol's session surface: `session.*` / `task.*` /
  // `diag.traceFlush` requests and the `sessions` / `session/<id>/*` / `tasks` /
  // `diag/trace` topics, as a strangler over this Manager's port protocol — the
  // hub's ONE virtual port goes through `portRouter.handle` like a page port,
  // and what the Manager posts back to it is published to topics. Installed in
  // the constructor (needs `portRouter`, a later field).
  runtimeSessionSurface: SessionSurface | null = null
  // Port subscription state is owned by the SharedWorkerPortHub (PR 8):
  // the connected-port set, per-port session subscriptions, and the
  // toolCallId → ports reverse index all live there. The Manager drives
  // the hub from the connect/disconnect/subscribe lifecycle and reads
  // subscribers back for broadcasts.
  readonly portHub = new SharedWorkerPortHub()
  // Tool-call detail LRU. Entries land here either via proactive
  // persistence (`worker.toolDetailPersisted`) or via explicit fs load
  // when a late subscriber asks for an id the worker never touched.
  readonly toolDetails = new LruMap<
    string,
    BrowserToolCallDetailRecord | null
  >(TOOL_DETAIL_CACHE_MAX)
  // RECOVERED run_js drawer rows per loaded session — rebuilt from each full
  // transcript emission (worker.messages, mode 'full'), so the drawer's
  // "Super Edit" section survives an app restart even though the registry's
  // local_js records are worker-lifetime-only. The publisher merges these,
  // skipping call ids the registry still knows. Cleared on session dispose.
  readonly recoveredRunJs = new Map<string, RecoveredRunJsRow[]>()
  // Same restart-recovery story for background shells (`local_bash`): the
  // registry's shell records are worker-lifetime-only, but a loaded session's
  // transcript still holds every backgrounded command + its output-file path,
  // so the drawer's shell rows survive an app restart. The process itself is
  // long dead — this is read-only history (no Stop/Resume). Cleared on dispose.
  readonly recoveredBash = new Map<string, RecoveredBashRow[]>()
  // …and for SuperShell runs (`local_supershell`), which also need each call's
  // tool-detail sidecar: only the sidecar names a detached run's task id, whose
  // outcome is a later notification or TaskOutput read (recoverSuperShellRows.ts).
  // Cleared on dispose.
  readonly recoveredSuperShell = new Map<string, RecoveredSuperShellRow[]>()
  // …and for the session-title namer (`local_fast`, Sub-agents section): each
  // title it stored is an `ai-title` transcript entry, rebuilt into a finished
  // row. Only titles from before `lifetimeStartedAt` — later ones still have
  // their registry record. Cleared on dispose.
  readonly recoveredTitles = new Map<string, RecoveredTitleRow[]>()
  // The conversation each CLI session recorded in this runtime (F-34): a
  // worker's store persists its own metadata before it binds, which can
  // overwrite the record on disk, so the bind restores it from here.
  readonly recordedCliConversations = new Map<string, CliConversationRecord>()
  readonly lifetimeStartedAt = Date.now()
  // Sessions whose restart-recovered drawer rows have already been rebuilt this
  // lifetime — the LAZY gate. The transcript scan runs at most once per session,
  // triggered by the Background Tasks drawer opening (`task.recoverBackground`),
  // never eagerly on load. Cleared on dispose so a reopened session re-recovers.
  readonly backgroundRecovered = new Set<string>()
  // Recoveries still in flight. A Super Shell detail loaded meanwhile waits for
  // them, so a detached run shows its result instead of its hand-off.
  readonly backgroundRecoveries = new Map<string, Promise<void>>()
  // Restart persistence for the Skills-tab invocation event log
  // (`skillInvocationLog`, realm-global + in-memory). The Manager owns storage,
  // so it registers a write-through persister at construction and coalesces each
  // session's writes here (one timer per session, latest state wins), and reads
  // the `skill-events.json` sidecar back on session bind — once per session per
  // lifetime, promise-cached below — so the loaded/failed history
  // survives a process restart. See `ToolDetailLoader.ensureSkillEventsRecovered` /
  // `ToolDetailLoader.flushSkillEventsPersist`.
  readonly skillEventsWriteTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >()
  readonly skillEventsRecovery = new Map<string, Promise<void>>()
  // Live trace subscribers, owned by the DiagnosticsHub (PR 8). Each entry
  // maps a port to an optional traceId filter (undefined = receive every
  // record). The hub pushes `trace.record` to each entry as spans land in
  // the tracer, and owns the WHOLE source-subscription
  // lifecycle itself (install on first subscriber, teardown with the last,
  // through unsubscribe AND disconnect). The Manager's former duplicate
  // unsubscribe fields are gone: the disconnect path only tore down the
  // tracer half, leaving the worker-log listener installed forever.
  private readonly diagnostics = new DiagnosticsHub()
  // Single shared tracer for this realm. Records all spans across the
  // manager and every per-session BrowserRuntimeWorker.
  readonly tracer = installSessionTracer({ context: 'worker' })
  // Worker-realm console capture (console.warn/error + uncaught errors),
  // shared across the manager and every per-session worker in this realm.
  // Patches the global console once; the originals are still called.
  readonly workerLogBuffer = installWorkerLogCapture()
  // ---- Session-transcript storage ----------------
  // Backend bring-up (grouped home-anchored vs legacy flat layout), the
  // memoized home-dir probe, and per-session storage routing live in the
  // coordinator. The Manager supplies the transport getter (the direct
  // port installs after construction, via bridge.setPort) and kicks its
  // post-storage boot subsystems from `onStorageReady`. The read-only
  // getters below keep the Manager's many read sites (`this.storage.…`)
  // unchanged; every writer lives inside the coordinator.
  readonly storageCoordinator = createStorageCoordinator(this)
  get storage() {
    return this.storageCoordinator.getStorage()
  }
  /** Cached session-provider to trust lookup (`loadSessionTrustResolver`);
   *  null until the first load lands. Refreshed before every lead delivery
   *  (`TeamCoordinatorHost.refreshSessionTrust`), not only at boot. */
  private providerTrust:
    | ((pinnedProviderId: string | undefined) => ProviderTrust)
    | null = null
  get groupedStorage() {
    return this.storageCoordinator.getGroupedStorage()
  }
  get homeDir() {
    return this.storageCoordinator.getHomeDir()
  }
  get storagePath() {
    return this.storageCoordinator.storageRoot()
  }
  // ---- Session read-model caches ------------------
  // The live metadata overlay, fs-summary LRU, memoized routing scan,
  // persisted-projectRoot reconcile, and sidebar preload live in the
  // repository. The getters below keep the Manager's many map call sites
  // (`this.sessionMeta.…` / `this.fsSummaries.…`) unchanged; the
  // preload's "sidebar snap" broadcast stays here (it needs the ports).
  readonly summaryRepo = createSummaryRepo(this)
  get sessionMeta() {
    return this.summaryRepo.liveMeta
  }
  get fsSummaries() {
    return this.summaryRepo.fsSummaries
  }
  // Fork copies and complete-session writes (fork, import, child records).
  readonly bundles = new SessionBundleWriter(this.storageCoordinator, this.summaryRepo)
  // ---- Worker-event dispatch ----------------------
  // The dispatch ORDER for per-session worker outbound events lives in
  // the router; the Manager implements the branch bodies that still need
  // its state (sessions map, routine registry, subscriber ports) as the
  // host methods below. The sub-agent interception lives on the
  // SubAgentCoordinator.
  private readonly eventRouter = createEventRouter(this)
  // ---- Inbound port-message dispatch ---------------
  // The router owns WHICH branch runs per inbound message type (and the
  // trivial reply envelopes); the Manager implements the branch bodies
  // that need its state as the named host methods below.
  readonly portRouter = createPortRouter(this)

  // ---------- Routines subsystem (cron / scheduled / remote-triggered) ----------
  //
  // `lastInitTemplate` snapshots the most recent UI-initiated worker.init
  // payload so headless routine runs
  // (and background sub-agents / teammates) inherit the same
  // model/cwd/agentLoopSettings the user just used. The headless run
  // lifecycle itself lives on the RoutineCoordinator below.
  lastInitTemplate: AgentRuntimeWorkerInitPayload | null = null
  // The host half of every init payload (hostManifest, env, locale, storage
  // paths, trace gates, …), published by the desktop page
  // (`runtime.publishHostEnvironment`). `session.open` builds a session's init
  // from it, so a client that is not the desktop can open sessions too.
  hostEnvironment: HostEnvironment | null = null
  // Teammate lifecycle (registry + mailbox + aborts + spawn/deliver/
  // shutdown/teardown + lead inbox drain) is owned by the TeamCoordinator.
  // Assigned in the constructor (it needs the worker factory).
  readonly teams: TeamCoordinator
  // Child sessions (F-36): a session another session starts, fresh or forked.
  // Assigned in the constructor beside the teams.
  private readonly childSessions: ChildSessionCoordinator
  // A child's turn ends as a report to its parent, and the parent's model
  // is woken to read reports when it is safe to (F-36).
  readonly childReports: ChildReportCoordinator
  /** Child-session proposals (F-36): each session's cards, runtime-owned. */
  readonly proposals: ProposalBoard
  /** Chapter marks (F-37): each session's marked places, runtime-owned. */
  private readonly chapters: ChapterBook
  /** The start state of each session another session is starting, for the
   *  list projection; cleared once the first turn is queued, kept on failure. */
  readonly startStates = new Map<string, ChildStartState>()
  // The sessions of this runtime as a model sees them (F-36): list, describe,
  // read, message, stop, archive, detach. Assigned in the constructor.
  readonly family: SessionFamilyCoordinator
  // The two coalesced UI feeds — `session.currentState` (topbar pill,
  // composer gate) + `session.summary` (sidebar rows, Background Tasks
  // drawer) — live on the SessionFeedPublisher, which
  // also owns the current-session pointer. The Manager keeps the public
  // mark*/bind/setModel wrappers as the write points.
  readonly feed: SessionFeedPublisher
  // Unified task data is owned by the TaskRegistry (PR 6A integration):
  // live tasks, finished records, and the public-taskId → native-id index
  // all live there. The Manager drives the registry from register/finalize/
  // cascade and reads back via type-narrowed accessors.
  readonly taskRegistry = new TaskRegistry<NexusTaskState, NexusFinishedTaskRecord>()
  // Sub-agent and teammate asks shown in their owner's session; owner rule edits to descendants (F-13).
  private readonly permissionRelay = createPermissionRelay(this)
  // Side-task lifecycle (fork + fast-call) is owned by the SideTaskCoordinator.
  readonly sideTasks: SideTaskCoordinator
  // The headless routine-run lifecycle (registry + spawn/turn/finalize/
  // stop + emit interception, with the single terminal
  // authority) is owned by the RoutineCoordinator. Assigned in the
  // constructor (it needs the worker factory).
  readonly routines: RoutineCoordinator
  // Background shell lifecycle is owned by the BackgroundShellCoordinator.
  readonly shells: BackgroundShellCoordinator
  readonly superShells: SuperShellTaskCoordinator
  readonly pluginTasks: PluginTaskCoordinator
  /** Per owning session: the read of its plugin task files, once per
   *  lifetime (`ToolDetailLoader.restorePluginTasksFromDisk`). */
  readonly pluginTaskRestores = new Map<string, Promise<void>>()
  // Sub-agent waiter management + queries are owned by the SubAgentCoordinator.
  readonly subAgents: SubAgentCoordinator
  /** Tool-call detail, restart recovery and disk restores (`ToolDetailLoader`). */
  readonly toolDetailLoader = createToolDetailLoader(this)
  // Task delivery now owned by TaskDeliveryQueue. Flushed (injected as
  // one re-activation turn) when the parent is idle and not suppressed.
  readonly taskDelivery = createTaskDelivery(this)

  readonly metaRecords: SessionMetaRecords = createMetaRecords(this)

  readonly archiveSettler: SessionArchiveSettler = createArchiveSettler(this)

  readonly backgroundRows: BackgroundRowRecovery = new BackgroundRowRecovery({
    backgroundRecovered: this.backgroundRecovered,
    backgroundRecoveries: this.backgroundRecoveries,
    toolDetailLoader: this.toolDetailLoader,
    readPersistedEntries: (...args) => this.readPersistedEntries(...args),
  })

  readonly frameRouter: SessionFrameRouter = createFrameRouter(this)

  /** The environment a launch copies into a new session (F-9). */
  readonly environmentAtOpen = createEnvironmentAtOpen(this)

  /** Session-list mutations and the shared session disposal (`SessionListMutations`). */
  readonly listMutations = createListMutations(this)

  /**
   * Deliver a cron fire into an EXISTING session as a hidden, low-priority meta turn
   * (`delivery.mode === 'session'`). A missing entry → `session_gone`; `needsAnswer` defers; `isBusy`
   * is not checked (the queue delays). `routineFireId` arms the recursion guard.
   */
  deliverRoutineToSession(
    ...params: Parameters<DeliverRoutineToSession>
  ): ReturnType<DeliverRoutineToSession> {
    const { sessionId, routine } = params[0]
    const session = this.sessions.get(sessionId)
    if (!session) return 'session_gone'
    if (snapshotTakesNoTurn(session.worker.getSnapshot())) return 'busy_ask'
    // A session the user just halted (Stop → `TaskDeliveryQueue.isSuppressed`,
    // lifted by the next genuine submit) must not be revived by a routine
    // fire — the rule sub-agent results and team mail already follow
    // (`TeamMailboxRouter.leadCanTakeTurnNow`). Reported as `busy_ask`: the
    // verdict type has no "suppressed" arm, and the scheduler treats both as
    // "not now, keep the routine".
    if (this.taskDelivery.isSuppressed(sessionId)) return 'busy_ask'
    session.worker.enqueueSubmit(
      {
        type: 'worker.submitMessage',
        sessionId,
        payload: {
          prompt: routine.prompt,
          isMeta: true,
          routineFireId: routine.id,
        },
      } as SessionWorkerInboundMessage,
      SUBMIT_PRIORITY.delivery,
    )
    return 'accepted'
  }

  /**
   * Read-only readiness probe for a session-delivery target, consulted by
   * the scheduler before it consumes a routine's slot.
   *
   * `isBusy` IS checked here (unlike in `deliverRoutineToSession`, where a
   * busy session is a harmless race): skipping the tick is what keeps fires
   * from accumulating behind a long turn. See `SessionDeliveryRunner`.
   */
  canDeliverRoutineToSession(
    sessionId: string,
  ): 'ready' | 'session_gone' | 'busy' {
    const session = this.sessions.get(sessionId)
    if (!session) return 'session_gone'
    if (session.worker.isBusy()) return 'busy'
    if (snapshotTakesNoTurn(session.worker.getSnapshot())) return 'busy'
    // Mirrors `deliverRoutineToSession`: a Stop-suppressed session is not
    // free for a fire either.
    if (this.taskDelivery.isSuppressed(sessionId)) return 'busy'
    return 'ready'
  }

  /** Test/internal accessor for the delivery queue's pending map. */
  get pendingTaskResults(): Map<string, NexusTaskDeliveryResult[]> {
    return this.taskDelivery.getPendingMap()
  }
  // Per-sub-agent abort controllers are owned by the SubAgentCoordinator
  // alongside the spawn/finalize/stop lifecycle.
  // Pending `TaskOutput(block:true)` waiters, keyed by sub-agent sessionId.
  // Each resolver is called with the terminal snapshot when the run finalizes
  // (Background shells + their finished records now live in the unified `tasks` /
  // `finishedTasks` maps above, keyed by shell_id, discriminated `type:'local_bash'`.)
  // (Sub-agent TaskOutput waiters are owned by the SubAgentCoordinator.)

  // ---------- Unified topbar / session-list state ----------
  // The current-session pointer, the prev-snapshot/prev-summary delta
  // caches, and the emit/coalesce logic live on the SessionFeedPublisher
  // (`this.feed`). The public mark*/bind/setModel
  // methods below stay here as the write points; they delegate the
  // fan-out to the feed.

  registerSessionEntry(
    sessionId: string,
    options: {
      worker: AgentRuntimeWorkerHandle
      instanceId: string
      ports?: Set<MessagePort>
      /** Sub-agent / teammate / routine sessions — see `SessionEntry.background`. */
      background?: boolean
      /** Teammate identity, carried from the spawn so the live entry can
       *  answer "is this a child, and whose" from the moment it exists —
       *  see the team `registerSessionEntry` host callback. */
      spawnerSessionId?: string
      teammateName?: string
      templateType?: string
      /** A background run's own bound folder (from its init payload), so it
       *  can answer `getParentSessionBinding` for anything IT spawns. */
      projectRoot?: string
      /** The session whose scratchpad this one uses, when not its own. */
      scratchpadSessionId?: string
    },
  ): SessionEntry {
    // A rename stashed on an entry that is being REPLACED (resume-while-
    // teardown, force-reinit) must ride over to the replacement, or it is
    // applied nowhere.
    const previous = this.sessions.get(sessionId)
    const entry: SessionEntry = {
      worker: options.worker,
      instanceId: options.instanceId,
      ports: options.ports ?? new Set(),
      model: null,
      counters: { ...ZERO_COUNTERS },
      needsAnswer: false,
      ...(options.background ? { background: true } : {}),
      ...(options.spawnerSessionId
        ? { spawnerSessionId: options.spawnerSessionId }
        : {}),
      ...(options.teammateName ? { teammateName: options.teammateName } : {}),
      ...(options.templateType ? { templateType: options.templateType } : {}),
      ...(options.projectRoot ? { projectRoot: options.projectRoot } : {}),
      ...(options.scratchpadSessionId ? { scratchpadSessionId: options.scratchpadSessionId } : {}),
      ...(previous?.pendingRename !== undefined
        ? { pendingRename: previous.pendingRename }
        : {}),
      ...(previous?.pendingPinned !== undefined
        ? { pendingPinned: previous.pendingPinned }
        : {}),
      ...(previous?.pendingChapterMarks !== undefined
        ? { pendingChapterMarks: previous.pendingChapterMarks }
        : {}),
    }
    this.sessions.set(sessionId, entry)
    return entry
  }

  /**
   * `runtime.getRestartReadiness`'s worker-memory sources. Each is read on its
   * own; one that throws (or whose coordinator is not built yet) is `null`,
   * which counts as blocking. Sub-agent and teammate sessions are live
   * `sessions` entries, so their phases are covered here too.
   */
  restartReadinessInputs(): RestartWorkInputs {
    const read = <T>(fn: () => T): T | null => {
      try {
        return fn()
      } catch {
        return null
      }
    }
    return {
      sessions: read(() =>
        [...this.sessions].map(([sessionId, entry]) => ({
          sessionId,
          idle: read(() => entry.worker.getPhase().kind === 'idle'),
          needsAnswer: entry.needsAnswer,
        })),
      ),
      // ANY live task blocks — unlike the sidebar's hasRunningTasksFor, no
      // local_fork / local_fast carve-out: a restart kills them all.
      liveTaskCount: read(() => [...this.taskRegistry.allLive()].length),
      liveTerminalCount: read(() => this.bootServices.terminals.list().terminals
        .filter(row => row.state.kind === 'starting' || row.state.kind === 'running').length),
      teammateStatuses: read(() => this.teams.teammateStatuses()),
      headlessRunCount: read(() => this.routines.size),
    }
  }

  constructor(options: SharedWorkerSessionManagerOptions) {
    this.fsxSearch = createFsxSearch(this)
    wireHostCapabilities(this)
    this.workerFactory = new SessionWorkerFactory(options.createWorker, {
      onEmit: (sessionId, instanceId, message) =>
        this.handleWorkerEmit(sessionId, instanceId, message),
      getWorkerHost: () => this,
    })
    this.initOrchestrator = createInitOrchestrator(this)
    this.bootServices = createBootServices(this)
    this.closeTerminalsForSession =
      options.closeTerminalsForSession ??
      (sessionId => this.bootServices.terminals.closeForSession(sessionId))
    wireTerminals(this)
    setActiveSessionManager(this)
    // The hub owns the source-subscription lifecycle; the
    // Manager only supplies the ring buffers.
    this.diagnostics.attachSources({
      subscribeTrace: handler => this.tracer.subscribe(handler),
      subscribeWorkerLog: handler => this.workerLogBuffer.subscribe(handler),
    })
    this.feed = createFeed(this)
    // Write-through persistence for the Skills-tab invocation event log: the log
    // lives realm-global (its producers run in the runtime), but only the
    // Manager owns storage — so it drives the sidecar write from here. Coalesced
    // per session; the flush recovers the pre-restart log first so it can never
    // clobber the on-disk history with just this lifetime's newer events.
    setSkillEventLogPersister(sessionId =>
      this.toolDetailLoader.scheduleSkillEventsPersist(sessionId),
    )
    this.sideTasks = createSideTasks(this)
    this.shells = createShells(this)
    this.superShells = createSuperShells(this)
    this.pluginTasks = createPluginTasks(this)
    this.routines = createRoutines(this)
    this.subAgents = createSubAgents(this)
    this.taskControl = createTaskControl(this)
    this.teams = createTeams(this)
    // Register the teammate spawner so the Agent
    // tool can spawn teammates without importing this manager (cycle
    // avoidance — see team/teammateSpawner.ts).
    setTeammateSpawner((params: SpawnTeammateParams) =>
      this.spawnTeammateSession(params),
    )
    this.childSessions = createChildSessions(this)
    setChildSessionSpawner((params: ChildSessionSpawnParams) =>
      this.childSessions.spawn(params),
    )
    this.childReports = new ChildReportCoordinator(this.metaRecords.childReportHost())
    this.proposals = createProposals(this)
    setProposalBoard(this.proposals)
    this.chapters = createChapters(this)
    setChapterBook(this.chapters)
    wireFamilyLeaves(this)
    this.family = createFamily(this)
    setSessionDirectory(this.family)
    wireTaskLeaves(this)
  }

  // ---------- Public registry-style API ----------
  // Called by `BrowserRuntimeWorker` and `browser/worker/sessionActivityHooks.ts`
  // through `getActiveSessionManager()`. All cross-session bookkeeping
  // and emission lives here; workers no longer subscribe themselves.

  /**
   * The runtime's host port and the host's manifest, for the worker MCP client. Null until the host
   * attaches a port.
   */
  mcpHostAccess(): McpHostAccess | null {
    const transport = this.bridgeRouter.getDirectTransport()
    if (!transport) return null
    return {
      transport,
      manifest:
        this.hostEnvironment?.hostManifest ?? this.lastInitTemplate?.hostManifest,
    }
  }

  getSessionProjectRoot(sessionId: string): string | undefined {
    const entry = this.sessions.get(sessionId)
    if (!entry) return undefined
    return entry.worker.getSnapshot()?.projectRoot ?? entry.projectRoot
  }

  /** The environment a session runs with (F-9): its own copy, or its owner's for a sub-agent or teammate. */
  async readSessionEnvironment(sessionId: string): Promise<SessionEnvironment | undefined> {
    const owner = this.permissionRelay.outermost(sessionId)
    if (!owner) return undefined
    await this.environmentAtOpen.settled(owner)
    return this.metaRecords.readEnvironment(owner, this.getSessionProjectRoot(owner))
  }

  /** `readSessionEnvironment` without waiting for a session still starting: the copy it is about to take, else the one it holds now.
   *  While a copy is being made its record is never read, so the read cannot hold the file the copy replaces. */
  async previewSessionEnvironment(sessionId: string): Promise<SessionEnvironment | undefined> {
    const owner = this.permissionRelay.outermost(sessionId)
    if (!owner) return undefined
    if (this.environmentAtOpen.isPending(owner)) return this.environmentAtOpen.preview(owner)
    return this.metaRecords.readEnvironment(owner, this.getSessionProjectRoot(owner))
  }

  /** Replaces the environment copy `readSessionEnvironment` reads, once a session still starting has its
   *  store; null leaves the session with its project folder alone (F-9). */
  async writeSessionEnvironment(sessionId: string, next: SessionEnvironment | null): Promise<void> {
    const owner = this.permissionRelay.outermost(sessionId)
    if (owner) await this.environmentAtOpen.settled(owner)
    await this.writeEnvironmentNow(owner, next)
  }

  /** The type a live session was built as (one opened with none is built as the default); undefined for one that is not open. */
  sessionTemplateType(sessionId: string): string | undefined {
    const entry = this.sessions.get(sessionId)
    return entry ? (entry.templateType ?? DEFAULT_TEMPLATE_TYPE) : undefined
  }

  async writeEnvironmentNow(owner: string | undefined, next: SessionEnvironment | null): Promise<void> {
    if (owner) await this.sessions.get(owner)?.worker.waitForInit?.()
    const projectRoot = owner && this.getSessionProjectRoot(owner)
    if (!projectRoot) throw new Error(`session ${owner} has no project folder`)
    const started = this.sessionHasMessages(owner) === true
    await this.metaRecords.writeEnvironment(owner, projectRoot, next && { ...next, cwd: projectRoot }, started)
  }

  noteReopen(sessionId: string, stage: 'building' | 'ready' | 'failed'): void {
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    // A rename or a pin meanwhile waits for the next store; the old one can write nothing more.
    entry.isReopening = stage === 'building'
    if (stage === 'building') entry.conversationStore = undefined
    if (stage !== 'building') entry.initFailed = stage === 'failed'
    if (stage === 'failed') this.listMutations.flushPendingRename(sessionId, entry)
    // An archived session starts nothing by itself; what is kept on its record stays there.
    if (stage !== 'ready' || this.fsSummaries.peek(sessionId)?.archived) return
    this.maybeFlushTaskResults(sessionId)
    this.teams.maybeDrainLeadInbox(sessionId)
    void this.family.onSessionBound(sessionId).catch(() => {}).then(() => this.family.maybeDrain(sessionId))
    this.childReports.streamEnded(sessionId)
  }

  /** Whether an open session holds messages; undefined for a session that is not open. */
  sessionHasMessages(sessionId: string): boolean | undefined {
    const worker = this.sessions.get(sessionId)?.worker
    if (!worker) return undefined
    const { messageCount, recordUnreadable } = worker.getSnapshot()
    return worker.isBusy() || messageCount > 0 || recordUnreadable === true
  }

  /** The environment the engine sessions were started with; the host publishes one for all of them. */
  getHostEnvironmentEnv(): Record<string, string> | undefined {
    return this.hostEnvironment?.env ?? this.lastInitTemplate?.env
  }

  /** The working directory a live session's engine runs in, or undefined when it holds none. */
  getSessionCwd(sessionId: string): string | undefined {
    const entry = this.sessions.get(sessionId)
    return entry ? entry.worker.getSnapshot()?.cwd : undefined
  }

  /** Every session's bound project root this runtime holds, live and persisted. */
  getKnownSessionProjectRoots(): string[] {
    return [...new Set(this.sessionProjectRoots().map(entry => entry.projectRoot))]
  }

  /**
   * A live session's own project binding, the seed for what it spawns. `cwd` only when the session is
   * itself worktree-isolated (else it would flip isolation on for its child). Null when unknown.
   */
  getSessionBinding(
    sessionId: string,
  ): { projectRoot?: string; templateType?: string; cwd?: string; scratchpadSessionId: string } | null {
    const entry = this.sessions.get(sessionId)
    if (!entry) return null
    let snapshot: AgentRuntimeWorkerSnapshot | undefined
    try {
      snapshot = entry.worker.getSnapshot()
    } catch {
      snapshot = undefined
    }
    const cwd =
      snapshot?.cwd &&
      snapshot.projectRoot &&
      snapshot.cwd !== snapshot.projectRoot
        ? snapshot.cwd
        : undefined
    return {
      ...(entry.projectRoot ? { projectRoot: entry.projectRoot } : {}),
      ...(entry.templateType ? { templateType: entry.templateType } : {}),
      ...(cwd ? { cwd } : {}),
      scratchpadSessionId: entry.scratchpadSessionId ?? sessionId,
    }
  }

  /**
   * Every session's bound folder this runtime holds — each live session's
   * current one, then each persisted summary's — for the known-project rule
   * (`runtimeHub/knownProjects.ts`). Background sub-agents are left out, as
   * they are from the session list: a scoped client never saw them.
   */
  sessionProjectRoots(): SessionProjectRoot[] {
    const out: SessionProjectRoot[] = []
    for (const sessionId of this.sessions.keys()) {
      const projectRoot = this.getSessionProjectRoot(sessionId)
      if (projectRoot && !isSubAgentSessionId(sessionId)) out.push({ sessionId, projectRoot })
    }
    for (const sessionId of this.fsSummaries.keys()) {
      const projectRoot = this.fsSummaries.peek(sessionId)?.projectRoot
      if (projectRoot && !isSubAgentSessionId(sessionId)) out.push({ sessionId, projectRoot })
    }
    return out
  }

  /**
   * Hydrate the runtime overlay from the conversation store's current
   * metadata (model + counters) and emit the first snapshot. Called by
   * the worker right after `applyImmediateModelSelection` so
   * `currentMetadata` is populated.
   */
  async bindSessionRuntime(
    sessionId: string,
    store: BrowserConversationStore,
    initMeta?: {
      templateType?: string
      projectRoot?: string
      spawnerSessionId?: string
      teammateName?: string
    },
  ): Promise<boolean> {
    const entry = this.sessions.get(sessionId)
    if (!entry) return false
    entry.conversationStore = store
    // Invariant: with initMeta present, its values are the BUILD's truth —
    // projectRoot including `undefined` (an unbound build); templateType has
    // no unbind concept so it keeps the `??` fallback. Entry values only
    // back-fill meta-less callers. Full rationale: P-1
    // Rules.
    const templateType = initMeta?.templateType ?? entry.templateType
    const projectRoot = initMeta ? initMeta.projectRoot : entry.projectRoot
    // Staleness fence: `entry.conversationStore` is reassigned synchronously
    // at the start of every bind, so "still our store" must be re-checked
    // after EVERY await (P-1).
    const isCurrentBind = (): boolean =>
      this.sessions.get(sessionId)?.conversationStore === store
    // A rename stashed during the pre-bind window goes through the store
    // FIRST (see `SessionEntry.pendingRename`), so the identity write below
    // and every later persist carry it.
    const pendingRename = entry.pendingRename
    if (pendingRename !== undefined) {
      try {
        await store.storeUserTitle(pendingRename, 'user')
        // Cleared only once the store has it — a failed save leaves it on
        // the entry for the next bind, or for the dispose-time flush.
        if (entry.pendingRename === pendingRename) {
          entry.pendingRename = undefined
        }
      } catch {
        // best-effort; the live overlay already reflects it, and the stash
        // stays armed
      }
      if (!isCurrentBind()) return false
    }
    let metadata: BrowserSessionMetadata | undefined
    try {
      metadata = await store.getSessionMetadata()
    } catch {
      metadata = undefined
    }
    if (!isCurrentBind()) return false
    // A CLI session's conversation id may have been recorded after this
    // store loaded; the identity write below must not drop it (F-34).
    let knownCliConversation: unknown
    if (cliOfTypeInAnyChannel(templateType) !== undefined && metadata?.cliConversation === undefined) {
      knownCliConversation = this.recordedCliConversations.get(sessionId)
      if (knownCliConversation === undefined) {
        try {
          knownCliConversation = (await this.storage?.readSessionMeta(sessionId))?.metadata?.cliConversation
        } catch {
          knownCliConversation = undefined
        }
        if (!isCurrentBind()) return false
      }
    }
    const pendingPinned = entry.pendingPinned
    const pendingChapterMarks = entry.pendingChapterMarks
    // CRITICAL merged identity write FIRST — the worker awaits this bind
    // before worker.ready and the force-reinit stub deletion rides the
    // returned persist outcome (P-1). projectRoot writes
    // whenever the store disagrees but never clears on an unbound build;
    // templateType corrects a stale stored value only when initMeta carries
    // one.
    const patch: Partial<BrowserSessionMetadata> = {
      ...(templateType &&
      (initMeta?.templateType !== undefined
        ? metadata?.templateType !== templateType
        : !metadata?.templateType)
        ? { templateType }
        : {}),
      ...(initMeta
        ? projectRoot && metadata?.projectRoot !== projectRoot
          ? { projectRoot }
          : {}
        : projectRoot && !metadata?.projectRoot
          ? { projectRoot }
          : {}),
      // Teammate identity: written on the first bind that carries it and
      // never cleared or corrected afterwards — a child cannot change lead.
      ...(initMeta?.spawnerSessionId && !metadata?.spawnerSessionId
        ? { spawnerSessionId: initMeta.spawnerSessionId }
        : {}),
      ...(initMeta?.teammateName && !metadata?.teammateName
        ? { teammateName: initMeta.teammateName }
        : {}),
      ...(pendingPinned !== undefined ? { pinned: pendingPinned } : {}),
      ...(pendingChapterMarks !== undefined ? { chapterMarks: pendingChapterMarks } : {}),
      ...(knownCliConversation !== undefined ? { cliConversation: knownCliConversation } : {}),
    }
    let persisted = true
    if (!metadata || Object.keys(patch).length > 0) {
      try {
        await store.updateSessionMetadata(patch)
        if (entry.pendingPinned === pendingPinned) {
          entry.pendingPinned = undefined
        }
        if (entry.pendingChapterMarks === pendingChapterMarks) {
          entry.pendingChapterMarks = undefined
        }
      } catch {
        // The in-memory entry still drives the UI, but the caller must
        // know the durable record is incomplete.
        persisted = false
      }
    }
    if (!isCurrentBind()) return persisted
    // Best-effort hydration AFTER the critical write — the status feed is
    // display state, not part of the barrier.
    this.feed.refreshSessionFromMetadata(entry, metadata)
    // A UI session that just bound publishes a fresh status baseline for
    // whoever shows it. Every worker kind binds through here — sub-agents,
    // teammates and routine runs included; they publish their own status on
    // ordinary emits and never needed the baseline (when the feed still had ONE
    // current session, a sub-agent bind stole it and silenced the foreground
    // session's turn-end idle — each session has its own stream now).
    if (!entry.background) {
      this.feed.announceStatus(sessionId)
      // Restart survival for the Skills tab: reseed this session's persisted
      // invocation event log so its loaded/failed rows reappear in
      // the summary feed. Best-effort + once per lifetime; sub-agents/routines
      // (background) have no Skills tab, so they never pay the sidecar read.
      void this.toolDetailLoader.ensureSkillEventsRecovered(sessionId)
      // A team lead coming back: any teammate it has on record but no
      // runtime for was lost to a browser restart. Settle them now, not when
      // someone happens to open their tab.
      if (!isTeammateSessionId(sessionId)) {
        void this.reconcileLostTeammates(sessionId)
      }
    }
    // Messages kept on the record while the session had no runtime (F-36).
    void this.family.onSessionBound(sessionId).catch(() => {})
    this.feed.scheduleSummary()
    return persisted
  }

  /** See `TeamCoordinator.reconcileLost`. Best-effort: a failed read leaves
   *  the lazy per-tab gate (SessionInitOrchestrator) as the fallback. */
  private async reconcileLostTeammates(headSessionId: string): Promise<void> {
    const grouped = this.groupedStorage
    if (!grouped) return
    try {
      const children = await grouped.listTeammateChildren(headSessionId)
      if (children.length === 0) return
      await this.teams.reconcileLost(headSessionId, children)
    } catch {
      // best-effort (see above)
    }
  }

  /** Reload the cached provider-trust lookup from settings.json. */
  async refreshProviderTrust(): Promise<void> {
    const homeDir = this.homeDir
    if (!homeDir) return
    try {
      // The manager's own fs, not the realm-global slot a session wrote last.
      this.providerTrust = await loadSessionTrustResolver(
        homeDir,
        this.bootServices.getManagerFs(),
      )
    } catch {
      // Leave the previous answer in place; a spawn does its own read.
    }
  }

  /**
   * Security: trust class of a session's provider, used to LABEL inter-agent messages (isolation is
   * decided at spawn). Fails CLOSED: unknown or unreadable → untrusted.
   */
  getSessionTrust(sessionId: string): ProviderTrust {
    if (!this.providerTrust) return 'untrusted'
    return this.providerTrust(this.sessions.get(sessionId)?.model?.providerId)
  }

  setModel(sessionId: string, selection: BrowserLlmSelection | null): void {
    // A sub-agent worker reports its APPLIED selection through here
    // (BrowserRuntimeWorker.applyModelSelection → manager.setModel). Refresh
    // the live run's display-only `effectiveModel` so the Tasks-drawer detail
    // shows the model the worker ACTUALLY booted on — which can differ from
    // the spawn-time guess when catalog resolution fell back (e.g. a tier
    // pair disabled in the live catalog → the parent's model). The finalize
    // path copies `run.effectiveModel` onto the finished record, so the
    // corrected value survives reaping too.
    const run = this.agentTask(sessionId)
    if (run && selection) run.effectiveModel = selection.modelId
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    entry.model = selection
    this.feed.emitStatus(sessionId)
  }

  markStreamStart(sessionId: string): void {
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    this.legacyStreamEndedSessions.delete(sessionId)
    entry.worker.markStreamStart()
    this.childReports.turnStarted(sessionId)
    this.feed.emitStatus(sessionId)
    this.feed.scheduleSummary()
  }

  markStreamEnd(sessionId: string): void {
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    let reachedTurnBoundary: boolean
    if (entry.worker.markStreamEndWithBoundary) {
      reachedTurnBoundary = entry.worker.markStreamEndWithBoundary()
    } else {
      const phaseBefore = entry.worker.getPhase()
      entry.worker.markStreamEnd()
      const waitingForTools =
        phaseBefore.kind === 'running' &&
        phaseBefore.sub.type === 'tools'
      reachedTurnBoundary =
        phaseBefore.kind === 'running' && !waitingForTools
      if (waitingForTools) {
        this.legacyStreamEndedSessions.add(sessionId)
      }
    }
    if (reachedTurnBoundary) {
      this.legacyStreamEndedSessions.delete(sessionId)
      this.persistCountersAtTurnBoundary(sessionId, entry)
    }
    this.feed.emitStatus(sessionId)
    this.feed.scheduleSummary()
    // Cross-session: deliver deferred background-task results.
    this.maybeFlushTaskResults(sessionId)
    // …and a team lead's queued mailbox frames. Here, not only in the
    // viewed-session turn-end hook: a lead the user is not looking at still
    // reaches its boundaries, and its reports must not wait for a click.
    this.teams.maybeDrainLeadInbox(sessionId)
    this.family.maybeDrain(sessionId)
    this.childReports.streamEnded(sessionId)
  }

  markToolStart(
    sessionId: string,
    name: string,
    kind: AgentToolKind,
    actionType?: string,
  ): void {
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    entry.worker.markToolStart(name, kind, actionType)
    this.teams.noteToolStart(sessionId)
    this.feed.emitStatus(sessionId)
    this.feed.scheduleSummary()
  }

  /**
   * Pop one in-flight tool and increment the appropriate counter. Counter
   * persistence is best-effort and deliberately off the critical tool loop:
   * a stalled fs bridge write must not keep the session busy or block the
   * submit queue from dispatching the follow-up turn.
   */
  async markToolEnd(sessionId: string, success: boolean): Promise<void> {
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    let transition
    if (entry.worker.markToolEndWithBoundary) {
      transition = entry.worker.markToolEndWithBoundary()
    } else {
      const phaseBefore = entry.worker.getPhase()
      const ended = entry.worker.markToolEnd()
      transition = {
        ended,
        reachedTurnBoundary:
          this.legacyStreamEndedSessions.has(sessionId) &&
          phaseBefore.kind === 'running' &&
          phaseBefore.sub.type === 'tools' &&
          phaseBefore.sub.tools.length <= 1,
      }
    }
    const ended = transition.ended

    if (ended) {
      const next: BrowserSessionCounters = { ...entry.counters }
      if (ended.kind === 'mcp') {
        next.mcp += 1
        if (!success) next.mcpFail += 1
      } else {
        next.tool += 1
        if (!success) next.toolFail += 1
      }
      entry.counters = next
      this.dirtySessionCounters.add(sessionId)
    }
    if (transition.reachedTurnBoundary) {
      this.legacyStreamEndedSessions.delete(sessionId)
      this.persistCountersAtTurnBoundary(sessionId, entry)
    }

    this.feed.emitStatus(sessionId)
    this.feed.scheduleSummary()
    // Cross-session: deliver deferred background-task results on idle.
    this.maybeFlushTaskResults(sessionId)
    this.teams.maybeDrainLeadInbox(sessionId)
    this.family.maybeDrain(sessionId)
    this.childReports.noteSession(sessionId)
  }

  /**
   * Coalesce per-tool counter writes into one metadata append at the turn
   * boundary. The live entry remains the immediate UI source of truth.
   */
  private persistCountersAtTurnBoundary(
    sessionId: string,
    entry: SessionEntry,
  ): void {
    if (!this.dirtySessionCounters.delete(sessionId)) {
      return
    }
    const store = entry.conversationStore
    if (!store) {
      return
    }
    const counters = { ...entry.counters }
    void store.updateSessionMetadata({ counters }).catch(() => {
      /* swallow — UI state already reflects via cache */
    })
  }

  /**
   * A sub-agent's projected transcript for the drawer's read-only view: from the live stream while
   * running, from the retained terminal record when finished, else from disk. Null when unavailable.
   */
  async loadSubAgentTranscript(
    sessionId: string,
  ): Promise<NexusTaskTranscriptEntry[] | null> {
    return this.taskControl.loadTranscript(sessionId)
  }

  /**
   * Header info for the drawer's detail view: the
   * directive (`task`), the result (`summary` — partial while running, final
   * once terminal), and the effective model. Read from the live run, else the
   * retained finished record; null for an unknown id. Kept off the per-flush
   * summary broadcast (task/result can be large) — loaded once on detail open.
   */
  loadSubAgentInfo(sessionId: string): NexusTaskInfo | null {
    return this.taskControl.loadInfo(sessionId)
  }

  /**
   * Detail-view info with the task's output file read best-effort (for `local_bash`, the fuller
   * record); falls back to the summary-only info.
   */
  async loadTaskInfoWithOutput(sessionId: string): Promise<NexusTaskInfo | null> {
    return this.taskControl.loadInfoWithOutput(sessionId)
  }

  // `forwardUiBroadcast` + `uiBroadcastDisabled` were the legacy
  // C++-pass-through path for `nexusCurrentSessionState` /
  // `nexusSessionsSummary`. Deleted: `broadcastWebUiBridgeEvent`
  // fan-out is direct (worker port → panel) and has no rejection
  // round-trip — the "disabled after first failure" flag served no
  // purpose in the new model.

  // ── Turn-end notifications ──────────────────────────────────────────────
  // Nudge the user when a turn fully completes. The
  // phase only reaches `idle` once QueryEngine clears its per-turn streaming
  // flag in the outer `finally` (tool steps keep `streaming` true), so a
  // non-idle → idle transition on the current session is a reliable
  // end-of-turn signal — no idle timer / debounce needed. The host
  // suppresses the notification while the Nexus window is focused, so it is
  // safe to fire unconditionally from here.

  /**
   * The runtime asks for attention; it does not pop a toast. The runtime used
   * to call the host's `ui.showNotification` itself, so the only person it
   * could ever reach was whoever sat at this machine. It publishes on the
   * `notifications` topic instead and each client renders it (R5: no reverse
   * call) — the desktop shell asks the host for its OS toast, which still
   * suppresses it while the window is focused.
   */
  private readonly notificationSink = (
    opts: DesktopAlert & { sessionId?: string },
  ): Promise<{ ok: true }> => {
    this.runtimeHub.notify(opts)
    return Promise.resolve({ ok: true } as const)
  }

  maybeNotifyTurnEnd(
    sessionId: string,
    prevPhase: NexusCurrentSessionPhase | null,
    nextPhase: NexusCurrentSessionPhase,
  ): void {
    // Only on a genuine active → idle transition. `prevPhase === null` means
    // we just opened/switched to this session (no transition to report), so
    // skip — we don't notify merely for selecting an already-idle session.
    if (nextPhase !== 'idle' || prevPhase === null || prevPhase === 'idle') {
      return
    }
    // The turn may have added or removed files: file search lists its folders again.
    this.fsxSearch.invalidate()
    // Lead-side mailbox drain: if this session is a
    // team lead with a queued teammate message, deliver it as the lead's
    // next turn at this idle boundary. Teammates drain via their own idle
    // loop; only the lead needs this hook (it has no TeammateRunner).
    this.teams.maybeDrainLeadInbox(sessionId)
    this.family.maybeDrain(sessionId)
    // NOTE: background sub-agent result delivery is NOT hooked here —
    // maybeNotifyTurnEnd only fires for a session some client is VIEWING
    // (`SessionFeedHost.isViewed`), which would strand results for a parent
    // nobody is looking at.
    // The flush runs from markStreamEnd / markToolEnd instead (focus-independent).
    // The toast's bold line is the session title and the body is
    // "{product} is waiting for your input".
    const notification = buildTurnEndNotification(
      getProductName(),
      this.buildSessionInfo(sessionId)?.title,
    )
    // The `Notification` hooks run first (F-7);
    // they run in the session's own runtime, which has the hooks and the
    // shell. Not awaited: the outcome is informational, and the person's
    // notice does not wait on a hook command.
    void this.sessions.get(sessionId)?.worker.fireNotificationHooks?.({
      ...notification,
      notificationType: TURN_END_HOOK_NOTIFICATION_TYPE,
    }).catch(() => {})
    void raiseDesktopAlert(notification, opts => this.notificationSink({ ...opts, sessionId }))
  }

  handleConnect(port: MessagePort): void {
    this.portHub.connect(port)
    port.addEventListener('message', (event: MessageEvent) => {
      this.handlePortMessage(port, event)
    })
    port.start()
  }

  handlePortDisconnect(port: MessagePort): void {
    this.portHub.disconnect(port)
    // The hub tears its source subscriptions down with the
    // last subscriber — BOTH of them (this path used to skip the
    // worker-log unsubscribe, leaking the console-capture listener).
    this.diagnostics.removePort(port)
    for (const session of this.sessions.values()) {
      session.ports.delete(port)
    }
  }

  private handlePortMessage(port: MessagePort, event: MessageEvent): void {
    this.portRouter.handle(port, event)
  }

  handleSessionTranscript(
    port: MessagePort,
    message: Extract<SharedWorkerInboundMessage, { type: 'session.transcript' }>,
  ): void {
    void (async () => {
      const result = await this.loadPersistedTranscript(message.sessionId)
      port.postMessage({
        type: 'session.transcript',
        payload: {
          sessionId: message.sessionId,
          requestId: message.requestId,
          messages: result.messages,
          ...(result.error !== undefined ? { error: result.error } : {}),
        },
      })
    })()
  }

  /**
   * Read a session's PERSISTED transcript without touching or creating a runtime (the read-only tab),
   * for both transports. A failed read is an `error`, never an empty transcript. Title records and
   * legacy `__session_meta` lines are dropped.
   */
  async loadPersistedTranscript(
    sessionId: string,
  ): Promise<{ messages: Message[]; error?: string }> {
    try {
      const entries = await this.readPersistedEntries(sessionId)
      return { messages: readableRows(entries.filter(isMessageLike)) }
    } catch (err) {
      return {
        messages: [],
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  /**
   * Contract: a session's raw persisted entries (title records included), read
   * without creating a runtime. Brings storage up from the published host
   * environment when no `worker.init` has yet, and routes the session to its
   * project dir first. Throws when no storage backend can be reached; an
   * unwritten session reads as [].
   */
  async readPersistedEntries(sessionId: string): Promise<unknown[]> {
    const storage = await this.metaRecords.routedStorageFor(sessionId)
    const payload = await storage.load(sessionId)
    if (Array.isArray(payload)) return payload
    const wrapped = (payload as { messages?: unknown } | null)?.messages
    return Array.isArray(wrapped) ? wrapped : []
  }

  /**
   * True when the session's persisted meta carries the shutdown marker. The
   * worker.init gate reads this BEFORE creating a runtime, so a stale-boot
   * (the boot-active pointer naming a torn-down teammate) can never register
   * one. Reads storage (authoritative); falls back to the fs-summary cache,
   * which may already hold it post-preload.
   */
  async isSessionMarkedShutdown(sessionId: string): Promise<boolean> {
    const cached = this.fsSummaries.get(sessionId)
    if (cached?.shutdown === true) return true
    const storage = this.storage
    if (!storage) return false
    try {
      const meta = await storage.readSessionMeta(sessionId)
      return meta?.metadata.shutdown === true
    } catch {
      return false
    }
  }

  async markSessionShutdown(
    sessionId: string,
    shutdownAt: number,
    opts?: { lost?: boolean },
  ): Promise<boolean> {
    const storage = this.storage
    if (!storage) return false
    const current = await storage.readSessionMeta(sessionId)
    if (!current) return false
    await storage.writeSessionMeta(sessionId, {
      ...current,
      updatedAt: Math.max(current.updatedAt, shutdownAt),
      metadata: {
        ...current.metadata,
        shutdown: true,
        shutdownAt,
        // A teammate LOST to a restart records WHY, durably. `shutdown` alone
        // is also what a lead's own `Shutdown` writes, and `reconcileLost`
        // skips a child that carries it — so without this the explanation
        // survives exactly one restart (see `BrowserSessionMetadata.lostAt`).
        ...(opts?.lost ? { lostAt: shutdownAt } : {}),
      },
    })
    // The marker is on disk: that is what `true` reports. A failed summary
    // refresh only delays the list projection, and must not make the caller
    // treat the teammate as unmarked (which removes its read-only tab).
    try {
      await this.summaryRepo.refreshFsSummary(sessionId)
    } catch {
      /* the next list scan picks the marker up */
    }
    return true
  }

  /** `session.detach`: drop one port's attachment to a session. */
  detachSessionPort(sessionId: string, port: MessagePort): void {
    const session = this.sessions.get(sessionId)
    if (session) {
      session.ports.delete(port)
    }
  }

  /** `task.stop` (Background Tasks drawer): stop ANY kind of task by its
   *  public id and ack with the resulting status. */
  handleTaskStop(
    port: MessagePort,
    message: Extract<SharedWorkerInboundMessage, { type: 'task.stop' }>,
  ): void {
    this.taskControl.handleDrawerStop(port, message)
  }

  /** `task.resume` (Background Tasks drawer): AgentResume by public id + ack. */
  handleTaskResume(
    port: MessagePort,
    message: Extract<SharedWorkerInboundMessage, { type: 'task.resume' }>,
  ): void {
    this.taskControl.handleDrawerResume(port, message)
  }

  /** `task.transcript` (Background Tasks drawer detail view): header info +
   *  transcript projection ride one async reply. */
  /** Sends `ownerSessionId`'s sub-agent change sections to its ports, where the
   *  hub files them on the session's diff topic (F-2). */
  publishAgentChanges(ownerSessionId: string): void {
    const session = this.sessions.get(ownerSessionId)
    if (!session) return
    const message = {
      type: 'worker.agentChanges',
      sessionId: ownerSessionId,
      payload: { agents: this.subAgents.changeSections(ownerSessionId) },
    }
    for (const port of session.ports) port.postMessage(message)
  }

  handleTaskTranscript(
    port: MessagePort,
    message: Extract<SharedWorkerInboundMessage, { type: 'task.transcript' }>,
  ): void {
    this.taskControl.handleDrawerTranscript(port, message)
  }

  /** `trace.flush`: one-shot drain of the trace ring + console capture. */
  handleTraceFlush(
    port: MessagePort,
    requestId: string | undefined,
  ): void {
    port.postMessage({
      type: 'trace.snapshot',
      ...(requestId ? { requestId } : {}),
      payload: { records: this.tracer.drain() },
    })
    // Seed the overlay's SharedWorker tab with the captured console
    // history in the same round-trip (no separate flush message).
    port.postMessage({
      type: 'worker.log.snapshot',
      payload: { entries: this.workerLogBuffer.drain() },
    })
  }

  /** `trace.subscribe`: register a live trace subscriber. The hub installs
   *  its tracer + console-capture source subscriptions with the first one
   *  (lifecycle owned by the hub, not duplicated here). */
  handleTraceSubscribe(
    port: MessagePort,
    traceId: string | undefined,
  ): void {
    this.diagnostics.subscribeTrace(port, traceId)
  }

  /** `trace.unsubscribe`: drop a subscriber; the hub tears both source
   *  subscriptions down with the last one. */
  handleTraceUnsubscribe(port: MessagePort): void {
    this.diagnostics.unsubscribeTrace(port)
  }

  handleSubscribe(
    port: MessagePort,
    all: boolean,
    sessionIds: string[] | undefined,
  ): void {
    this.portHub.subscribe(port, all, sessionIds ?? [])

    // Flush the relevant current state to the subscriber so it does not
    // need a separate one-shot session.list request to prime its view.
    if (all) {
      port.postMessage({
        type: 'session.list',
        payload: this.buildSessionListPayload(),
      })
      return
    }

    if (sessionIds) {
      for (const id of sessionIds) {
        const info = this.buildSessionInfo(id)
        if (info) {
          port.postMessage({
            type: 'session.updated',
            payload: { session: info },
          })
        }
      }
    }
  }

  handleUnsubscribe(
    port: MessagePort,
    all: boolean,
    sessionIds: string[] | undefined,
  ): void {
    this.portHub.unsubscribe(port, all, sessionIds ?? [])
  }

  notifyToolDetailReady(
    toolCallId: string,
    detail: BrowserToolCallDetailRecord | null,
  ): void {
    this.portHub.broadcastToToolDetailSubscribers(toolCallId, {
      type: 'toolDetail.ready' as const,
      payload: { toolCallId, detail },
    })
  }

  getSubscribersFor(sessionId: string): MessagePort[] {
    return this.portHub.getSubscribersFor(sessionId)
  }

  getListSubscribers(): MessagePort[] {
    return this.portHub.getListSubscribers()
  }

  /**
   * Whether a live entry without a bound store will get one. A CLI session
   * (F-34) never builds an engine, so its store never binds and its writes
   * go to disk.
   */
  awaitsStoreBind(entry: SessionEntry): boolean {
    // After a rebuild that failed no store is on its way: disk takes the write.
    return cliOfTypeInAnyChannel(entry.templateType) === undefined && entry.isReopening !== false
  }

  /** A CLI session's conversation id (F-34), in its session metadata. */
  cliConversationStore(): CliConversationStore {
    return createCliConversationStore({
      storage: () => this.storage ?? null,
      entry: sessionId => this.sessions.get(sessionId),
      ensureRouting: async () => {
        await this.summaryRepo.ensureSessionRouting()
      },
      refreshSummary: sessionId => this.summaryRepo.refreshFsSummary(sessionId),
      writeNewSession: args => this.writeSessionBundle({ ...args, entries: [], toolDetails: [] }),
      remember: (sessionId, record) => {
        this.recordedCliConversations.set(sessionId, record)
      },
      remembered: () => this.recordedCliConversations.values(),
      mayBeCliSession: sessionId => {
        const summary = this.fsSummaries.peek(sessionId)
        return summary === undefined || cliOfTypeInAnyChannel(summary.templateType) !== undefined
      },
    })
  }

  /** Where a session's terminal starts: its worker's cwd (the worktree when it runs in one), else its project root. */
  sessionTerminalCwd(sessionId: string): string | undefined {
    const entry = this.sessions.get(sessionId)
    if (!entry) return undefined
    let snapshot: AgentRuntimeWorkerSnapshot | undefined
    try {
      snapshot = entry.worker.getSnapshot()
    } catch {
      snapshot = undefined
    }
    return snapshot?.cwd || snapshot?.projectRoot || entry.projectRoot || undefined
  }

  /**
   * Spawn a BACKGROUND, worker-hosted sub-agent (the `Agent` tool's execution
   * path). Delegates to the SubAgentCoordinator, which owns the
   * whole spawn/launch/finalize/stop lifecycle; registered with the
   * subAgentSpawner leaf in the constructor. Returns the public `a…` taskId,
   * or null (no init template yet / nesting depth cap).
   */
  spawnSubAgentSession(params: SubAgentSpawnParams): string | null {
    return this.subAgents.spawn(params)
  }

  /**
   * Per-kind FIFO cap on the unified `finishedTasks` map: evict the OLDEST
   * record(s) of `kind` (Map preserves insertion order, so the first matching
   * entry is the oldest of that kind) once its count exceeds `cap`. `onEvict`
   * runs per evicted id (e.g. purge the shell acknowledged set).
   */
  evictFinishedOverCap(
    kind: NexusTaskKind,
    cap: number,
    onEvict?: (id: string) => void,
    filter?: (record: NexusFinishedTaskRecord) => boolean,
  ): void {
    this.taskRegistry.evictFinishedOverCap(kind, cap, onEvict, filter)
  }

  /** Live sub-agent task by native id, or undefined (not an agent / unknown). */
  private agentTask(id: string): SubAgentRunState | undefined {
    return this.taskRegistry.getLiveByType(id, 'local_agent')
  }

  // ---------- In-process fork + fast-call task lifecycle (`sideTaskSink`) ----------
  // Mirrors registerBackgroundShell: the choke points (launchFork /
  // queryFastModel) notify the sink leaf; the manager mirrors the run as a
  // drawer task. Purely informational — NOTHING here may enqueue
  // `pendingTaskResults` (forks deliver to their caller in-process; fast calls
  // are fire-and-forget), so no `<task-notification>` turn ever fires.

  /** Register a fork the query loop just started. */
  registerForkTask(start: ForkTaskStart): void {
    this.sideTasks.registerFork(start)
  }

  /** Per persisted fork message: liveness + the live detail transcript. */
  progressForkTask(agentId: string, message: unknown): void {
    this.sideTasks.progressFork(agentId, message)
  }

  /** Terminal transition for a fork: reap the live state, retain a record. */
  finishForkTask(finish: ForkTaskFinish): void {
    this.sideTasks.finishFork(finish)
  }

  /** Register a fast-model one-shot the query loop just issued. */
  registerFastCall(start: FastCallStart): void {
    this.sideTasks.registerFastCall(start)
  }

  /** Terminal transition for a fast call: reap + retain the record. */
  finishFastCall(finish: FastCallFinish): void {
    this.sideTasks.finishFastCall(finish)
  }

  /** Register a `run_js` execution the tool just dispatched. */
  registerRunJsTask(start: RunJsTaskStart): void {
    this.sideTasks.registerRunJs(start)
  }

  /** Terminal transition for a `run_js` execution: reap + retain the record. */
  finishRunJsTask(finish: RunJsTaskFinish): void {
    this.sideTasks.finishRunJs(finish)
  }

  // ---------- Background sub-agent control surface (G1/G3/G4) ----------
  // Registered with the `subAgentController` leaf so the TaskStop / TaskOutput
  // / AgentResume tools reach this state without importing the manager.

  /** Non-blocking snapshot of a running or finished sub-agent; null if unknown. */
  getSubAgentSnapshot(sessionId: string): SubAgentSnapshot | null {
    return this.taskControl.getSnapshot(sessionId)
  }

  /**
   * Enumerate the background sub-agents launched from `spawnerSessionId`
   * (`AgentList`, G2): in-flight runs from `subAgentRuns` plus retained terminal
   * records from `finishedSubAgents`, filtered to this parent. Running entries
   * sort first (oldest-running first — likely the most interesting), then
   * terminal entries most-recently-finished first.
   */
  listSubAgents(spawnerSessionId: string): SubAgentListEntry[] {
    return this.taskControl.list(spawnerSessionId)
  }

  /**
   * Resolve when the sub-agent reaches a terminal state, or with its current
   * (still-`running`) snapshot after `timeoutMs`. Resolves null for an unknown
   * id. A resolver registry holds the waiters; finalize resolves them
   * directly, with no poll loop.
   */
  waitForSubAgentCompletion(
    sessionId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<SubAgentSnapshot | null> {
    return this.taskControl.waitForCompletion(sessionId, timeoutMs, signal)
  }

  /**
   * Abort + reap a running background sub-agent (`TaskStop`, G1). Records a
   * `stopped` terminal state (readable via `TaskOutput`) and does NOT deliver a
   * result to the parent. No-op-safe on an already-finished / unknown id.
   */
  stopSubAgent(sessionId: string): SubAgentStopResult {
    return this.taskControl.stop(sessionId)
  }

  /**
   * Re-launch a FINISHED background sub-agent into its persisted transcript
   * with a follow-up `prompt` (`AgentResume`, G4). The resumed run keeps the
   * original agent identity
   * (system prompt / model / tool scope / worktree) and depth, and delivers its
   * new result back to the original parent like any background sub-agent.
   */
  resumeSubAgent(publicId: string, prompt: string): SubAgentResumeResult {
    return this.taskControl.resume(publicId, prompt)
  }

  /**
   * The model read a finished sub-agent's TERMINAL result via `TaskOutput`, so
   * drop that result from the parent's pending-delivery queue — it would
   * otherwise be re-injected as a duplicate `[Background sub-agent results]`
   * turn. No-op if the id is
   * unknown or nothing is queued (e.g. it was already delivered).
   */
  acknowledgeSubAgentResult(publicId: string): void {
    this.taskControl.acknowledgeResult(publicId)
  }

  /** Remove every queued task result matching `pred` from all parents' queues. */
  dropPendingTaskResult(
    pred: (r: NexusTaskDeliveryResult) => boolean,
  ): boolean {
    return this.taskDelivery.acknowledge(pred)
  }

  /** Queue a finished background-task result (agent or shell) and try to flush
   *  it to the parent as one task-notification turn. */
  deliverTaskResult(
    spawnerSessionId: string,
    result: NexusTaskDeliveryResult,
  ): void {
    this.taskDelivery.enqueue(spawnerSessionId, result)
    this.subAgents?.taskResultQueued(spawnerSessionId)
  }

  private maybeFlushTaskResults(spawnerSessionId: string): void {
    this.taskDelivery.flushIfReady(spawnerSessionId)
  }

  /**
   * Worker host: the running turn takes the team frames queued for this
   * session (teammate or lead) between two tool rounds — see
   * `TeamCoordinator.takeMidTurnMessages`. Each is marked read as it is taken.
   */
  drainMidTurnTeamMessages(
    sessionId: string,
  ): Array<{ prompt: string; enqueuedAt: number }> {
    return [...this.teams.takeMidTurnMessages(sessionId), ...this.family.takeMidTurn(sessionId)]
      .map(entry => ({ prompt: entry.prompt, enqueuedAt: entry.enqueuedAt }))
  }

  drainMidTurnTaskNotifications(
    sessionId: string,
    opts: { includeLater: boolean },
  ): { prompt: string; enqueuedAt: number } | null {
    const drained = this.taskDelivery.drain(
      sessionId,
      result => isNextPriorityTaskResult(result) || opts.includeLater,
    )
    if (drained.length === 0) return null
    const times = drained
      .map(result => this.taskDelivery.enqueuedAtOf(result))
      .filter((t): t is number => typeof t === 'number')
    return {
      prompt: formatTaskNotifications(drained),
      enqueuedAt: times.length > 0 ? Math.min(...times) : Date.now(),
    }
  }

  /**
   * Cascade a parent's Stop to its in-flight background sub-agents: each is STOPPED (a readable
   * `stopped` record + worker abort). Idempotent.
   */
  stopRunningSubAgentsForParent(spawnerSessionId: string): void {
    this.taskControl.stopRunningForParent(spawnerSessionId)
  }

  /** What a Stop on a session halts besides its own turn. */
  interruptCascade(sessionId: string, by?: string): void {
    this.taskDelivery.suppressParent(sessionId)
    this.stopRunningSubAgentsForParent(sessionId)
    // Teammates too (team feature): Stop on a lead interrupts every
    // teammate turn in flight. They are NOT shut down — a teammate
    // outlives a turn and parks on its mailbox for the next brief; only
    // Shutdown / deleting the lead removes one (`abortTeammatesOf`).
    this.teams.interruptTeammatesOf(sessionId)
    this.childReports.interruptRequested(sessionId, by)
  }

  /** Stop a session's turn the way the user's Stop does: the worker interrupt
   *  and its cascade. `by`: the session whose model asked. Nothing without a
   *  live worker. */
  interruptSessionTurn(sessionId: string, by?: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    void session.worker
      .receiveFrame({ type: 'worker.interrupt', sessionId } as SessionWorkerInboundMessage)
      .catch(() => {})
    this.interruptCascade(sessionId, by)
  }

  /**
   * Merge `patch` into a session's record: through its live store when one
   * is bound (that store owns the record), else on disk; then republish its
   * summary. `touch` moves a disk record's `updatedAt` to now.
   */
  async patchSessionRecord(
    sessionId: string,
    patch: Partial<BrowserSessionMetadata>,
    opts: { touch?: boolean } = {},
  ): Promise<void> {
    await reopening(this.sessions.get(sessionId))
    const live = this.sessions.get(sessionId)
    if (live?.conversationStore) {
      await live.worker.receiveFrame({
        type: 'worker.updateSessionMetadata',
        sessionId,
        payload: { metadata: patch },
      } as SessionWorkerInboundMessage)
    } else {
      const storage = this.storage
      if (!storage) return
      const current = await storage.readSessionMeta(sessionId)
      if (!current) return
      await storage.writeSessionMeta(sessionId, {
        ...current,
        ...(opts.touch ? { updatedAt: Math.max(current.updatedAt, Date.now()) } : {}),
        metadata: { ...current.metadata, ...patch },
      })
    }
    try {
      await this.summaryRepo.refreshFsSummary(sessionId)
    } catch {
      // the next list scan picks it up
    }
  }

  // ===========================================================================
  // Background shells (`local_bash` tasks): persistent host children started and polled by
  // BackgroundShellCoordinator; Stop → `shell.persistentKill`; re-adopted after a worker restart.
  // ===========================================================================

  /** Register a background shell the Bash tool just launched + start polling.
   *  (Primitive calls + output-path plumbing live in BackgroundShellHostBridge.) */
  registerBackgroundShell(launch: BackgroundShellLaunch): void {
    this.shells.register(launch)
  }

  /** The direct transport the last adoption ran on (once per transport). */
  private persistentShellsAdoptedFor: object | null = null

  /**
   * Re-adopt the persistent children a previous worker started and that are
   * still running (BackgroundShellCoordinator.adoptRunning). Runs once per
   * host port, as soon as the port AND a manifest listing the persistent
   * shells are both known — whichever arrives second triggers it.
   */
  maybeAdoptPersistentShells(): void {
    const transport = this.bridgeRouter.getDirectTransport()
    if (!transport || this.persistentShellsAdoptedFor === transport) return
    if (!this.shells.canSpawn()) return
    this.persistentShellsAdoptedFor = transport
    void this.shells.adoptRunning().then(
      adopted => {
        if (adopted > 0) {
          this.tracer.event('worker.manager.shells.adopted', { attrs: { adopted } })
        }
      },
      () => {},
    )
  }

  /** Acknowledge a shell result (model already read it). Delegates to the
   *  BackgroundShellCoordinator. */
  acknowledgeBackgroundShellResult(shellId: string): void {
    this.shells.acknowledgeResult(shellId)
  }

  /**
   * Cascade a parent's deletion to its in-flight background sub-agents and drop their queued results.
   * Settles once every child's teardown and worktree cleanup finished, before the parent's storage goes.
   */
  cascadeSubAgentsOnParentClose(spawnerSessionId: string): Promise<void> {
    return this.taskControl.cascadeOnParentClose(spawnerSessionId)
  }

  /**
   * Spawn a teammate session. Delegates to the
   * TeamCoordinator, which owns the teammate registry,
   * mailbox-driven idle loop, and teardown; registered with the
   * teammateSpawner leaf in the constructor. Returns the new sessionId,
   * or null when no UI session has booted yet (no init template).
   */
  spawnTeammateSession(params: SpawnTeammateParams): string | null {
    return this.teams.spawn(params)
  }

  notifySessionUpserted(sessionId: string): void {
    // A session upsert fires (among other places) when an init commits -- the
    // first moment the parent's storage routing is known, which is what the
    // sub-agent restart-restore needs. Guarded + idempotent, so the extra
    // firings are cheap no-ops.
    void this.toolDetailLoader.restoreFinishedSubAgentsFromDisk(sessionId)
    void this.toolDetailLoader.restorePluginTasksFromDisk(sessionId)
    const session = this.buildSessionInfo(sessionId)
    if (!session) return
    const message = {
      type: 'session.updated' as const,
      payload: { session },
    }
    for (const port of this.getSubscribersFor(sessionId)) {
      port.postMessage(message)
    }
  }

  buildSessionListPayload(): SessionListPayload {
    return { sessions: this.buildSessionInfoList(), complete: this.summaryRepo.isListComplete() }
  }

  buildSessionInfoList(): SessionCard[] {
    const ids = new Set<string>([
      ...this.sessions.keys(),
      ...this.fsSummaries.keys(),
    ])
    return Array.from(ids)
      // Background sub-agents are not user-facing sessions (see
      // `isSubAgentSessionId`) — never list them as top-level sidebar sessions.
      .filter(id => !isSubAgentSessionId(id))
      .map(id => this.buildSessionInfo(id))
      .filter((info): info is SessionCard => info !== null)
  }

  buildSessionInfo(sessionId: string): SessionCard | null {
    // Pure assembly lives in sessionInfoProjection;
    // the Manager only gathers the three sources.
    const entry = this.sessions.get(sessionId)
    return projectSessionInfo({
      sessionId,
      entry: entry
        ? {
            templateType: entry.templateType,
            projectRoot: entry.projectRoot,
            ...(entry.spawnerSessionId
              ? { spawnerSessionId: entry.spawnerSessionId }
              : {}),
            ...(entry.teammateName ? { teammateName: entry.teammateName } : {}),
            snapshot: entry.worker.getSnapshot(),
          }
        : undefined,
      live: this.sessionMeta.get(sessionId),
      fs: this.fsSummaries.get(sessionId),
      start: this.startStates.get(sessionId),
    })
  }

  private handleWorkerEmit(
    sessionId: string,
    instanceId: string,
    message: AgentWorkerOutboundMessage,
  ): void {
    this.eventRouter.handle(sessionId, instanceId, message)
  }

  /**
   * Snapshot this session's OWN runtime singletons when ready, from the worker's per-runtime report
   * (never the shared slot); what a sub-agent's `ownerGlobals` restores to.
   */
  captureRuntimeGlobalsOnReady(sessionId: string): void {
    const readySession = this.sessions.get(sessionId)
    if (readySession) {
      readySession.runtimeGlobals = readySession.worker.getRuntimeGlobals?.()
      // The first build records which install a plugin type's session belongs to; the list names it (F-25).
      if (!readySession.background && isPluginTemplateId(readySession.templateType)) void this.summaryRepo.refreshFsSummary(sessionId)
    }
  }

  /**
   * Track the halted-on-ask flag from a full-snapshot emission. A flip
   * re-broadcasts the summary — the moment an ask appears is otherwise NOT
   * a phase transition (the tool stays in flight, waiting), so nothing else
   * would flush and the sidebar dot would lag until an unrelated bump. The
   * terminal reason is cached the same way for the summary's turn ending,
   * with the first sentence of the reply the turn ended on, and so is the
   * session's reply count.
   */
  trackNeedsAnswerFromSnapshot(
    sessionId: string,
    snapshot: AgentRuntimeWorkerSnapshot,
  ): void {
    const entry = this.sessions.get(sessionId)
    if (entry) {
      const needsAnswer = snapshotNeedsAnswer(snapshot)
      const waitingFor = snapshotWaitingFor(snapshot)
      if (needsAnswer !== entry.needsAnswer || waitingFor !== entry.waitingFor) {
        entry.needsAnswer = needsAnswer
        entry.waitingFor = waitingFor
        this.feed.scheduleSummary()
      }
      if (
        snapshot.lastTerminalReason !== entry.lastTerminalReason ||
        snapshot.lastTerminalTimestamp !== entry.lastTerminalAt
      ) {
        entry.lastTerminalReason = snapshot.lastTerminalReason
        entry.lastTerminalAt = snapshot.lastTerminalTimestamp
        entry.lastReply = firstSentence(entry.worker.getFinalAssistantText?.())
        this.feed.scheduleSummary()
      }
      const replies = entry.worker.getReplyCount?.()
      if (replies !== undefined && replies !== entry.replies) {
        entry.replies = replies
        this.feed.scheduleSummary()
      }
    }
  }

  /**
   * Public: re-read a session's persisted summary into the LRU and broadcast
   * `session.updated`. For out-of-band transcript writers (e.g. QueryEngine's
   * automatic AI session-title) that append a `custom-title` / `ai-title` entry
   * directly and need the sidebar to refresh without a full turn.
   */
  async refreshSessionSummary(sessionId: string): Promise<void> {
    await this.summaryRepo.refreshFsSummary(sessionId)
  }


  /**
   * The short names taken in a session's family, read off the persisted
   * summaries (archived members included): what a new child's name is
   * allocated against (F-36).
   */
  familyNamesOf(sessionId: string): ReadonlySet<string> {
    const index = new Map<string, SessionLineageInput>()
    const names = new Map<string, string>()
    for (const id of this.fsSummaries.keys()) {
      const summary = this.fsSummaries.peek(id)
      if (!summary) continue
      index.set(id, lineageInputFromRelationFields(summary))
      if (summary.familyName) names.set(id, summary.familyName)
    }
    if (!index.has(sessionId)) index.set(sessionId, {})
    const taken = new Set<string>()
    for (const member of familyOf(sessionId, index)) {
      const name = names.get(member)
      if (name) taken.add(name)
    }
    return taken
  }

  /** Security: whether `path` is a project folder the workspace or a session
   *  of this runtime already knows (`runtimeHub/knownProjects.ts`). */
  async isTrustedProjectFolder(path: string): Promise<boolean> {
    try {
      const known = await this.runtimeHub.knownProjectRoots('all')
      return matchKnownProjectRoot(path, known) !== null
    } catch {
      return false
    }
  }

  /** Hand a parent one report about a child (F-36): queued through the
   *  parent's live store when it has one, one chain per parent. */
  recordChildReport(parentSessionId: string, report: ChildReport): Promise<void> {
    return this.childReports.record(parentSessionId, report)
  }

  /**
   * Worker host: the child-report block a session's turn starts with, taken
   * from its queue in the same write that marks it consumed; null when none.
   * An automatic continuation that finds none is dropped by the caller.
   */
  takeChildReports(sessionId: string, opts: { autoContinuation: boolean }): Promise<string | null> {
    return this.childReports.takeForTurn(sessionId, opts)
  }

  /** Write a COMPLETE session and publish it; see `SessionBundleWriter.writeSessionBundle`. */
  writeSessionBundle(args: Parameters<SessionBundleWriter['writeSessionBundle']>[0]): Promise<void> {
    return this.bundles.writeSessionBundle(args)
  }

  /** Write an IMPORTED sub-agent under its parent; see `SessionBundleWriter.writeSubAgentBundle`. */
  writeSubAgentBundle(
    ...args: Parameters<SessionBundleWriter['writeSubAgentBundle']>
  ): Promise<void> {
    return this.bundles.writeSubAgentBundle(...args)
  }

  /**
   * Ids of every session on disk. Grouped layout: one tree scan (the same
   * one the sidebar list uses). Legacy flat layout has no cheap enumeration
   * and yields an empty set — callers needing one id fall back to
   * `hasStoredSession`. Used by the import adapter's "already imported"
   * marking.
   */
  async listStoredSessionIds(): Promise<Set<string>> {
    if (!this.groupedStorage) return new Set()
    return new Set(await this.groupedStorage.listSessions())
  }

  /** Whether a session with this id exists on disk (its `meta.json`). */
  async hasStoredSession(sessionId: string): Promise<boolean> {
    if (this.groupedStorage) {
      return (await this.listStoredSessionIds()).has(sessionId)
    }
    const storage = this.storage
    if (!storage) return false
    return (await storage.readSessionMeta(sessionId)) !== null
  }

  routeBridgeRequest(
    sessionId: string,
    payload: unknown,
  ): void {
    this.bridgeRouter.routeRequest(sessionId, payload)
  }

  /**
   * Fan `worker.applyRuntimeSettings` to every active session; the engine ignores unknown keys.
   * Per-session failures are logged and swallowed.
   */
  applyAgentSettingsToAllSessions(
    config: Record<string, unknown>,
  ): void {
    this.fanOutFrame('applyAgentSettings', {
      type: 'worker.applyRuntimeSettings',
      payload: { config },
    })
  }

  /** Sends one frame to every active session, logging a per-session failure. */
  private fanOutFrame(label: string, frame: AgentWorkerInboundMessage): void {
    for (const [sessionId, entry] of this.sessions) {
      void entry.worker.receiveFrame(frame).catch(err => {
        console.warn(
          `[SharedWorkerSessionManager] ${label} to session ${sessionId} failed:`,
          err instanceof Error ? err.message : err,
        )
      })
    }
  }

  /** Fan a `worker.hostTransportChanged` to every session (F-21): each one
   *  re-sends its host settings to the tool session of the new port. */
  notifySessionsOfHostTransport(): void {
    this.fanOutFrame('hostTransportChanged', { type: 'worker.hostTransportChanged' })
  }

  /** Fan a `worker.reloadMods` to every session: each slot reloads the
   *  mods whose module text changed (F-25, the `mods.reload` action). */
  reloadModsOnAllSessions(): void {
    this.fanOutFrame('reloadMods', { type: 'worker.reloadMods' })
  }

  /** Worker host: a session recorded a theme plugin; the theme mods topic is read again. */
  themeModRecorded(): void {
    this.runtimeHub.pluginSetChanged()
  }

  /** Worker host: where a starting session's permission asks are shown, if not in itself (F-13). */
  permissionRelayFor(init: RelayInit): ApprovalRelay | undefined {
    return this.permissionRelay.relayFor(init)
  }

  /** Worker host: rule edits applied in `sessionId`, handed to its running descendants (F-13). */
  shareRuleEdits(sessionId: string, edits: readonly RuleEdit[]): void {
    this.permissionRelay.shareRuleEdits(sessionId, edits)
  }

  /** Also the worker host's (`AgentRuntimeWorkerHost`): `$.config.set`. */
  reloadPluginsOnAllSessions(): void {
    // Provider mods are global, not any session's: rescan them here too, so a
    // plugin switched on while no session is loaded still adds its providers.
    void import('../../mods/provider/providerModBoot')
      .then(m => m.reloadProviderMods())
      .catch(err => console.warn('[SharedWorkerSessionManager] provider-mod reload failed:', err instanceof Error ? err.message : err))
    this.runtimeHub.pluginSetChanged()
    this.fanOutFrame('reloadPlugins', { type: 'worker.reloadPlugins' })
  }

  generateBridgeRequestId(): string {
    return `webui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  }

  /** The trace gates last published to the runtime, for a session whose init states none. */
  getPublishedTraceGates(): TraceGates | null {
    return this.hostEnvironment
  }

  /**
   * Worker-side boot progress for a panel's boot-welcome overlay. The
   * per-session worker's host bridge calls it during a runtime build
   * (`connectingTools`, `restoring`); the hub applies the panel's rules —
   * nothing after the overlay is dismissed, and only the first session to
   * report drives it, so a slower neighbour build cannot walk it backwards.
   */
  broadcastBootStage(stage: string, sessionId: string): void {
    this.runtimeHub.publishBootStage(
      this.panelOfSession.get(sessionId) ?? DEFAULT_PANEL_ID,
      sessionId,
      stage,
    )
  }
}

// ---------- Module-level accessor ----------
//
// `browser/worker/sessionActivityHooks.ts` (tool and stream edges) hits
// the manager's tool/stream/model marks via this accessor. We avoid
// threading a controller through `ToolUseContext` / `BrowserRuntimeWorker`
// because the manager is a SharedWorker singleton — there's exactly one
// alive at a time. Tests instantiate a manager which replaces the
// previous active reference in the constructor.

let activeSessionManager: SharedWorkerSessionManager | null = null

function setActiveSessionManager(
  manager: SharedWorkerSessionManager | null,
): void {
  activeSessionManager = manager
  // The worker MCP client connects on the runtime's own host port, not a
  // session's scoped view (src/mcp/mcpHost.ts).
  setMcpHostProvider(manager ? () => manager.mcpHostAccess() : null)
}

export function getActiveSessionManager(): SharedWorkerSessionManager | null {
  return activeSessionManager
}
