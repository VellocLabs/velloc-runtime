import { scheduleSessionViewPrune } from './sessionView/sessionViewPrune'
import { areE2eTestSurfacesEnabled } from '../bridge/e2eTestSurfaces'
import {
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import type { AppendMessage } from '@assistant-ui/react'
import type {
  BrowserBridgeTransport,
  BrowserLlmCatalog,
  BrowserLlmSelection,
} from '../bridge/browserBridgeProtocol'
import type { AgentRuntimeWorkerInitPayload } from '../worker/workerProtocol'
import type { RuntimeFileAccess } from '../runtimeClient/fileAccess'
import type { SessionListChannel } from '../runtimeClient/sessionListChannel'
import type { SessionStatusChannel } from '../runtimeClient/sessionStatusChannel'
import type { ShellChannel } from '../runtimeClient/shellChannel'
import { SessionStatusChannelContext } from './topbar/useNexusSessionStatus'
import type { BrowserWorkerClientTransport } from './BrowserRuntimeClient'
import { Sidebar } from './Sidebar'
import { SidebarSplitter } from './SidebarSplitter'
import { SidebarPeek } from './SidebarPeek'
import { VoiceCallBar } from '@/components/assistant-ui/voice-call-bar'
import { isOwnComputerPage } from './remote/speechDictation'
import { useAppWindowLaunch } from './remote/useAppWindowLaunch'
import { subscribeActiveVoiceCall, voiceCallSessionId } from './remote/activeVoiceCall'
import { useMountedSessions } from './useMountedSessions'
import { RemoteClientPageContext } from '@/components/assistant-ui/session-rail-context'
import {
  SIDEBAR_MAX_WIDTH_PX,
  SIDEBAR_MIN_WIDTH_PX,
  SIDEBAR_RAIL_WIDTH_PX,
} from './layout/layoutConstants'
import {
  closePane,
  hasPane,
  paneToggleAction,
  setMaximized,
  type SidePaneKind,
} from './layout/paneLayout'
import { PaneArea } from './panes/PaneArea'
import { PANE_LABEL_KEY, appPaneTitle } from './panes/paneKinds'
import { onPaneRequest as onA2uiPaneRequest, setShownSession as setA2uiShownSession } from './a2ui/a2uiPaneBus'
import { ShellBackdrop, ShellThemeProviders } from './shellTheme'
import { ThemeSwitchPanel } from './mods/ThemeSwitchPanel'
import { useModAgentView } from './mods/useModAgentView'
import { TopbarSearch } from './topbar/TopbarSearch'
import { activeModelKey } from './activeModel'
import { createConfiguredModelCatalog, orderCatalogProviders } from './modelCatalog'
import {
  deriveSessionTabs,
  resolveTeammateJumpTarget,
  sidebarActiveSessionId,
} from './sessionTabs'
import { pickVisibleSession } from './sessionVisibility'
import { subscribeTeammateJump } from './teammateJumpRequests'
import { type SessionActivityById } from './sessionStatusEntries'
import { SessionAttentionBar } from './SessionAttentionBar'
import {
  RuntimeReadyContext,
  isRuntimeReady,
  useRuntimeConnectionState,
} from './RuntimeConnectionBanner'
import { RemoteInstallTip } from './remote/RemoteInstallTip'
import { RemoteOfflineOverlay } from './remote/RemoteOfflineOverlay'
import { ShellSandboxProvider } from './shellSandbox/ShellSandboxProvider'
import { ShellGuardUnguardedProvider } from './shellGuard/ShellGuardUnguardedProvider'
import { RuntimeCapabilitiesContext, useCapabilityQuery } from './useCan'
import { ConversationArea } from './ConversationArea'
import { SessionAreaVisibleContext } from './sessionAreaVisibility'
import { renderShellSessionThread, type ShellSessionThreadInputs } from './shellSessionThread'
import { renderShellSidePane, type ShellSidePaneInputs } from './shellSidePane'
import { useActiveSessionOnHost } from './useActiveSessionOnHost'
import {
  createExternalLinkClickHandler,
  openInClientTab,
} from './externalLinkClicks'
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import { ForbiddenScopeNotice } from './forbiddenScopeNotice'
import { createGlobalDefaultMirror } from './globalDefaultSelection'
import {
  openUrl,
  revealProjectFolder,
  subscribeSessionTabsChanged,
  subscribeSessionTabListChanged,
} from './nexusBridgeActions'
import type { SessionTabEntry } from '../bridge/protocol/session'
import { useBrowserViewConfig, useBrowserViewTabs } from './browserView/browserViewClient'
import { postMainContentsLayout } from './useMainContentsLayout'
import {
  removeProject,
} from './projectsStorage'
import { SessionDeleteConfirm } from './SessionDeleteDialog'
import { ProjectDeleteConfirm } from './ProjectDeleteDialog'
import { NexusTopBar } from './topbar/NexusTopBar'
import { topbarImportEntries } from './sessionImport/sourceMeta'
import type { ImportSource } from '../bridge/protocol/sessionImport'
import { useDetectedImportSources } from './sessionImport/useDetectedImportSources'
import { useTranscriptSearchGate } from './topbar/useTranscriptSearchGate'
// Background sub-agents are rendered PER-SESSION inside AssistantUiThread (a
// child of the session's UI), not as a shell-global bar. The shell only owns
// the cross-session `subAgentRows` feed (deduped via `subAgentsEqual`) and
// hands it to each mounted thread, which filters to its own session.
import { countRunning } from './backgroundSubAgents'
import { randomUuid } from '@/utils/randomUuid'
import type {
  NexusSessionSkillRow,
  NexusTaskDetail,
  NexusTaskSummaryRow,
} from '../bridge/protocol/ui'
// Settings, the right panel and the import dialog load on demand — see
// `coldUi.ts` for the measurement and for why the prefetch below is part of
// the same change rather than an optimization on top of it.
import {
  CustomizeScreen,
  ImportDialog,
  SessionsPage,
  ModelSharingScreen,
  SharedInviteDialog,
  SettingsScreen,
  prefetchColdUi,
} from './coldUi'
import { useResolvedConnection, useTerminalsState } from './terminal/useTerminals'
import { getTemplateTitle } from '../../prompting/templateCatalog'
import { WorkspaceProjectFolderDialog } from './ThreadDialogs'

const NO_CLIS: readonly string[] = []
// Type-only, so it adds no edge to the emitted graph and the split holds.
import type { SettingsSectionId } from './settings/SettingsScreen'
import { useTopbarRemoteAccess } from './remote/useTopbarRemoteAccess'
import type { DrivenDesktop } from './remote/hostIdentity'
import {
  NexusSettingsBridge,
  SettingsBridgeContext,
  SettingsHostActionsContext,
  SettingsSessionContext,
} from './nexusSettingsBridge'
import { useSessionManager } from './useSessionManager'
import { useMultiSessionClients } from './useMultiSessionClients'
import { sessionOpenFailed } from './assistantUiAdapter'
import { useGuestReadySignal } from './useGuestReadySignal'
import { revealSettled } from './revealSettle'
import { isScrollRestorePending, subscribeScrollRestore } from './scrollMemory'
import { useConversationShown } from './useConversationShown'
import { sessionIsAttached } from './loadingSkeletonPresence'
import { useSessionAttention } from './useSessionAttention'
import { withAskedInText } from './sessionAttention'
import { useSessionChannelFeed } from './useSessionChannelFeed'
import { mountedWithSideChat } from './sideChat'
import { createForkSendRegistry } from './forkSend'
import {
  bootSessionTemplateType,
  readBootSessionId,
  resolveBootSession,
  writeStoredActiveSessionId,
} from './bootSessionPointer'
import { useLocale, useT } from './i18n'
import { useAttachModContributions } from './mods/modContributionsView'
import { ProviderAppOpenerContext } from './apps/providerSettingsApp'
import { ProviderKeyRequestHost } from './settings/sections/ProviderKeyRequestDialog'
import { ProviderSignInHost } from './settings/sections/ProviderSignInDialog'
import type { TurnFileChange } from '../../utils/turnDiffs'
import {
  getBootDiagnosticTraceId,
  installSessionTracer,
} from '../../utils/sessionTrace'
import {
  CLI_SESSION_PANES,
  createShellA2uiPaneRequest,
  createShellFeedBrowserViewTabs,
} from './shellPaneActions'
import {
  createShellMergeSessionTabCounts,
  createShellSetSessionTabList,
  createShellResolveSearchHomeDir,
  createShellCreateSessionInitPayload,
} from './shellSidebarActions'
import {
  createShellHandleReconnectNow,
  createShellHandlePressPluginItem,
  createShellPickGlobalDefaultSelection,
  createShellHandleRequestDelete,
  createShellHandleRequestRename,
  createShellHandlePinThread,
  createShellHandleArchiveThread,
  createShellHandleRequestFork,
  createShellHandleStopSubAgent,
  createShellHandleResumeSubAgent,
  createShellHandleLoadSubAgentTranscript,
  createShellLoadAgentTurnDiffDetail,
  createShellHandleRewindFromMessage,
  createShellHandlePendingQuestionsChange,
  createShellApplyDefaultToReusedSession,
  createShellForwardReusedSession,
  createShellSessionInUse,
} from './shellSessionRequests'
import { setLastChoiceReapply } from './lastChoiceLaunch'
import { createShellHandleTaskFocusConsumed } from './shellTaskActions'
import {
  createShellHandleOpenPluginSettings,
  createShellHandleOpenMcpServerSettings,
  createShellHandleOpenSettings,
  createShellSettingsHostActions,
} from './shellSettingsActions'
import { SessionsBulkDeleteConfirm } from './SessionsBulkDelete'
import { createShellHandleSearchOpenSession, createShellHandleSearchJump } from './shellSelectionActions'
import { createShellOpenTerminalLink, createShellOnSessionStateChange } from './shellThreadActions'
import { useShellProjectActions } from './useShellProjectActions'
import { useShellThreadActions } from './useShellThreadActions'
import { useShellSideChats } from './useShellSideChats'
import { useShellSessionItems } from './useShellSessionItems'
import { useShellModelSelection } from './useShellModelSelection'
import { useShellSettingsScreens } from './useShellSettingsScreens'
import { InviteTroubleDialog } from './sharedProviders/InviteTroubleDialog'
import { useShellPaneShortcuts } from './layout/useShellPaneShortcuts'
import { useShellModPanes } from './mods/useShellModPanes'
import { useShellLayoutFrame } from './layout/useShellLayoutFrame'
import { useShellPlanPane } from './useShellPlanPane'
import { useShellTaskPanes } from './useShellTaskPanes'
import { useShellFilePanels } from './panes/useShellFilePanels'
import { useShellPaneActions } from './layout/useShellPaneActions'
import { useShellApps } from './apps/useShellApps'
import { useShellPaneLayout } from './layout/useShellPaneLayout'
import { useShellSessionsPage } from './useShellSessionsPage'
import { useShellModelSharing } from './useShellModelSharing'
import { ModelSharingContext } from './modelSharing/useModelSharing'
import { SharingResumedToast } from './modelSharing/SharingResumedToast'
import { AccountProvider } from './account/AccountProvider'
import { useShellSidebarFrame } from './layout/useShellSidebarFrame'

export type MultiSessionShellProps = {
  createWorkerTransport: () => BrowserWorkerClientTransport
  hostBridgeTransport: BrowserBridgeTransport
  /** File access over `fsx` — see `BrowserRuntimeClientOptions.files`. */
  files?: RuntimeFileAccess
  createInitPayload: (sessionId: string) => AgentRuntimeWorkerInitPayload
  openingSessionId?: string
  title?: string
  /**
   * The session list, fork / rename / delete and the background-task drawer
   * on the runtime connection — what used to be
   * posted straight to the (deleted) `sharedWorkerPort` prop.
   */
  sessionChannel?: SessionListChannel
  /** The session status feed (topbar pill, composer gate) — see `SessionStatusChannelContext`. */
  sessionStatusChannel?: SessionStatusChannel
  /** The settings capabilities on the runtime connection (`SettingsBridgeContext`). */
  settingsBridge?: NexusSettingsBridge
  /**
   * The page's ONE runtime connection: its STATE drives the reconnect banner and the composer
   * gate, its `welcome` capability list drives `useCan`. Omitted ⇒ "allowed" and "ready".
   */
  runtimeConnection?: () => Promise<RuntimeConnection>
  /** The window chrome around this guest (`shell.*`): layout, boot progress, the reveal. */
  shellChannel?: ShellChannel
  /** Host advertises the `search` bridge capability (span-index
   *  transcript search). Gates the topbar button + Ctrl+K so the guest
   *  degrades cleanly against an older binary. */
  searchCapable?: boolean
  /**
   * This page is a REMOTE client, and this is the desktop it drives (F-24).
   * Only the remote boot passes it; the desktop panel never does. It swaps
   * the topbar's connected-devices button for the host indicator — see
   * `RemoteHostIndicator`'s header for why page identity, not capability, is
   * the predicate for that one.
   */
  remoteHost?: DrivenDesktop
  /** Forget this device's pairing and hand the page back to the connect
   *  screen. Passed with `remoteHost` and only by the remote boot. */
  onRemoteLogOut?: () => void
  onSubmitPromptReady?: ((submitPrompt: ((prompt: string) => Promise<void>) | null) => void)
  /**
   * Fires exactly once, the first time the React shell reaches an
   * "interactive moment": active session client is `ready`, the worker
   * snapshot has arrived, and the SharedWorker has flushed at least one
   * session list. Used by the host to dismiss the boot welcome and reveal
   * the rest of the parent WebUI's layout.
   */
  onGuestFullyReady?: () => void
  /**
   * Report a real boot milestone to the host's boot-welcome footer (`sessions`, `opening`,
   * `finalizing`; `nexusBoot` fires `rendering`). Fire-and-forget; no timer.
   */
  onBootStage?: (stage: 'rendering' | 'sessions' | 'opening' | 'finalizing') => void
}

// The "last active session" pointer lives in `bootSessionPointer.ts` — key,
// read, write, and the durability caveat that makes a restored id a hint.

export function MultiSessionShell({
  createWorkerTransport,
  hostBridgeTransport,
  files,
  createInitPayload,
  openingSessionId,
  sessionChannel,
  sessionStatusChannel,
  settingsBridge,
  runtimeConnection,
  shellChannel,
  searchCapable,
  remoteHost,
  onRemoteLogOut,
  onSubmitPromptReady,
  onGuestFullyReady,
  onBootStage,
}: MultiSessionShellProps) {
  const t = useT()
  // The two things read off the runtime connection. Both are inert on
  // the desktop — `ready` forever, and a `full` grant — so this adds a seam
  // for the remote client without changing desktop behaviour.
  const connectionState = useRuntimeConnectionState(runtimeConnection)
  const handleReconnectNow = useMemo(
    () => createShellHandleReconnectNow(runtimeConnection),
    [runtimeConnection],
  )
  const runtimeCapabilities = useCapabilityQuery(runtimeConnection)
  // The Terminal pane's availability (F-31): the toggle hides when the host
  // cannot run a pseudoconsole; unknown yet counts as available.
  const terminalConnection = useResolvedConnection(runtimeConnection)
  const terminalsState = useTerminalsState(terminalConnection)
  // F-25: the launchers and topbar items of the person's plugins, one store
  // for the whole page; the bundled launchers never wait for it.
  useAttachModContributions(runtimeConnection)
  const handlePressPluginItem = useMemo(
    () => createShellHandlePressPluginItem(runtimeConnection),
    [runtimeConnection],
  )
  // F-24: the topbar's connected-device count and connect button source.
  const { remoteDeviceCount, remoteConnect } = useTopbarRemoteAccess(
    runtimeConnection,
    runtimeCapabilities,
    remoteHost !== undefined,
  )
  // The boot session, plus whether its id was RESTORED from the persisted
  // pointer rather than minted here. The distinction is load-bearing: a
  // restored id can name a session that no longer exists, so the runtime must
  // not treat "no record on disk" as "brand-new session" for it and re-create
  // a deleted session's directory. See `bootSessionPointer.ts` for why the
  // pointer cannot be trusted, `restoredSessionId` in `workerProtocol.ts` for
  // what the flag means, and `appendSessionMetadataEntry` for the guard.
  const bootSession = useMemo(
    () =>
      resolveBootSession({
        initialSessionId: openingSessionId,
        storedSessionId: readBootSessionId(),
        mintSessionId: () => randomUuid(),
      }),
    [openingSessionId],
  )
  const resolvedInitialSessionId = bootSession.sessionId
  const bootTemplateType = useMemo(
    () =>
      bootSessionTemplateType(
        bootSession,
        bootSession.sessionId,
        createInitPayload(bootSession.sessionId).templateType,
      ),
    [bootSession, createInitPayload],
  )
  const [browserDefaultSelection, setBrowserDefaultSelection] =
    useState<BrowserLlmSelection | null>(null)
  const [sharedModelCatalog, setSharedModelCatalog] =
    useState<BrowserLlmCatalog | null>(null)
  const defaultSelectionRef = useRef(browserDefaultSelection)
  defaultSelectionRef.current = browserDefaultSelection
  const sharedModelCatalogRef = useRef(sharedModelCatalog)
  sharedModelCatalogRef.current = sharedModelCatalog
  // The GLOBAL default a new session starts on: the last TOPBAR pick, settings.json
  // `agent.model`, owned by the runtime and mirrored here (`globalDefaultSelection.ts`). The
  // composer's effort control never moves it (F-12). `null` until the user has picked once.
  const [globalDefaultSelection, setGlobalDefaultSelection] =
    useState<BrowserLlmSelection | null>(null)
  const globalDefaultSelectionRef = useRef(globalDefaultSelection)
  globalDefaultSelectionRef.current = globalDefaultSelection
  const settingsBridgeRef = useRef(settingsBridge)
  settingsBridgeRef.current = settingsBridge
  const [globalDefaultMirror] = useState(() =>
    createGlobalDefaultMirror(selection => {
      globalDefaultSelectionRef.current = selection
      setGlobalDefaultSelection(selection)
    }),
  )
  // This page's pick of the global default: shown at once, written by the
  // runtime, and published back to every page (this one included).
  const pickGlobalDefaultSelection = useMemo(
    () => createShellPickGlobalDefaultSelection(globalDefaultMirror, settingsBridgeRef),
    [globalDefaultMirror],
  )
  // The ACTIVE session's last defined selection — the last-resort seed for a
  // new thread while neither the global default nor the catalog default is
  // known yet (early boot). Updated below once `activeSelection` is computed.
  const activeSelectionRef = useRef<BrowserLlmSelection | null | undefined>(
    undefined,
  )
  // What the topbar picker showed last render; held across a session switch.
  const topbarShownSelectionRef = useRef<BrowserLlmSelection | null | undefined>(
    undefined,
  )

  // The raw port still carries the main-contents layout;
  // session-list traffic and presence ride `sessionChannel`.
  // The window chrome's channel: layout frames, boot progress, the reveal.
  const shellChannelRef = useRef<ShellChannel | null>(shellChannel ?? null)
  shellChannelRef.current = shellChannel ?? null
  const sessionChannelRef = useRef<SessionListChannel | null>(sessionChannel ?? null)
  sessionChannelRef.current = sessionChannel ?? null

  const handleRequestDelete = useMemo(
    () => createShellHandleRequestDelete(sessionChannelRef),
    [],
  )

  const handleRequestRename = useMemo(
    () => createShellHandleRequestRename(sessionChannelRef),
    [],
  )

  // Pinned state is the runtime's: the row moves once its `session.updated`
  // carries the new flag.
  const handlePinThread = useMemo(
    () => createShellHandlePinThread(sessionChannelRef),
    [],
  )

  // Archived state is the runtime's too: the row moves to (or out of)
  // Archived once the list carries the flag. A failed start's dismiss is an
  // archive. (F-36)
  const handleArchiveThread = useMemo(
    () => createShellHandleArchiveThread(sessionChannelRef),
    [],
  )

  // "Fork from here" stops BEFORE the cut message and returns its text to the new composer;
  // the fork is titled "<title> (fork)". Rewind posts the same message without the flag or a
  // title (it replaces the original). "Send in a forked session" (`keepCutMessage`) copies
  // the whole conversation, as does the sidebar's Fork, which names no cut at all.
  // Fork requests this window sent. Every client on the sessions topic hears
  // `session.forked`; only the one that asked switches to the copy.
  const ownForkRequestsRef = useRef<Set<string>>(new Set())
  const ownSideChatForksRef = useRef<Map<string, string>>(new Map())
  const handleRequestFork = useMemo(
    () => createShellHandleRequestFork(ownForkRequestsRef, ownSideChatForksRef, sessionChannelRef, t),
    [t],
  )

  // Human-initiated background sub-agent control (the Background Tasks drawer).
  // Posts to the SharedWorker, which routes to the existing manager
  // stopSubAgent / resumeSubAgent; the row flips on the next session.summary.
  const handleStopSubAgent = useMemo(
    () => createShellHandleStopSubAgent(sessionChannelRef),
    [],
  )

  const handleResumeSubAgent = useMemo(
    () => createShellHandleResumeSubAgent(sessionChannelRef),
    [],
  )

  // Pending `task.transcript` requests, keyed by requestId, resolved when
  // the worker replies (see the `task.transcript` branch in
  // useSessionChannelFeed). Drives the drawer's read-only detail view.
  const subAgentTranscriptWaitersRef = useRef<
    Map<string, (detail: NexusTaskDetail | null) => void>
  >(new Map())
  const handleLoadSubAgentTranscript = useMemo(
    () => createShellHandleLoadSubAgentTranscript(sessionChannelRef, subAgentTranscriptWaitersRef),
    [],
  )

  // Pending `task.turnDiff` requests (a sub-agent turn's hunks for the Diff
  // pane, F-2), keyed by requestId; null on no reply within 10 s.
  const agentTurnDiffWaitersRef = useRef<
    Map<string, (files: TurnFileChange[] | null) => void>
  >(new Map())
  const loadAgentTurnDiffDetail = useMemo(
    () => createShellLoadAgentTurnDiffDetail(sessionChannelRef, agentTurnDiffWaitersRef),
    [],
  )

  // Rewind = fork at the cut, then drop the original. We reuse `session.fork`
  // and remember which requestIds are rewinds (requestId → original sessionId);
  // when the `session.forked` ack lands we delete the original and switch to
  // the truncated copy.
  const pendingRewindRef = useRef<Map<string, string>>(new Map())
  // A confirmed delete waiting on `session.removed`, per session id.
  const sessionRemovalWaitersRef = useRef<Map<string, (removed: boolean) => void>>(new Map())
  // Fork-sends (the composer's Ctrl/Cmd+Alt+Enter) waiting on their
  // `session.forked` ack: the message to send into the new session.
  // Read through a ref: the useSessionChannelFeed subscription does not re-subscribe
  // when the clients hook hands out a new function.
  const submitComposerMessageToSessionRef = useRef<
    (sessionId: string, message: AppendMessage) => Promise<void>
  >(async () => {})
  const [forkSendRegistry] = useState(() =>
    createForkSendRegistry<AppendMessage>(),
  )
  const handleRewindFromMessage = useMemo(
    () => createShellHandleRewindFromMessage(pendingRewindRef, sessionChannelRef),
    [],
  )

  // Set once the session clients exist (below); a reuse before then has no
  // runtime to correct.
  const applyDefaultToReusedSessionRef = useRef<(sessionId: string) => void>(() => {})
  const sessionInUseRef = useRef<(sessionId: string) => boolean>(() => false)
  const isSessionInUse = useMemo(() => createShellSessionInUse(sessionInUseRef), [])
  const forwardReusedSession = useMemo(
    () => createShellForwardReusedSession(applyDefaultToReusedSessionRef),
    [],
  )
  const {
    activeSessionId,
    sessions,
    isListRead,
    openNewSession,
    getSessionTemplateType,
    getSessionProjectRoot,
    focusSession,
    deleteSession,
    retitleSession,
    forkSession,
    updateSessionMeta,
    applyRemoteList,
    applyRemoteUpdate,
    applyRemoteRemoval,
  } = useSessionManager({
    openingSessionId: resolvedInitialSessionId,
    openingTemplateType: bootTemplateType,
    onRequestDelete: handleRequestDelete,
    onRequestRename: handleRequestRename,
    onRequestFork: handleRequestFork,
    onReuseEmptySession: forwardReusedSession,
    isSessionInUse,
  })

  const shutdownSessionIds = useMemo(
    () =>
      new Set(
        sessions
          .filter(session => session.shutdown)
          .map(session => session.sessionId),
      ),
    [sessions],
  )

  const [mountedSessionIds, setMountedSessionIds] = useState<string[]>(() => [resolvedInitialSessionId])
  useMountedSessions(activeSessionId, setMountedSessionIds)
  const voiceCallSession = useSyncExternalStore(subscribeActiveVoiceCall, voiceCallSessionId, () => null)
  // The side chat the active session's pane shows (F-36), settled once the
  // list and the layout are known; it keeps a client while shown. Per parent,
  // the side chat last chosen; and the side-chat forks this window asked for,
  // request id to parent, whose ack opens the pane instead of switching.
  const [shownSideChatId, setShownSideChatId] = useState<string | null>(null)
  const mountedWithPaneIds = useMemo(
    () => mountedWithSideChat(mountedSessionIds, shownSideChatId),
    [mountedSessionIds, shownSideChatId],
  )
  const [sideChatSelection, setSideChatSelection] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  )
  const openSideChatPaneForRef = useRef<(parentId: string) => void>(() => {})

  // Per-session "is the agent currently doing something" flag. Sourced
  // from the SharedWorker's `session.summary` broadcast (which derives
  // it from streaming + inflight tool calls). Drives the shimmer
  // overlay on each row in the sidebar / popover so the user can see
  // at a glance which thread is busy without having to switch.
  const [runningSessionIds, setRunningSessionIds] = useState<
    ReadonlySet<string>
  >(() => new Set())
  // Every session a summary reported running since the ended-question
  // detector's last pass. Collected per message, because React may render a
  // short turn's `running: true` and `running: false` summaries as one
  // update — `runningSessionIds` then never shows the session at all.
  const runningSeenSinceDetectRef = useRef<Set<string>>(new Set())

  // Worker-derived "halted waiting on the user" flags from the same summary
  // broadcast. This is the source that keeps the sidebar's "needs your
  // response" dot working for sessions whose CLIENT was disposed by the
  // mount-LRU — the client-derived signal below only covers sessions that
  // still have one.
  const [summaryNeedsAnswerIds, setSummaryNeedsAnswerIds] = useState<
    ReadonlySet<string>
  >(() => new Set())
  // Each session's activity and last turn ending from the same summary, for
  // the transcript's start cards and session chips (F-36).
  const [sessionActivity, setSessionActivity] = useState<SessionActivityById>(
    () => new Map(),
  )
  // Each live session's reply count from the same summary, for the unread
  // count on its row (F-17).
  const [sessionReplies, setSessionReplies] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  )

  // Per-session "has an unanswered AskUserQuestion" flag, reported up from each
  // mounted thread's pending-questions store (that state doesn't ride the
  // worker snapshot, unlike plan/permission approvals). Unioned with the
  // snapshot-derived halts to drive the session-list "needs your response" dot.
  const [sessionsWithPendingQuestions, setSessionsWithPendingQuestions] =
    useState<ReadonlySet<string>>(() => new Set())
  const handlePendingQuestionsChange = useMemo(
    () => createShellHandlePendingQuestionsChange(setSessionsWithPendingQuestions),
    [],
  )

  // Background sub-agents across sessions (G2/G5 human-facing surface), sourced
  // from the `session.summary` broadcast. Feeds the global Background Tasks
  // drawer (and the topbar running-count badge).
  const [subAgentRows, setSubAgentRows] = useState<
    readonly NexusTaskSummaryRow[]
  >(() => [])
  const [backgroundTaskFocusSessionId, setBackgroundTaskFocusSessionId] =
    useState<string | null>(null)

  // Skills invoked per session, sourced from the same `session.summary`
  // broadcast. Feeds the Skill panel's "loaded in this session" list.
  const [sessionSkillRows, setSessionSkillRows] = useState<
    readonly NexusSessionSkillRow[]
  >(() => [])

  const {
    sidebarCollapsed, sidebarPeek, setSidebarPeek, sidebarHiddenRef, sidebarRailRef,
    rightPanelPresence, presentRightPanel, handleToggleSidebar, sessionAreaWidth, sessionAreaRef,
    sidebarWidth, isResizingSidebar, handleSidebarResize, handleSidebarResizeStart,
    handleSidebarResizeEnd,
  } = useShellSidebarFrame()

  // Per-session browser-tab counts, keyed by sessionId. `nexus` (tabs
  // hosted in the kNexus window) gates the session's browser pane: the
  // pane is drawn only while it is > 0, and a change above zero places it
  // (`followBrowserTabs`). Seeded by every
  // `session.setActiveSession` response; kept live by the host-pushed
  // `browser.sessionTabsChanged` events (first tab from a browser tool,
  // tab closed, tab dragged between windows, session deleted).
  const [sessionTabCounts, setSessionTabCounts] = useState<
    ReadonlyMap<string, { nexus: number; total: number }>
  >(() => new Map())
  const mergeSessionTabCounts = useMemo(
    () => createShellMergeSessionTabCounts(setSessionTabCounts),
    [],
  )
  // Per-session kNexus-window tab lists (the browser pane's strip and
  // address field), seeded by `session.setActiveSession` and kept live by
  // `browser.sessionTabListChanged`.
  const [sessionTabLists, setSessionTabLists] = useState<
    ReadonlyMap<string, readonly SessionTabEntry[]>
  >(() => new Map())
  const setSessionTabList = useMemo(
    () => createShellSetSessionTabList(setSessionTabLists),
    [],
  )

  // Warm the on-demand panel chunks (settings, right panel, import dialog)
  // once the shell is up and the main thread goes idle. This is the other half
  // of the split in `coldUi.ts`, not an optimization layered on top of it: a
  // lazy boundary whose chunk is first fetched when the user clicks is the
  // regression `Sidebar.tsx` reverted — a visible multi-second Suspense stall.
  // Warming here means the click resolves from the module map instead.
  useEffect(() => prefetchColdUi(), [])


  // Render-commit timing: the ref is written each render and the dep-less layout effect reads
  // it before paint, joined to the current session.switch trace.
  const renderStartRef = useRef(0)
  renderStartRef.current = performance.now()
  // Boot-welcome footer: latest onBootStage reporter (a stable prop, but read
  // via a ref so the long-lived session.list listener in useSessionChannelFeed
  // never captures a stale closure) plus a once-guard so the `sessions` stage
  // fires only on the FIRST session.list, not on every later diff broadcast.
  const onBootStageRef = useRef(onBootStage)
  onBootStageRef.current = onBootStage
  const bootSessionsStageFiredRef = useRef(false)
  useLayoutEffect(() => {
    const tracer = installSessionTracer({ context: 'ui' })
    const ctx = tracer.getCurrentTraceContext()
    // Only record when a session.switch trace is currently active.
    // Idle re-renders (initial mount, prop noise, hot-reload) would
    // otherwise each create their own orphan traceId and flood the
    // overlay's dropdown with junk.
    if (!ctx) return
    const ms = performance.now() - renderStartRef.current
    tracer.event('ui.shell.render.commit', {
      traceId: ctx.traceId,
      parentSpanId: ctx.parentSpanId,
      attrs: { ms: Math.round(ms * 100) / 100, activeSessionId },
    })
  })

  useEffect(() => {
    writeStoredActiveSessionId(activeSessionId)
  }, [activeSessionId])

  // The session views keep the most recently used; the rest go a while after start-up (F-43).
  useEffect(() => scheduleSessionViewPrune(), [])

  useSessionChannelFeed({
    sessionChannel,
    applyRemoteList,
    applyRemoteUpdate,
    applyRemoteRemoval,
    bootSessionsStageFiredRef,
    onBootStageRef,
    sessionRemovalWaitersRef,
    pendingRewindRef,
    ownForkRequestsRef,
    // Declared further down; the closure reads it when a rewind lands, after render.
    handleDeleteThread: sessionId => handleDeleteThread(sessionId),
    ownSideChatForksRef,
    setSideChatSelection,
    openSideChatPaneForRef,
    focusSession,
    forkSendRegistry,
    submitComposerMessageToSessionRef,
    runningSeenSinceDetectRef,
    setSessionActivity,
    setSessionReplies,
    setRunningSessionIds,
    setSummaryNeedsAnswerIds,
    setSubAgentRows,
    setSessionSkillRows,
    agentTurnDiffWaitersRef,
    subAgentTranscriptWaitersRef,
    activeSessionId,
  })

  // The Customize screen (F-35) takes the window like Settings and shows its
  // utility tab in the native tab view; exclusive with Settings.
  const [customizeOpen, setCustomizeOpen] = useState(false)
  const {
    sessionsPageOpen, bulkDeleteIds, requestBulkDelete, closeBulkDelete, archivePickedSessions,
    openSessionsPage, closeSessionsPage, openSessionFromList, openNewSessionFromPage,
    sharingPageOpen, openSharingPage, closeSharingPage, conversationCovered,
  } = useShellSessionsPage({
    handleArchiveThread, activeSessionId, focusSession, openNewSession,
  })

  // Mirror the active session to the HOST (boot + every switch), which seeds
  // the map above. Not sent without `session.setActiveSession`. Paused while
  // Customize owns the tab view; closing it sends again, which brings the
  // session's tab back to the front.
  useActiveSessionOnHost(
    hostBridgeTransport,
    activeSessionId,
    runtimeCapabilities,
    mergeSessionTabCounts,
    setSessionTabList,
    customizeOpen,
  )

  // Live per-session tab-count feed from the host's tab tracker.
  useEffect(() => {
    return subscribeSessionTabsChanged(hostBridgeTransport, event => {
      mergeSessionTabCounts(
        event.sessionId,
        event.nexusTabCount,
        event.totalTabCount,
      )
    })
  }, [hostBridgeTransport, mergeSessionTabCounts])
  // Live per-session tab lists, the same tracker.
  useEffect(() => {
    return subscribeSessionTabListChanged(hostBridgeTransport, event => {
      setSessionTabList(event.sessionId, event.tabs)
    })
  }, [hostBridgeTransport, setSessionTabList])
  // A paired device has no native tab view (F-24): once the desktop allows it, the device reads the
  // session's tabs off the runtime and the browser pane shows pictures of one of them.
  const mayWatchBrowser =
    !runtimeCapabilities.can('ui', 'openSessionTab') && runtimeCapabilities.can('browserView', 'watch')
  const browserViewConfig = useBrowserViewConfig(runtimeConnection, mayWatchBrowser)
  const browserPictures =
    mayWatchBrowser && browserViewConfig?.supported === true && browserViewConfig.enabled
  const feedBrowserViewTabs = useMemo(
    () => createShellFeedBrowserViewTabs(mergeSessionTabCounts, setSessionTabList),
    [mergeSessionTabCounts, setSessionTabList],
  )
  useBrowserViewTabs(runtimeConnection, activeSessionId || null, browserPictures, feedBrowserViewTabs)
  // The tab each session's pane shows on this device; the desktop's own selection is left alone.
  const [pictureTabs, setPictureTabs] = useState<ReadonlyMap<string, number>>(() => new Map())

  // Transcript search anchors its targets at the host home — the runtime's
  // answer over `fsx`, like every other file question the page asks.
  const resolveSearchHomeDir = useMemo(
    () => createShellResolveSearchHomeDir(files),
    [files],
  )

  const createSessionInitPayload = useMemo(
    () => createShellCreateSessionInitPayload(createInitPayload, globalDefaultSelectionRef, defaultSelectionRef, activeSelectionRef, getSessionTemplateType, getSessionProjectRoot, sharedModelCatalogRef, bootSession),
    [
      bootSession,
      createInitPayload,
      getSessionTemplateType,
      getSessionProjectRoot,
    ],
  )

  const {
    activeState,
    sessionStates,
    submitPrompt,
    submitActionMessage,
    continueConversation,
    submitComposerMessage,
    submitPromptToSession,
    submitComposerMessageToSession,
    submitToolResult,
    loadToolCallDetail,
    loadTurnDiffDetail,
    requestTurnDiffHistory,
    loadBundledSkillBody,
    readFileText,
    openFileInWindow,
    listDir,
    startFileSearch,
    statFilePaths,
    writeFileText,
    pickComposerAttachmentFiles,
    setModelSelection,
    setModelSelectionForSession,
    setAutoCompactWindowForSession,
    loadContextPanelForSession,
    setPermissionMode,
    setSkipDangerousMode,
    clearPendingMessage,
    removeInjectMessage,
    resolveToolUseConfirm,
    clearPlanApproval,
    rejectPlanApproval,
    refreshModelCatalog,
    refreshProjectBranch,
    // applyRuntimeSettings was the WebUI-side handler for the legacy
    // C++ pref-observer fan-out (`session.applyAgentConfig` carried
    // maxTurns). Post-Path 2 those keys ride the
    // `agent.changed` broadcast directly to `applyAgentSettingsToAllSessions`,
    // so the shell no longer needs to re-route them. The hook still
    // exposes the method for tests + any future direct caller.
    restartRuntime,
    rebindProjectFolder,
    reapplyLastChoice,
    isSessionInUse: isClientInUse,
    interrupt,
    sessionActionsFor,
    updateSessionMetadata,
    disposeClient,
  } = useMultiSessionClients({
    activeSessionId,
    shutdownSessionIds,
    mountedSessionIds: mountedWithPaneIds,
    createWorkerTransport,
    hostBridgeTransport,
    files,
    createInitPayload: createSessionInitPayload,
    onSessionStateChange: useMemo(
      () => createShellOnSessionStateChange(updateSessionMeta),
      [updateSessionMeta],
    ),
  })
  submitComposerMessageToSessionRef.current = submitComposerMessageToSession
  const applyDefaultToReusedSession = useMemo(
    () => createShellApplyDefaultToReusedSession(globalDefaultSelectionRef, sharedModelCatalogRef, setModelSelectionForSession),
    [setModelSelectionForSession],
  )
  applyDefaultToReusedSessionRef.current = applyDefaultToReusedSession
  sessionInUseRef.current = isClientInUse
  // An empty session a launch reuses takes the type's last choice too (F-9).
  useEffect(() => {
    setLastChoiceReapply(reapplyLastChoice)
    return () => setLastChoiceReapply(null)
  }, [reapplyLastChoice])

  // -- DIAGNOSTIC TRACING (no functional behavior — pure observation) --
  //
  // The boot-splash code that USED to live here didn't reliably
  // suppress the right-panel welcome flash. Each diagnostic event
  // attaches to a single shared `bootDiagnosticTraceId`, so the
  // user can copy ONE trace from the overlay (the one with name
  // prefix `boot.*`) instead of fishing console logs.
  useEffect(() => {
    const tracer = installSessionTracer({ context: 'ui' })
    tracer.event('boot.activeState.change', {
      traceId: getBootDiagnosticTraceId(),
      attrs: {
        sessionId: activeSessionId,
        status: activeState.status,
        snapshotMessageCount: activeState.snapshot?.messageCount ?? null,
        transcriptLength: activeState.transcriptMessages.length,
        pendingPrompt: activeState.pendingPrompt !== null,
      },
    })
    // Boot instrumentation: record the FIRST crossing of each phase boundary for the
    // boot.guestReady.signaled event; later session switches never overwrite it.
    const bootMarks = (globalThis as {
      __nexusBootMarks?: Record<string, number>
    }).__nexusBootMarks ?? {}
    let mutated = false
    if (
      bootMarks.workerSnapshotReadyMs == null &&
      sessionIsAttached(activeState.status) &&
      activeState.snapshot != null
    ) {
      bootMarks.workerSnapshotReadyMs = Date.now()
      mutated = true
      // Real milestone → boot-welcome footer: the active session's worker
      // snapshot (runtime + model catalog + session metadata) has arrived, so
      // the session is "opening" — the transcript load + first assistant-ui
      // paint remain. Guarded by `workerSnapshotReadyMs == null`, so this fires
      // exactly once per page life (not on later session switches).
      // Fire-and-forget.
      onBootStage?.('opening')
    }
    if (
      bootMarks.transcriptMergedMs == null &&
      activeState.snapshot != null &&
      activeState.transcriptMessages.length >=
        activeState.snapshot.messageCount &&
      activeState.snapshot.messageCount > 0
    ) {
      bootMarks.transcriptMergedMs = Date.now()
      mutated = true
      // Real milestone → boot-welcome footer: the transcript is fully merged
      // and assistant-ui is now painting the conversation — the last step
      // before `onGuestFullyReady` dismisses the overlay, so "Almost ready…".
      // Only fires for sessions WITH messages (guarded by `messageCount > 0`);
      // an empty session reaches the interactive moment at snapshot-ready, so
      // its last shown stage is `opening`. Guarded once per page life.
      onBootStage?.('finalizing')
    }
    if (mutated) {
      ;(globalThis as {
        __nexusBootMarks?: Record<string, number>
      }).__nexusBootMarks = bootMarks
    }
  }, [activeState, activeSessionId, onBootStage])

  // -- BOOT-COMPLETE SIGNAL TO PARENT WEBUI --
  // Tell the parent to drop its welcome overlay once the shell is interactive: status ready,
  // a snapshot, and — when messageCount > 0 — the conversation shown in place of the loading
  // skeleton. Fires once per page. The skeleton is read as a state, so a session whose
  // snapshot and transcript arrive together, or whose skeleton never mounts, still counts.
  const threadWelcomeUnmounted = useConversationShown(activeState, activeSessionId)

  // Body-hydration gate: hold the overlay until the first AssistantMessageBody hydrates.
  // Empty threads never fire it; the dispatch gate handles `messageCount === 0`.
  const [bodyHydrated, setBodyHydrated] = useState(false)
  useEffect(() => {
    if (bodyHydrated) return
    const handler = () => setBodyHydrated(true)
    globalThis.addEventListener(
      'nexus:assistantMessageBody:firstHydrated',
      handler as EventListener,
    )
    return () => {
      globalThis.removeEventListener(
        'nexus:assistantMessageBody:firstHydrated',
        handler as EventListener,
      )
    }
  }, [bodyHydrated])

  const activeCatalog = activeState.snapshot?.modelCatalog
  // Display fallback: while a freshly-switched / cold session's `worker.ready`
  // is still in flight (its snapshot is null), show the last-known shared
  // catalog so the topbar picker dropdown + the settings provider list don't
  // flash empty. The model catalog is global (same providers for every
  // session), so the last-known one is always correct to DISPLAY. NB: the
  // submit gate in AssistantUiThread keys on the session's OWN snapshot, not
  // this — it must keep bailing while the snapshot is genuinely absent.
  const displayCatalog = activeCatalog ?? sharedModelCatalog
  const configuredActiveCatalog = useMemo(
    () => createConfiguredModelCatalog(displayCatalog),
    [displayCatalog],
  )
  const scrollRestorePending = useSyncExternalStore(subscribeScrollRestore, isScrollRestorePending)
  useGuestReadySignal({
    activeState,
    threadWelcomeUnmounted,
    bodyHydrated,
    activeSessionId,
    sessions,
    runtimeConnected: isListRead,
    frameSettled: !scrollRestorePending && revealSettled({
      activeSessionId,
      sessions,
      catalog: configuredActiveCatalog,
      selection: activeState.snapshot?.currentSelection,
      catalogLoadEnded: activeState.snapshot?.modelCatalogLoadEnded === true,
      initialized: activeState.snapshot?.initialized === true,
    }),
    onGuestFullyReady,
  })
  // The user's provider order (Settings → Provider connection, drag to
  // reorder), applied for DISPLAY only: the topbar quick picker and the
  // settings pages get the ordered catalog; default adoption and the import
  // icons keep reading `configuredActiveCatalog`, whose `defaultSelection`
  // the worker resolves on the same, unordered basis.
  const [providerOrder, setProviderOrder] = useState<string[]>([])
  const orderedActiveCatalog = useMemo(
    () => orderCatalogProviders(configuredActiveCatalog, providerOrder),
    [configuredActiveCatalog, providerOrder],
  )

  useEffect(() => {
    // Only propagate a POPULATED catalog to the shared/new-session seed. An
    // empty `{providers:[]}` (host mid-init) must never become the seed: a new
    // session shows `initialModelCatalog` until its own read of the catalog
    // lands, so an empty seed would blank that session's picker meanwhile.
    if (!activeCatalog || activeCatalog.providers.length === 0) {
      return
    }

    setSharedModelCatalog(activeCatalog)
  }, [activeCatalog])

  useEffect(() => {
    if (browserDefaultSelection || !configuredActiveCatalog?.defaultSelection) {
      return
    }

    setBrowserDefaultSelection(configuredActiveCatalog.defaultSelection)
  }, [browserDefaultSelection, configuredActiveCatalog])

  useEffect(() => {
    onSubmitPromptReady?.(submitPrompt)
    return () => {
      onSubmitPromptReady?.(null)
    }
  }, [onSubmitPromptReady, submitPrompt])

  // The curated NEXUS_MODEL_CONFIG is published by the RUNTIME, not here
  // (`ManagerBootServices.publishModelCatalogAtBoot`): the host's copy backs
  // `model.catalog`, which every session's selection is validated against, so
  // it cannot depend on a client being allowed to push it.

  // Intercept external http/https anchor clicks (capture phase): a default click would
  // navigate away from the SPA. Opens via the host (`ui.openUrl`, `full`) or this client's
  // own browser — see `externalLinkClicks.ts`.
  useEffect(() => {
    const onDocumentClick = createExternalLinkClickHandler({
      canOpenOnHost: () => runtimeCapabilities.can('ui', 'openUrl'),
      openOnHost: url => openUrl(hostBridgeTransport, url),
      openInClient: openInClientTab,
    })
    document.addEventListener('click', onDocumentClick, { capture: true })
    return () => {
      document.removeEventListener('click', onDocumentClick, { capture: true })
    }
  }, [hostBridgeTransport, runtimeCapabilities])

  // The worker's settings capabilities (providers / features / agent /
  // mcpSettings / plugins / …) ride the runtime connection; `nexusBoot` owns
  // the bridge, this app only publishes it (phase 5b).
  useEffect(() => {
    if (!settingsBridge || !areE2eTestSurfacesEnabled()) return
    // E2E hook: expose the live settings bridge so specs can drive worker
    // capabilities (agent/mcpSettings/features/…) directly — the React analog
    // of the deleted Lit settings elements' internal methods the "live-flip"
    // specs reached into. Call as `bridge.request({namespace:'nexus',
    // capability, action}, payload)`. Published only when the e2e test surfaces are open.
    ;(globalThis as unknown as { __NEXUS_SETTINGS_BRIDGE_E2E__?: unknown })
      .__NEXUS_SETTINGS_BRIDGE_E2E__ = settingsBridge
    return () => {
      ;(globalThis as unknown as { __NEXUS_SETTINGS_BRIDGE_E2E__?: unknown })
        .__NEXUS_SETTINGS_BRIDGE_E2E__ = undefined
    }
  }, [settingsBridge])

  // Session import: probe once per bridge for agent products whose
  // transcripts live on this machine (Claude Code first). A detected source
  // mounts its topbar button; none detected → no button, no dialog. Not
  // probed without `sessionImport.detect`.
  const importSources = useDetectedImportSources(settingsBridge, runtimeCapabilities)
  const [importDialogSource, setImportDialogSource] =
    useState<ImportSource | null>(null)
  // The dialog is a cold chunk: its mount latches on the first open (never at boot) and
  // stays, so it animates out and keeps its tab state. Latched during render.
  const [importDialogMounted, setImportDialogMounted] = useState(false)
  if (importDialogSource !== null && !importDialogMounted) {
    setImportDialogMounted(true)
  }
  const topbarImportSources = useMemo(
    () => topbarImportEntries(configuredActiveCatalog, importSources),
    [importSources, configuredActiveCatalog],
  )

  // Open the settings UI in-app (React `settingsSection` state). `null` = conversation visible.
  const [settingsSection, setSettingsSection] =
    useState<SettingsSectionId | null>(null)

  const {
    sessionLayoutsStore, sessionLayouts, setPaneSessionUi, activeSessionIdRef, settingsOpenRef,
    activeNexusTabCount, activeSessionTabs, sessionTabCountsRef, modPaneCountsRef, modCellWidth,
    modRowWidth, modRowCells, modPanesDocked, readPaneRecord, cliSessions, activeCliSession,
    activeCli, activeCliRef, activePaneRecord, paneLayout, openPanes, paneMaximized, sideVisible,
    rightPanelDiffTarget, rightPanelSkillTarget, rightPanelFileReveal, focusedPaneRef,
    lastClosedPaneRef, rowWidthForRef, updatePaneRecord, focusPane, openSidePane,
  } = useShellPaneLayout({
    activeSessionId, getSessionTemplateType, sessions, sidebarCollapsed, presentRightPanel,
    sessionAreaWidth, sidebarWidth, sessionTabCounts, sessionTabLists, browserPictures,
    pictureTabs, settingsSection, activeOpenFailed: sessionOpenFailed(activeState),
  })
  const {
    handleOpenApp, handleAppSignIn, appPressPort,
  } = useShellApps({
    runtimeConnection, t, runtimeCapabilities, sessions, focusSession: openSessionFromList, openNewSession,
    openSidePane,
  })
  openSideChatPaneForRef.current = (parentId: string) => openSidePane('sidechat', { sessionId: parentId })
  const {
    modsPaneDismissed, setModsPaneDismissedFor, closePaneFor, openBrowserTab, activateBrowserTab,
    closeBrowserTab, navigateBrowserTab, showPictureTab, togglePane, handleResetLayout,
    commitPaneResize, commitPaneMove, updatePaneUi,
  } = useShellPaneActions({
    hostBridgeTransport, activeSessionId, setBackgroundTaskFocusSessionId, presentRightPanel,
    sessionTabCounts, setPictureTabs, sessionLayoutsStore, setPaneSessionUi, activeSessionIdRef,
    sessionTabCountsRef, readPaneRecord, activeCliRef, focusedPaneRef, lastClosedPaneRef,
    updatePaneRecord, focusPane, openSidePane,
  })

  const {
    dirtyFilePaths, handleFileDirtyChange, shellFilePathContextValue, openFile,
    openTerminalInPanel, openFileFromTree, openFileTabInWindow, filesTreeRoots,
    handleActivateFileTab, handleCloseFileTab, handleCloseFileTabs, composerInsert,
    attachPathToComposer, openDiffInPanel, dismissDiffTarget, openSkillInPanel,
    shellRightPanelContentValue,
  } = useShellFilePanels({
    runtimeCapabilities, statFilePaths, activeState, openFileInWindow, activeSessionIdRef,
    updatePaneRecord, openSidePane, updatePaneUi,
  })


  const {
    activeSessionSubAgentRows, subAgentRowsForSession, handleStopBackgroundTask,
    activeLoadedSkills, handleSelectSkill, handleOpenBackgroundTasks, backgroundTaskListRequest,
    setBackgroundTaskListRequest, handleOpenBackgroundTasksList,
  } = useShellTaskPanes({
    sessionChannel, handleStopSubAgent, activeSessionId, subAgentRows,
    setBackgroundTaskFocusSessionId, sessionSkillRows, submitPromptToSession, activeState,
    openPanes, openSidePane, openSkillInPanel,
  })

  // `$.ui.view` (F-25): a teammate's transcript is its own session; a
  // subagent's is its Tasks detail, expanded over the conversation. Going
  // back restores that session's panes as they were before.
  const panesBeforeAgentView = useRef(
    new Map<string, { hadTasks: boolean; maximized: SidePaneKind | null }>(),
  )
  useModAgentView(runtimeConnection, activeSessionId ?? undefined, {
    focusSession,
    showSubagent: taskId => {
      const sessionId = activeSessionIdRef.current
      if (sessionId && !panesBeforeAgentView.current.has(sessionId)) {
        const record = readPaneRecord(sessionId)
        panesBeforeAgentView.current.set(sessionId, {
          hadTasks: hasPane(record.layout, 'tasks'),
          maximized: record.maximized,
        })
      }
      handleOpenBackgroundTasks(taskId)
      updatePaneRecord(r => setMaximized(r, 'tasks'))
    },
    returnToSubagent: taskId => {
      const sessionId = activeSessionIdRef.current
      if (sessionId && readPaneRecord(sessionId).maximized === 'tasks') {
        setBackgroundTaskFocusSessionId(taskId)
      }
    },
    leaveSubagent: () => {
      const sessionId = activeSessionIdRef.current
      const before = sessionId ? panesBeforeAgentView.current.get(sessionId) : undefined
      if (sessionId) panesBeforeAgentView.current.delete(sessionId)
      setBackgroundTaskFocusSessionId(null)
      setBackgroundTaskListRequest(n => n + 1)
      if (!before) {
        updatePaneRecord(r => setMaximized(r, null))
        return
      }
      updatePaneRecord(r => {
        const restored = before.hadTasks ? r : closePane(r, 'tasks')
        return setMaximized(restored, before.maximized)
      })
    },
  })
  // The drawer consumed the focus id (detail opened) — clear it so a later
  // summary broadcast can't re-open the detail after the user navigates back,
  // and so a repeat jump to the SAME task re-triggers (null → id transition).
  const handleTaskFocusConsumed = useMemo(
    () => createShellHandleTaskFocusConsumed(setBackgroundTaskFocusSessionId),
    [],
  )

  const {
    activePlanEntry, agentOpenRightPanelRef,
  } = useShellPlanPane({
    activeSessionId, presentRightPanel, activeState, updatePaneRecord, openSidePane,
  })
  // A session's A2UI host opens its pane on a new surface and closes it when
  // the last surface is deleted (F-1); a background session's record changes
  // without taking the foreground. A person's card press in the shown session
  // opens it the way a pane toggle does.
  const handleA2uiPaneRequest = useMemo(
    () => createShellA2uiPaneRequest(openSidePane, updatePaneRecord),
    [openSidePane, updatePaneRecord],
  )
  useEffect(() => onA2uiPaneRequest(handleA2uiPaneRequest), [handleA2uiPaneRequest])
  useLayoutEffect(() => {
    setA2uiShownSession(activeSessionId || null)
    return () => setA2uiShownSession(null)
  }, [activeSessionId])
  // Declared after the plan auto-open, so a switch keeps the float that
  // effect just opened for the session switched to.
  useEffect(() => {
    presentRightPanel({ type: 'sessionSwitch', sessionId: activeSessionId })
  }, [activeSessionId])

  // Whenever no browser pane can be on screen (the active session's tree has
  // none, or Settings covers the area), push an explicit hide to the native
  // main-contents-view: the placeholder's own unmount covers most paths, this
  // covers a session switch to a tree that never mounts one. The dedupe in
  // postMainContentsLayout makes overlaps free.
  const browserPaneShown = openPanes.includes('browser') && settingsSection === null
  useEffect(() => {
    if (!browserPaneShown) {
      postMainContentsLayout(shellChannelRef.current, { visible: false })
    }
  }, [browserPaneShown])

  const {
    shellLayout, sidebarHidden, sessionCardPrefs, sessionCardsFit, sessionCardsDocked,
    sessionCardsPopoverOpen, handleToggleSessionCards, closeSessionCardsPopover, sidebarRail,
    railPeekClosing,
  } = useShellLayoutFrame({
    activeSessionId, sidebarCollapsed, setSidebarPeek, sidebarPeek, sidebarHiddenRef,
    sidebarRailRef, rightPanelPresence, presentRightPanel, sessionAreaWidth, sidebarWidth,
    sessionLayouts, paneLayout, openPanes, paneMaximized, sideVisible, rowWidthForRef,
    updatePaneRecord, agentOpenRightPanelRef,
  })

  // The model picker's provider gear: Settings → Models, on that provider's
  // editor. `seq` makes a repeat request for the same provider land again;
  // any other way into Settings, and closing it, drops the request — a
  // remounted Models page must not replay it.
  const [providerSettingsRequest, setProviderSettingsRequest] = useState<{
    providerId: string
    seq: number
  } | null>(null)

  // A mod's icon above the prompt → Plugins & Mods, scrolled to that
  // plugin's row, which flashes. Same `seq` shape as the provider request;
  // any other way into or around Settings, and closing it, drops it.
  const [pluginSettingsRequest, setPluginSettingsRequest] = useState<{
    plugin: string
    seq: number
  } | null>(null)
  // Manage on an installed connector in Customize → MCP, scrolled to that
  // server's row, which flashes; dropped like the plugin request.
  const [mcpSettingsRequest, setMcpSettingsRequest] = useState<{
    server: string
    seq: number
  } | null>(null)
  const handleOpenPluginSettings = useMemo(
    () => createShellHandleOpenPluginSettings(setProviderSettingsRequest, setMcpSettingsRequest, setPluginSettingsRequest, setSettingsSection),
    [],
  )
  const handleOpenMcpServerSettings = useMemo(
    () => createShellHandleOpenMcpServerSettings(setProviderSettingsRequest, setPluginSettingsRequest, setMcpSettingsRequest, setSettingsSection),
    [],
  )

  const {
    shellModUi, handleCloseModTab,
  } = useShellModPanes({
    runtimeConnection, runtimeCapabilities, activeSessionId, sessionLayoutsStore, modPaneCountsRef,
    modCellWidth, modRowWidth, modRowCells, modPanesDocked, readPaneRecord, paneLayout,
    paneMaximized, openSidePane, modsPaneDismissed, setModsPaneDismissedFor,
    handleOpenPluginSettings,
  })
  useShellPaneShortcuts({
    activeSessionIdRef, settingsOpenRef, readPaneRecord, activeCliRef, focusedPaneRef,
    lastClosedPaneRef, updatePaneRecord, openSidePane, closePaneFor, togglePane,
  })
  const {
    handleSettingsNavigate, handleOpenNexusSettings, handleOpenCustomize, handleCloseCustomize,
    marketplaceAddRequest, customizeThemesRequest, themeTarget, themeStanding, themeModUi,
    shellTheme, interceptComposerText, adoptDefaultAfterSettingsRef, closeSettings,
    providerAppOpener, handleOpenProviderSettings, handleDragRegionsChange,
  } = useShellSettingsScreens({
    remoteHost, runtimeConnection, settingsBridge, hostBridgeTransport, t, runtimeCapabilities,
    sessions, activeSessionId, runningSessionIds, setCustomizeOpen, customizeOpen,
    orderedActiveCatalog, setSettingsSection, settingsSection, handleOpenApp, handleAppSignIn,
    appPressPort, setProviderSettingsRequest, setPluginSettingsRequest, setMcpSettingsRequest,
    shellModUi,
  })

  const {
    handleTopbarSelectModel, handleSessionSelectModel, handleSetAutoCompactWindow,
    modelPickerOpenToken, handleAdoptDefaultSelection, handleUseDefaultModel, handleChooseModel, topbarSelection, routeMember,
  } = useShellModelSelection({
    hostBridgeTransport, settingsBridge, runtimeCapabilities, terminalConnection,
    setBrowserDefaultSelection, globalDefaultSelectionRef, globalDefaultMirror,
    pickGlobalDefaultSelection, activeSelectionRef, topbarShownSelectionRef, sessions,
    activeSessionId, setModelSelection, setModelSelectionForSession,
    setAutoCompactWindowForSession, activeState, refreshModelCatalog, refreshProjectBranch,
    configuredActiveCatalog, setProviderOrder, adoptDefaultAfterSettingsRef, closeSettings,
  })

  const {
    needsAnswerSessionIds, needsInputAskKeys, allSessionItems, modContributions, hiddenIds,
    shownAppType, modelsLandingRequest, sessionItems, tabSessionItems,
  } = useShellSessionItems({
    runtimeConnection, connectionState, sessions, activeSessionId, runningSessionIds,
    summaryNeedsAnswerIds, sessionActivity, sessionReplies, sessionsWithPendingQuestions,
    customizeOpen, conversationCovered, sessionStates, settingsSection, setSettingsSection,
    activePaneRecord, updatePaneRecord, handleOpenApp, setProviderSettingsRequest,
  })
  const {
    activeSideChats, sideChatPaneAttention, canAddSideChat, handleSelectSideChat,
    handleAddSideChat, handleStartSideChat, handleDetachSideChat, handleArchiveSideChat,
  } = useShellSideChats({
    sessionChannelRef, handleArchiveThread, activeSessionId, sessions, forkSession,
    setShownSideChatId, sideChatSelection, setSideChatSelection, sessionStates, activeSessionIdRef,
    openPanes, allSessionItems,
  })
  const sessionTabs = useMemo(
    // The strip names what the window shows, and a page over the conversation is no session.
    () => (conversationCovered ? [] : deriveSessionTabs(tabSessionItems, activeSessionId)),
    [conversationCovered, tabSessionItems, activeSessionId],
  )
  // While a teammate is on screen, highlight its LEAD's row in the sidebar
  // (teammates are filtered out of sessionItems, so no row matches the raw
  // activeSessionId). Read the unfiltered allSessionItems for the lookup.
  const sidebarActiveId = useMemo(
    () => sidebarActiveSessionId(allSessionItems, activeSessionId),
    [allSessionItems, activeSessionId],
  )

  // Move off a boot session this channel hides, once the list is in. Not once-only: the
  // first `session.list` lands before its rows reach `sessions`.
  useEffect(() => {
    if (!bootSessionsStageFiredRef.current) return
    if (!hiddenIds.has(activeSessionId)) return
    const next = pickVisibleSession(sessions, hiddenIds)
    if (next) focusSession(next.sessionId)
    else openNewSession()
  }, [hiddenIds, activeSessionId, sessions, focusSession, openNewSession])

  const { attentionQueue, windowFocused, handleAttentionSelect, attentionSessions } = useSessionAttention({
    sessions,
    runningSeenSinceDetectRef,
    runningSessionIds,
    allSessionItems,
    t,
    needsAnswerSessionIds,
    hiddenIds,
    needsInputAskKeys,
    activeSessionId,
    hostBridgeTransport,
    focusSession,
  })

  // Sidebar rows also mark sessions that ended their turn on a plain-text question.
  const sidebarSessionItems = useMemo(
    () => withAskedInText(sessionItems, attentionQueue),
    [sessionItems, attentionQueue],
  )

  // The shown session's app title names its A2UI pane; other sessions keep the pane's own name.
  const locale = useLocale()
  const shownTemplateType = activeSessionId ? attentionSessions.templateTypes.get(activeSessionId) : undefined
  const shownAppTitle = useMemo(
    () => appPaneTitle(modContributions?.apps, shownTemplateType, locale),
    [shownTemplateType, modContributions, locale],
  )
  const sidePaneName = (kind: SidePaneKind): string =>
    (kind === 'a2ui' ? shownAppTitle : null) ?? t(PANE_LABEL_KEY[kind])

  // The transcript's teammate cards — a peer's message, and the `Agent` call
  // that spawned it — jump to that teammate's session. They sit deep inside
  // assistant-ui's message tree with no path back to the shell, so they post
  // the request to a module store and it is resolved HERE, where the session
  // list is: by id for a spawn card, by member name (within this lead's own
  // family) for a message card. An unresolvable name means the teammate is
  // gone; the click is dropped rather than reported.
  useEffect(
    () =>
      subscribeTeammateJump(request => {
        const target = resolveTeammateJumpTarget(
          allSessionItems,
          activeSessionId,
          request,
        )
        if (target && target !== activeSessionId) focusSession(target)
      }),
    [allSessionItems, activeSessionId, focusSession],
  )

  // --- Global transcript search (Ctrl+K + the topbar control) --------------
  // Gated on the host advertising the `search` bridge capability AND on the
  // grant holding `search.queryTranscripts` (useTranscriptSearchGate).
  // Ctrl+K stands down over a CLI session so the key reaches its terminal.
  const transcriptSearch = useTranscriptSearchGate(
    searchCapable ?? false,
    runtimeCapabilities,
    !activeCli,
  )

  // The ONE search gesture that moves the user, in two forms: a HIT arms
  // a jump to its message, then switches; a TITLE-only row has no hits,
  // so it just switches (`target` absent) — and drops any jump still
  // armed for that session by an earlier hit whose reveal never ran (the
  // user switched away while the transcript was loading), or the plain
  // open would land on that stale message. Opening a session's result
  // LIST does neither.
  const handleSearchOpenSession = useMemo(
    () => createShellHandleSearchOpenSession(activeSessionId, focusSession, closeSessionsPage),
    [focusSession, activeSessionId, closeSessionsPage],
  )
  const handleSearchJump = useMemo(
    () => createShellHandleSearchJump(handleSearchOpenSession),
    [handleSearchOpenSession],
  )

  const {
    sessionItemsRef, handleCopyTranscriptPath, handleDeleteThread, handleComposerEdit,
    handleForkThread, getSessionMessageCallbacks,
  } = useShellThreadActions({
    hostBridgeTransport, forkSendRegistry, handleRewindFromMessage, sessions, deleteSession,
    updateSessionMeta, forkSession, setMountedSessionIds, sidebarRailRef, resolveSearchHomeDir,
    disposeClient, updateSessionMetadata, sessionLayoutsStore, setPaneSessionUi, sessionItems,
    handleStartSideChat,
  })

  const {
    handleSelectProjectFolder, handleOpenProjectFolder, addedProjectPaths, addedProjectOrder,
    projectDeleteTarget, setProjectDeleteTarget, sessionDeleteTarget, setSessionDeleteTarget,
    requestSessionDelete, deleteAndAwaitRemoval, handleLaunchInProject, handleAddProject,
    cliLaunchType, setCliLaunchType, handleLaunchThread, launchCliIn, pickCliFolder,
    handleCopyProjectPath, handleRevealProjectFolder, pickHostFolder, handleChatInstead,
  } = useShellProjectActions({
    hostBridgeTransport, runtimeCapabilities, sessionRemovalWaitersRef, getSessionTemplateType,
    openNewSession, rebindProjectFolder, updateSessionMeta, updateSessionMetadata, sessionItemsRef,
    handleDeleteThread,
  })

  // Resolve the persisted draft for each mounted thread up-front so the
  // map below stays cheap. `sessions` is the merged local+remote list;
  // entries hydrated from localStorage at boot already carry their
  // saved `composerDraft`, so this lookup works on the very first
  // render before any worker traffic.
  const sessionDraftBySessionId = useMemo(() => {
    const map = new Map<string, string>()
    for (const session of sessions) {
      if (session.composerDraft) {
        map.set(session.sessionId, session.composerDraft)
      }
    }
    return map
  }, [sessions])

  const handleOpenSettings = useMemo(
    () => createShellHandleOpenSettings(setSettingsSection),
    [],
  )

  const settingsHostActions = useMemo(
    () => createShellSettingsHostActions(hostBridgeTransport),
    [hostBridgeTransport],
  );

  // A web link in a terminal's output opens like any external link: through
  // the host when the grant allows, else in this client's own browser (F-31).
  const openTerminalLink = useMemo(
    () => createShellOpenTerminalLink(runtimeCapabilities, hostBridgeTransport),
    [runtimeCapabilities, hostBridgeTransport],
  )

  // One session's conversation, in the chat slot or the Side chats pane (F-36).
  const sessionThreadInputs: ShellSessionThreadInputs = {
    activeSessionId, voiceCallSession, sessionActionsFor, sessionStates, activeState,
    getSessionMessageCallbacks, cliSessions, runtimeConnection, openTerminalLink, t,
    shutdownSessionIds, submitPrompt, submitActionMessage, continueConversation,
    submitComposerMessage, pickComposerAttachmentFiles, submitToolResult,
    loadToolCallDetail, loadTurnDiffDetail, interrupt, setPermissionMode,
    setSkipDangerousMode, clearPendingMessage, removeInjectMessage, resolveToolUseConfirm,
    clearPlanApproval, rejectPlanApproval, sessionItems, handleArchiveThread, handleOpenBackgroundTasks, subAgentRowsForSession,
    handleStopBackgroundTask, handleOpenBackgroundTasksList, openSidePane, openFile,
    openTerminalInPanel, statFilePaths, openDiffInPanel, openSkillInPanel, focusSession,
    retitleSession, handlePendingQuestionsChange, openNewSession,
    handleOpenSettings, handleOpenPluginSettings, modPanesDocked, sessionCardsDocked,
    sessionCardsFit, sessionCardsPopoverOpen, closeSessionCardsPopover,
    handleAdoptDefaultSelection, handleChooseModel, handleSessionSelectModel,
    globalDefaultSelection, handleUseDefaultModel,
    handleSetAutoCompactWindow, loadContextPanelForSession, pickFolder: pickHostFolder, handleSelectProjectFolder, handleOpenProjectFolder,
    handleChatInstead, handleRevealProjectFolder, sessionDraftBySessionId, composerInsert, handleComposerEdit,
    interceptComposerText,
  }
  const renderSessionThread = (sessionId: string, inPane: boolean): ReactNode =>
    renderShellSessionThread(sessionThreadInputs, sessionId, inPane)
  // One pane's frame and body (F-9).
  const sidePaneInputs: ShellSidePaneInputs = {
    sidePaneName, paneMaximized, updatePaneRecord, closePaneFor, focusPane, settingsSection,
    customizeOpen, conversationCovered, shellRightPanelContentValue, shellFilePathContextValue, shellModUi,
    handleCloseModTab, activeSideChats, shownSideChatId, handleSelectSideChat, canAddSideChat,
    handleAddSideChat, handleDetachSideChat, handleArchiveSideChat, activeSessionId,
    renderSessionThread, runtimeConnection, openTerminalLink, activePaneRecord,
    handleActivateFileTab, handleCloseFileTab, handleCloseFileTabs, attachPathToComposer,
    runtimeCapabilities, handleRevealProjectFolder, dirtyFilePaths, handleFileDirtyChange,
    rightPanelFileReveal, readFileText, writeFileText, runningSessionIds, openFileFromTree,
    openFileTabInWindow, listDir, startFileSearch, filesTreeRoots, activeSessionTabs,
    activateBrowserTab: browserPictures ? showPictureTab : activateBrowserTab,
    closeBrowserTab, activeNexusTabCount, t, navigateBrowserTab,
    browserPictures: browserPictures ? { open: runtimeConnection } : null,
    shellChannel, openBrowserTab, activePlanEntry, activeSessionSubAgentRows,
    backgroundTaskFocusSessionId, backgroundTaskListRequest, handleTaskFocusConsumed,
    handleStopBackgroundTask, handleResumeSubAgent, handleLoadSubAgentTranscript,
    rightPanelDiffTarget, rightPanelSkillTarget, activeLoadedSkills, handleSelectSkill,
    loadToolCallDetail, loadBundledSkillBody, activeState, loadTurnDiffDetail,
    requestTurnDiffHistory, loadAgentTurnDiffDetail, openFile, dismissDiffTarget,
  }
  const renderSidePane = (kind: SidePaneKind): ReactNode => renderShellSidePane(sidePaneInputs, kind)

  const sharingSource = useShellModelSharing({
    conn: terminalConnection, remoteClient: remoteHost !== undefined, shown: sharingPageOpen,
    openPage: openSharingPage, closePage: closeSharingPage,
    settingsOpen: settingsSection !== null, closeSettings, customizeOpen, closeCustomize: handleCloseCustomize,
  })

  // The session a voice conversation is in, or is to start in (F-24), over whatever is on screen.
  const openVoiceSession = (id: string): void => {
    if (settingsSection) closeSettings()
    handleCloseCustomize()
    // A side chat is shown in its pane, beside the session on screen.
    if (id === shownSideChatId) closeSessionsPage()
    else openSessionFromList(id)
  }
  useAppWindowLaunch(
    runtimeConnection,
    remoteHost !== undefined && isOwnComputerPage() && runtimeCapabilities.can('remote', 'takeAppLaunch'),
    openVoiceSession,
  )

  return (
    // Both providers are no-ops on the desktop (F-24): a `full`
    // grant answers every `can()` true, and a MessagePort connection is
    // `ready` for its whole life.
    <RuntimeCapabilitiesContext.Provider value={runtimeCapabilities}>
    <ShellSandboxProvider runtimeConnection={runtimeConnection}>
    <ShellGuardUnguardedProvider runtimeConnection={runtimeConnection}>
    <RuntimeReadyContext.Provider value={isRuntimeReady(connectionState)}>
    <SessionStatusChannelContext.Provider value={sessionStatusChannel ?? null}>
    <SettingsBridgeContext.Provider value={settingsBridge ?? null}>
    <RemoteClientPageContext.Provider value={remoteHost !== undefined}>
    <>
    <SettingsHostActionsContext.Provider value={settingsHostActions}>
    <SettingsSessionContext.Provider value={activeSessionId ?? null}>
    <ModelSharingContext.Provider value={sharingSource}>
    <AccountProvider
      conn={terminalConnection}
      remoteClient={remoteHost !== undefined}
      openSettings={handleOpenNexusSettings}
      openApp={handleOpenApp}
    >
    {sharingSource?.arrival ? <InviteTroubleDialog arrival={sharingSource.arrival} /> : null}
    {sharingSource?.adding && (sharingSource.adding.open || sharingSource.arrival?.invite) ? (
      <Suspense fallback={null}>
        <SharedInviteDialog
          conn={sharingSource.conn}
          arrived={sharingSource.arrival?.invite ?? null}
          catalog={displayCatalog}
          onClose={sharingSource.adding.end} onAccepted={sharingSource.adding.leavePage}
        />
      </Suspense>
    ) : null}
    <ShellThemeProviders shellTheme={shellTheme}>
    <main
      data-mod-shell=""
      className={shellTheme.look.className || undefined}
      {...shellTheme.look.attributes}
      style={{
        ...shellTheme.look.style,
        // NO fixed min-height: a floor taller than the panel is clipped by `#app`'s overflow,
        // cutting off the composer.
        minHeight: 0,
        height: '100%',
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
      }}
    >
      <ShellBackdrop shellTheme={shellTheme} modUi={themeModUi} sessionId={activeSessionId} />
      <NexusTopBar
        // Settings takes the whole window: its header replaces the topbar as
        // the drag surface and caption reserve.
        hidden={settingsSection !== null || customizeOpen}
        sessionTabs={sessionTabs}
        activeSessionId={activeSessionId}
        // Switching tab IS switching session — that is the whole feature.
        onSelectSessionTab={openSessionFromList}
        catalog={orderedActiveCatalog}
        selection={topbarSelection}
        defaultSelection={globalDefaultSelection ?? browserDefaultSelection}
        onSelectModel={handleTopbarSelectModel}
        sessionKindLabel={activeCliSession ? getTemplateTitle(activeCliSession.type) : undefined}
        modelPickerOpenToken={modelPickerOpenToken}
        routeMember={routeMember}
        onOpenSettings={handleOpenNexusSettings}
        onOpenProviderSettings={handleOpenProviderSettings}
        onPressPluginItem={runtimeConnection ? handlePressPluginItem : undefined}
        onOpenApp={runtimeConnection ? handleOpenApp : undefined}
        onAppSignIn={runtimeConnection && runtimeCapabilities.can('mcpAuth', 'signIn') ? handleAppSignIn : undefined}
        appPress={runtimeConnection && runtimeCapabilities.can('mods', 'appPress') ? appPressPort : undefined}
        shownAppType={shownAppType}
        sidebarCollapsed={sidebarCollapsed || sidebarHidden}
        onToggleSidebar={handleToggleSidebar}
        searchSlot={
          transcriptSearch.enabled ? (
            <TopbarSearch
              transport={hostBridgeTransport}
              resolveHomeDir={resolveSearchHomeDir}
              sessions={sessionItems}
              activeSessionId={activeSessionId}
              onJumpToMatch={handleSearchJump}
              onOpenSession={handleSearchOpenSession}
              openToken={transcriptSearch.openToken}
            />
          ) : undefined
        }
        onDragRegionsChange={handleDragRegionsChange}
        openPanes={openPanes}
        hasModPanes={modPanesDocked && shellModUi.panes.length > 0}
        terminalAvailable={terminalsState?.available ?? true}
        browserPictures={browserPictures && activeNexusTabCount > 0}
        onTogglePane={togglePane}
        paneAttention={sideChatPaneAttention}
        paneKinds={activeCli ? CLI_SESSION_PANES : undefined}
        sessionOverview={
          activeCli
            ? undefined
            : {
                shown:
                  paneMaximized === null &&
                  (sessionCardsFit ? sessionCardPrefs.shown : sessionCardsPopoverOpen),
                onToggle: handleToggleSessionCards,
              }
        }
        onResetLayout={handleResetLayout}
        backgroundTaskCount={countRunning(activeSessionSubAgentRows)}
        importSources={topbarImportSources}
        onOpenImport={setImportDialogSource}
        // Customize shows this window's native tab view: never on a remote client page.
        onOpenCustomize={remoteHost !== undefined ? undefined : handleOpenCustomize}
        remoteDeviceCount={remoteDeviceCount}
        remoteConnect={remoteConnect}
        remoteHost={remoteHost}
        onRemoteLogOut={onRemoteLogOut}
      />
      {/* The wire to the runtime is down (remote only): one
          overlay over the whole shell, with the countdown to the next try
          and a button to try now. Nothing at all while `ready`, which is
          every desktop moment. */}
      <RemoteOfflineOverlay
        state={connectionState}
        onReconnectNow={handleReconnectNow}
      />
      {/* Remote only (page identity, like the host indicator): how to open
          this page as an app. Nothing once installed or dismissed. */}
      {remoteHost ? <RemoteInstallTip /> : null}
      {/*
        Between the topbar and the session area, in the same flex column, so a
        waiting session pushes the conversation down instead of covering it.
        Renders nothing while the queue is empty, and nothing while the window
        is not the user's active surface: an event raised then was delivered
        as the OS toast and waits in the queue for the user's return.
      */}
      <SessionAttentionBar
        events={attentionQueue}
        windowFocused={windowFocused}
        onSelect={handleAttentionSelect}
      />
      {importDialogMounted ? (
        <Suspense fallback={null}>
          <ImportDialog
            source={importDialogSource}
            open={importDialogSource !== null}
            onOpenChange={(next) => {
              if (!next) setImportDialogSource(null)
            }}
            onOpenSession={(sessionId) => {
              setImportDialogSource(null)
              handleSearchOpenSession(sessionId)
            }}
          />
        </Suspense>
      ) : null}
      {customizeOpen ? (
        <Suspense fallback={null}>
          <CustomizeScreen
            runtimeConnection={runtimeConnection}
            shell={shellChannel ?? null}
            onClose={handleCloseCustomize}
            onOpenSettings={handleOpenNexusSettings}
            onOpenPluginSettings={handleOpenPluginSettings}
            onOpenMcpServerSettings={handleOpenMcpServerSettings}
            onDragRegionsChange={handleDragRegionsChange}
            marketplaceAddRequest={marketplaceAddRequest}
            themesRequest={customizeThemesRequest}
            themeTarget={themeTarget}
            themeStanding={themeStanding}
          />
        </Suspense>
      ) : null}
      {/* The voice conversation of a session not on screen (F-24), over every screen. */}
      <VoiceCallBar
        titleOf={id => allSessionItems.find(item => item.sessionId === id)?.title}
        isCovered={id => paneMaximized !== null && shellLayout.panel !== 'none' && (id !== shownSideChatId || paneMaximized !== 'sidechat')}
        onOpenSession={openVoiceSession}
        onUncover={() => updatePaneRecord(r => setMaximized(r, null))}
      />
      {/* Theme switches (F-25): over every screen, Customize and Settings included. */}
      <ThemeSwitchPanel runtimeConnection={runtimeConnection} />
      {/* A key a router's settings app asked for: the platform's own dialog, over every screen. */}
      <ProviderKeyRequestHost />
      <ProviderSignInHost />
      {/* Settings is an overlay SIBLING: the session area stays mounted (`display:none`), so
          mounted threads keep their UI state and attention acknowledgements. */}
      {settingsSection ? (
        <Suspense fallback={null}>
        <ProviderAppOpenerContext.Provider value={providerAppOpener}>
        <SettingsScreen
          section={settingsSection}
          onNavigate={handleSettingsNavigate}
          onClose={closeSettings}
          catalog={orderedActiveCatalog}
          transport={hostBridgeTransport}
          openProviderRequest={providerSettingsRequest}
          modelsLandingRequest={modelsLandingRequest}
          revealPluginRequest={pluginSettingsRequest}
          revealMcpServerRequest={mcpSettingsRequest}
          // Remote access reads `remote/state` and calls `remote.*` over
          // the page's one connection — never the host bridge directly (P-3).
          runtimeConnection={runtimeConnection}
          // F-24: Remote access manages the DESKTOP's listener — never shown
          // on a remote client page, whatever its grant.
          remoteClient={remoteHost !== undefined}
          onDragRegionsChange={handleDragRegionsChange}
          // OAuth sign-in (e.g. ChatGPT Pro) connects on the C++ broker without
          // firing `providers.changed`, so refresh the catalog directly on
          // success — otherwise the quick model picker misses the new provider
          // until the next window focus/visibility event.
          onProviderConnected={() => {
            void refreshModelCatalog()
          }}
        />
        </ProviderAppOpenerContext.Provider>
        </Suspense>
      ) : null}
      {
      /* Full-bleed below the topbar: no radius and no outer border. */
      // Hidden is not gone: keyboard listeners stay live under Settings, so the area's
      // visibility is published as one flag, `SessionAreaVisibleContext`.
      <SessionAreaVisibleContext.Provider value={!settingsSection && !customizeOpen}>
      <div
        ref={sessionAreaRef}
        data-testid="nexus-session-area"
        data-sidebar-form={shellLayout.sidebar}
        className="relative flex min-h-0 w-full flex-1 overflow-hidden bg-background"
        // See the overlay note above: hidden — never unmounted — while settings
        // is open, so the mounted threads keep their pending-question and
        // attention state across an open→close.
        style={settingsSection || customizeOpen ? { display: 'none' } : undefined}
      >
        {/*
          Sidebar lives once at shell scope (lifted out of
          AssistantUiThread). It receives `sessionItems` (stable
          across switches — no `isActive` baked in) plus the
          separate `activeSessionId`, and computes per-item
          highlighting internally. Renders once per shell-render,
          regardless of how many thread trees are in the LRU.
        */}
        <SidebarPeek
          hidden={sidebarHidden}
          railWidth={sidebarRail ? SIDEBAR_RAIL_WIDTH_PX : undefined}
          open={sidebarPeek}
          onOpenChange={setSidebarPeek}
          activeSessionId={activeSessionId}
        >
        <Sidebar
          title="Conversation"
          sessionId={activeSessionId}
          // While a page covers the conversation, no row is the one on screen: every
          // row is clickable and opens its session.
          activeSessionId={conversationCovered ? '' : sidebarActiveId}
          collapsed={sidebarRail && !sidebarPeek}
          sessions={sidebarSessionItems}
          onNewThread={openNewSessionFromPage}
          onLaunchThread={handleLaunchThread}
          installedClis={terminalsState?.clis ?? NO_CLIS}
          onSwitchThread={openSessionFromList}
          onViewAll={openSessionsPage}
          onDeleteThread={requestSessionDelete}
          onRenameThread={retitleSession}
          onPinThread={handlePinThread}
          onCopyTranscriptPath={handleCopyTranscriptPath}
          onArchiveThread={handleArchiveThread}
          onForkThread={handleForkThread}
          width={sidebarWidth}
          isResizing={isResizingSidebar || railPeekClosing}
          runtimeConnection={runtimeConnection}
          addedProjectPaths={addedProjectPaths}
          addedProjectOrder={addedProjectOrder}
          onAddProject={handleAddProject}
          onDeleteProject={path => setProjectDeleteTarget({ path })}
          onRevealProject={handleRevealProjectFolder}
          onCopyProjectPath={handleCopyProjectPath}
          onLaunchInProject={handleLaunchInProject}
        />
        </SidebarPeek>
        {/* Splitter between the docked sidebar and the conversation; it draws the 1px divider. */}
        {shellLayout.sidebar === 'expanded' && (
          <SidebarSplitter
            width={sidebarWidth}
            minWidth={SIDEBAR_MIN_WIDTH_PX}
            maxWidth={Math.max(SIDEBAR_MIN_WIDTH_PX, Math.min(SIDEBAR_MAX_WIDTH_PX, shellLayout.sidebarMaxW))}
            onResize={handleSidebarResize}
            onResizeStart={handleSidebarResizeStart}
            onResizeEnd={handleSidebarResizeEnd}
          />
        )}
        {/*
          Render one <AssistantUiThread> per mounted session
          (keep the last MAX_MOUNTED_THREADS mounted, hide non-active
          with `display: none`). Hidden trees stay in the React tree so
          switching is a paint-toggle, not an unmount/remount.
        */}
        {sessionsPageOpen ? (
          <Suspense fallback={null}>
            <SessionsPage
              sessions={sidebarSessionItems}
              onOpenSession={openSessionFromList}
              onNewSession={openNewSessionFromPage}
              onArchiveSessions={archivePickedSessions}
              onDeleteSessions={requestBulkDelete}
              onClose={closeSessionsPage}
            />
          </Suspense>
        ) : null}
        {sharingPageOpen && sharingSource ? (
          <Suspense fallback={null}>
            <ModelSharingScreen source={sharingSource} transport={hostBridgeTransport} onOpenSettings={handleOpenNexusSettings} currentModel={activeModelKey(configuredActiveCatalog, topbarSelection)} providers={orderedActiveCatalog?.providers} />
          </Suspense>
        ) : null}
        <ConversationArea covered={conversationCovered}>
        <PaneArea
          layout={paneLayout}
          maximized={paneMaximized}
          form={shellLayout.panel}
          chatWidth={shellLayout.chatW}
          seatWidth={shellLayout.panelOffRowW}
          renderPane={renderSidePane}
          paneName={sidePaneName}
          onResizeCommit={commitPaneResize}
          onPaneMove={commitPaneMove}
          chat={
          <>
        {mountedWithPaneIds
          .filter(id => id !== shownSideChatId || id === activeSessionId)
          .map(sessionId => renderSessionThread(sessionId, false))}
          </>
          }
        />
        </ConversationArea>
      </div>
      </SessionAreaVisibleContext.Provider>}
      <SessionDeleteConfirm
        target={sessionDeleteTarget}
        sessions={sidebarSessionItems}
        activeSessionId={activeSessionId}
        onShow={focusSession}
        onDelete={deleteAndAwaitRemoval}
        onClose={() => setSessionDeleteTarget(null)}
      />
      {/* The Sessions page's one confirmation for every picked session. (F-17) */}
      <SessionsBulkDeleteConfirm
        target={bulkDeleteIds}
        sessions={sessionItems}
        activeSessionId={activeSessionId}
        onShow={focusSession}
        onDelete={deleteAndAwaitRemoval}
        onClose={closeBulkDelete}
      />
      {/* Removes every session filed under the folder, never the folder on disk. (F-17) */}
      <ProjectDeleteConfirm
        target={projectDeleteTarget}
        sessions={sessions}
        listed={sidebarSessionItems}
        activeSessionId={activeSessionId}
        onShow={focusSession}
        onDelete={deleteAndAwaitRemoval}
        onDeleted={path => {
          removeProject(path)
          setProjectDeleteTarget(null)
        }}
        onCancel={() => setProjectDeleteTarget(null)}
      />
      {/* Safety net for a refusal no `useCan` trimmed — and the thing that
          keeps `forbidden_scope` from surfacing as an unhandled rejection. */}
      <ForbiddenScopeNotice />
      <SharingResumedToast />
      {cliLaunchType ? (
        <WorkspaceProjectFolderDialog
          onOpenFolder={pickCliFolder}
          onSelectFolder={launchCliIn}
          onCancel={() => setCliLaunchType(null)}
          cancelLabel={t('thread.cancel')}
        />
      ) : null}
    </main>
    </ShellThemeProviders>
    </AccountProvider>
    </ModelSharingContext.Provider>
    </SettingsSessionContext.Provider>
    </SettingsHostActionsContext.Provider>
    </>
    </RemoteClientPageContext.Provider>
    </SettingsBridgeContext.Provider>
    </SessionStatusChannelContext.Provider>
    </RuntimeReadyContext.Provider>
    </ShellGuardUnguardedProvider>
    </ShellSandboxProvider>
    </RuntimeCapabilitiesContext.Provider>
  )
}
