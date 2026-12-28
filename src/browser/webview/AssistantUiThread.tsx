import { SessionRailContext } from '@/components/assistant-ui/session-rail-context'
import { RouteNamesContext } from './routeDisplay'
import { ModUiContext } from '../../components/assistant-ui/mod-ui-context'
import {
  AgentChangesContext,
  SessionCardsPopoverContext,
  SessionChangeFiguresContext,
} from '../../components/assistant-ui/session-card-stack'
import { CodeReviewProvider } from '@/components/assistant-ui/code-review-card'
import {
  ChapterMarksProvider,
} from '../../components/assistant-ui/chapter-marks'
import { SessionProposalsContext } from '../../components/assistant-ui/session-proposals-context'
import { TurnBoardContext } from '../../components/assistant-ui/turn-board-context'
import { ComposerHintContext } from '../../components/assistant-ui/composer-hint-context'
import { permissionStateKnown } from '../../permissions/sessionModes'
import type {
  ThreadMessageLike,
} from '@assistant-ui/react'
import {
  ComposerDeliveryContext,
  ComposerSendHoldContext,
} from '../../components/assistant-ui/inject-message-context'
import { ComposerPassagesProvider } from '@/components/assistant-ui/composer-passages'
import {
  HistoryContentWindowContext,
} from './historyContentWindow'
import {
  AssistantRuntimeProvider,
  AuiIf,
  useComposerRuntime,
  useExternalStoreRuntime,
} from '@assistant-ui/react'
import {
  ChevronRightIcon,
  FolderIcon,
  MoreHorizontalIcon,
  PencilIcon,
  SparklesIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react'
import { LoadingSkeletonReport } from './LoadingSkeletonReport'
import { InkRipple } from '@/components/assistant-ui/ink-ripple'
import { SessionAttentionDot } from '@/components/assistant-ui/session-attention-dot'
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'
import {
  Fragment,
  Suspense,
  lazy,
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { NexusAgentChangeSection } from '../bridge/protocol/ui'
import {
  deriveSessionMetadataFromMessages,
  isConversationResumable,
} from '../../sessions/sessionStore'
import {
  ComposerAttachmentPickerProvider,
  ComposerModelCapabilitiesProvider,
} from '@/components/assistant-ui/attachment'
import {
  BypassPermissionsDialog,
} from './BypassPermissionsDialog'
import { BackgroundTasksContext } from '@/components/assistant-ui/background-tasks-context'
import { SessionConnectorsContext } from '@/components/assistant-ui/session-connectors-context'
import { SessionBusyProvider } from '@/components/assistant-ui/session-busy-context'
import {
  RightPanelContentContext,
} from '@/components/assistant-ui/right-panel-content-context'
import { ShellCommandContext } from '@/components/assistant-ui/shell-command'
import {
  FilePathContext,
} from '@/components/assistant-ui/file-path-context'
import {
  PlanPanelContext,
} from '@/components/assistant-ui/plan-panel-context'
import {
  PermissionAskContext,
} from '@/components/assistant-ui/permission-ask-context'
import {
  EnterPlanApprovalContext,
} from '@/components/assistant-ui/enter-plan-approval-context'
import { snapshotNeedsAnswer, snapshotBlocksComposerInput } from '@/utils/sessionNeedsAnswer'
import type { BrowserRuntimeClientState } from './BrowserRuntimeClient'
import {
  shouldShowLoadingSkeleton,
  threadContentKey,
} from './assistantUiAdapter'
import {
  engageConversationLockOnFirstForeground,
  findConversationViewport,
} from './conversationScrollLock'
import {
  createConfiguredModelCatalog,
  isSelectionEnabled,
} from './modelCatalog'
import { sessionTimeBucket, sessionActivityTime } from './sessionTimeBucket'
import { useComposerDraftSync } from './useComposerDraftSync'
import { useSessionViewRestore } from './sessionView/useSessionViewRestore'
import { ViewSessionContext } from './sessionView/viewPart'
import { useProviderMissingPrompt } from './useProviderMissingPrompt'
import { useT } from './i18n'
import {
  getThreadLaunchers,
  getLauncherForType,
  launcherTitle,
  launcherDefaultTitle,
} from './threadLaunchers'
import { TokenUsageProvider } from './TokenUsageIndicator'
import {
  SessionEffortProvider,
} from './ComposerEffortPicker'
import { getProviderUsageStore } from './providerUsageStore'
import { ToolCallDetailProvider } from '@/components/assistant-ui/tool-call-detail-context'
import { MessageActionsContext } from '@/components/assistant-ui/message-actions-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  getBootDiagnosticTraceId,
  installSessionTracer,
} from '../../utils/sessionTrace'
// Static import on purpose: a lazy() Thread suspends on cold load for its chunk and its
// markdown chunk (P-2).
import {
  ComposerCancelStateProvider,
  ContinueConversationProvider,
  IsResumableProvider,
  LastTerminalReasonProvider,
  PermissionModeProvider,
  type ProjectFolderControls,
  ProjectFolderProvider,
  SlashCommandsProvider,
  SnapshotNeedsAnswerProvider,
  SnapshotBlocksComposerInputProvider,
  ArchivedSessionProvider,
  NO_UNREAD_SETTINGS,
  UnreadSettingsProvider,
  AwaitingOwnerApprovalProvider,
  Thread,
  ThreadWelcome,
} from '@/components/assistant-ui/thread'
import { ComposerDraftSync, ComposerTextInsert, ComposerTextRestore } from './ThreadComposerSync'
import { ForcedProjectFolderDialog, ProviderMissingDialog, WorkspaceProjectFolderDialog } from './ThreadDialogs'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'
import { runtimeErrorText } from './runtimeErrorText'
import { ThreadErrorBanner } from './ThreadErrorBanner'
import { hasGenerativeToolParts } from './generativeToolParts'
import { useThreadApprovalContexts } from './useThreadApprovalContexts'
import { useComposerSubmit } from './useComposerSubmit'
import { useAskedFirst, useSharedAutoApproveNotice } from './sharedProviders/useSharedAutoApproveNotice'
import { useThreadTranscriptMessages } from './useThreadTranscriptMessages'
import { useThreadPanelContexts } from './useThreadPanelContexts'
import { usePendingMessageJumpReveal } from './usePendingMessageJumpReveal'
import { useBypassPermissionsGate } from './useBypassPermissionsGate'
import { holdsOwnTurn, isComposerSendDecidable } from './composerSendGate'
import { useThreadSessionFeeds } from './useThreadSessionFeeds'
import { useThreadMessageActions } from './useThreadMessageActions'
import { useThreadApprovalQueue } from './useThreadApprovalQueue'
import { useProjectFolderControls } from './useProjectFolderControls'
import { useSessionRailValue } from './useSessionRailValue'
import { useChapterMarksValue } from './useChapterMarksValue'
import { useComposerModelControls } from './useComposerModelControls'
import { useThreadComposerSendHold } from './useThreadComposerSendHold'
import { useNoHydratableBodySettle } from './useNoHydratableBodySettle'
import { useThreadSurfaceLoading } from './useThreadSurfaceLoading'
import { useThreadProviderUsage } from './useThreadProviderUsage'
import { useComposerCancel } from './useComposerCancel'
import { useWindowedRuntimeMessages } from './useWindowedRuntimeMessages'
import { useInjectRestoreFiles } from './useInjectRestoreFiles'
import { useThreadErrorBanner } from './useThreadErrorBanner'

export type { AssistantUiThreadProps } from './AssistantUiThreadProps'
export {
  isComposerSendDecidable,
  resolveComposerSendGate,
  type ComposerSendGateDecision,
} from './composerSendGate'
export { runtimeErrorText } from './runtimeErrorText'
export { hasGenerativeToolParts } from './generativeToolParts'

/** One empty list, so a session without sub-agent changes keeps a stable value. */
const NO_AGENT_CHANGES: readonly NexusAgentChangeSection[] = []

function bootTracer() {
  return installSessionTracer({ context: 'ui' })
}

const GenerativeToolUIs = lazy(async () => {
  const module = await import('./GenerativeToolUIs')
  return { default: module.GenerativeToolUIs }
})

// A2UI surfaces render in the side pane; the a2ui_* tool UIs render a card in
// the conversation. This host wraps <Thread> with the shared A2UI runtime (one
// processor + the action loop + the pane portal) so the cards and the pane
// share it. The renderer + Material Symbols font live in this on-demand chunk;
// only the cheap `hasA2uiContent` detector stays resident, so conversations
// that never use A2UI never fetch this code.
const A2uiProviderHost = lazy(async () => {
  const module = await import('./a2ui/A2uiProviderHost')
  return { default: module.A2uiProviderHost }
})

export function getConversationTitle(state: BrowserRuntimeClientState): string {
  const metadata = deriveSessionMetadataFromMessages(
    state.transcriptMessages,
    null,
  )
  return metadata.firstPrompt || 'New Thread'
}

// --- Main component ---

// What a read-only thread gets for the callbacks it must not run. One shared
// function, not an inline literal: a fresh closure per render would change the
// identity of every hook in InteractiveAssistantUiThread that depends on it.
const readOnlyNoop = async (): Promise<void> => {}

export const AssistantUiThread = memo(function AssistantUiThread({
  state,
  readOnly = false,
  threadSessionId,
  submitPrompt,
  submitActionMessage,
  continueConversation,
  submitComposerMessage,
  interceptComposerText,
  onPickAttachmentFiles,
  submitToolResult,
  loadToolCallDetail,
  loadTurnDiffDetail,
  interrupt,
  onClearPendingMessage,
  onRemoveInjectMessage,
  setPermissionMode,
  setSkipDangerousMode,
  resolveToolUseConfirm,
  clearPlanApproval,
  rejectPlanApproval,
  onOpenPlanPanel,
  onForkFromMessage,
  onForkAfterMessage,
  onSendInForkedSession,
  onContinueInCode,
  onRewindToMessage,
  onEditFromMessage,
  onStartSideChat,
  sessions,
  activeSessionId,
  sendSessionId = activeSessionId,
  onOpenBackgroundTasks,
  runningBackgroundTaskCount,
  backgroundTaskRows,
  onStopBackgroundTask,
  onOpenBackgroundTasksList,
  onOpenFileInPanel,
  onOpenTerminalInPanel,
  statFilePaths,
  onOpenDiffInPanel,
  onOpenSkillInPanel,
  onSwitchThread,
  onDeleteThread,
  onRenameThread,
  onNewThread,
  openSettings,
  onOpenPluginSettings,
  modPanesDocked,
  sessionCardsDocked,
  sessionCardsPopoverOpen,
  onSessionCardsPopoverClose,
  runtimeConnection,
  loadProviderMissingPrompt,
  onAdoptDefaultSelection,
  onChooseModel,
  onSelectSessionModel,
  onSetAutoCompactWindow,
  loadContextPanel,
  pickFolder,
  onSelectProjectFolder,
  onOpenProjectFolder,
  onRevealProjectFolder,
  onOpenExternalUrl,
  onOpenTerminalPane,
  initialComposerDraft,
  composerEnterSends,
  composerInsert,
  onComposerEdit,
  onPendingQuestionsChange,
  onUnarchive,
}: AssistantUiThreadProps) {
  return (
    <InteractiveAssistantUiThread
      state={state}
      readOnly={readOnly}
      onUnarchive={readOnly ? undefined : onUnarchive}
      threadSessionId={threadSessionId}
      submitPrompt={readOnly ? readOnlyNoop : submitPrompt}
      submitActionMessage={readOnly ? undefined : submitActionMessage}
      continueConversation={readOnly ? undefined : continueConversation}
      submitComposerMessage={readOnly ? undefined : submitComposerMessage}
      interceptComposerText={readOnly ? undefined : interceptComposerText}
      onPickAttachmentFiles={readOnly ? undefined : onPickAttachmentFiles}
      composerInsert={readOnly ? null : composerInsert}
      submitToolResult={readOnly ? readOnlyNoop : submitToolResult}
      loadToolCallDetail={loadToolCallDetail}
      loadTurnDiffDetail={loadTurnDiffDetail}
      interrupt={readOnly ? readOnlyNoop : interrupt}
      onClearPendingMessage={readOnly ? undefined : onClearPendingMessage}
      onRemoveInjectMessage={readOnly ? undefined : onRemoveInjectMessage}
      setPermissionMode={readOnly ? undefined : setPermissionMode}
      setSkipDangerousMode={readOnly ? undefined : setSkipDangerousMode}
      resolveToolUseConfirm={readOnly ? undefined : resolveToolUseConfirm}
      clearPlanApproval={readOnly ? undefined : clearPlanApproval}
      rejectPlanApproval={readOnly ? undefined : rejectPlanApproval}
      onOpenPlanPanel={readOnly ? undefined : onOpenPlanPanel}
      onForkFromMessage={readOnly ? undefined : onForkFromMessage}
      onForkAfterMessage={readOnly ? undefined : onForkAfterMessage}
      onSendInForkedSession={readOnly ? undefined : onSendInForkedSession}
      onContinueInCode={readOnly ? undefined : onContinueInCode}
      onRewindToMessage={readOnly ? undefined : onRewindToMessage}
      onEditFromMessage={readOnly ? undefined : onEditFromMessage}
      onStartSideChat={readOnly ? undefined : onStartSideChat}
      sessions={sessions}
      activeSessionId={activeSessionId}
      sendSessionId={sendSessionId}
      onOpenBackgroundTasks={onOpenBackgroundTasks}
      runningBackgroundTaskCount={runningBackgroundTaskCount}
      backgroundTaskRows={backgroundTaskRows}
      onStopBackgroundTask={readOnly ? undefined : onStopBackgroundTask}
      onOpenBackgroundTasksList={onOpenBackgroundTasksList}
      onOpenFileInPanel={onOpenFileInPanel}
      onOpenTerminalInPanel={onOpenTerminalInPanel}
      statFilePaths={statFilePaths}
      onOpenDiffInPanel={onOpenDiffInPanel}
      onOpenSkillInPanel={onOpenSkillInPanel}
      onSwitchThread={onSwitchThread}
      onDeleteThread={onDeleteThread}
      onRenameThread={onRenameThread}
      onNewThread={onNewThread}
      openSettings={openSettings}
      onOpenPluginSettings={onOpenPluginSettings}
      modPanesDocked={modPanesDocked}
      sessionCardsDocked={sessionCardsDocked}
      sessionCardsPopoverOpen={sessionCardsPopoverOpen}
      onSessionCardsPopoverClose={onSessionCardsPopoverClose}
      runtimeConnection={runtimeConnection}
      loadProviderMissingPrompt={loadProviderMissingPrompt}
      onAdoptDefaultSelection={onAdoptDefaultSelection}
      onChooseModel={readOnly ? undefined : onChooseModel}
      onSelectSessionModel={readOnly ? undefined : onSelectSessionModel}
      onSetAutoCompactWindow={readOnly ? undefined : onSetAutoCompactWindow}
      loadContextPanel={loadContextPanel}
      pickFolder={readOnly ? undefined : pickFolder}
      onSelectProjectFolder={onSelectProjectFolder}
      onOpenProjectFolder={onOpenProjectFolder}
      onRevealProjectFolder={onRevealProjectFolder}
      onOpenExternalUrl={onOpenExternalUrl}
      onOpenTerminalPane={readOnly ? undefined : onOpenTerminalPane}
      initialComposerDraft={initialComposerDraft}
      composerEnterSends={composerEnterSends}
      onComposerEdit={readOnly ? undefined : onComposerEdit}
      onPendingQuestionsChange={onPendingQuestionsChange}
    />
  )
})

function InteractiveAssistantUiThread({
  state,
  readOnly = false,
  onUnarchive,
  threadSessionId,
  submitPrompt,
  submitActionMessage,
  continueConversation,
  submitComposerMessage,
  interceptComposerText,
  onPickAttachmentFiles,
  submitToolResult,
  loadToolCallDetail,
  loadTurnDiffDetail,
  interrupt,
  onClearPendingMessage,
  onRemoveInjectMessage,
  setPermissionMode,
  setSkipDangerousMode,
  resolveToolUseConfirm,
  clearPlanApproval,
  rejectPlanApproval,
  onOpenPlanPanel,
  onForkFromMessage,
  onForkAfterMessage,
  onSendInForkedSession,
  onContinueInCode,
  onRewindToMessage,
  onEditFromMessage,
  onStartSideChat,
  sessions,
  activeSessionId,
  sendSessionId = activeSessionId,
  onOpenBackgroundTasks,
  runningBackgroundTaskCount,
  backgroundTaskRows,
  onStopBackgroundTask,
  onOpenBackgroundTasksList,
  onOpenFileInPanel,
  onOpenTerminalInPanel,
  statFilePaths,
  onOpenDiffInPanel,
  onOpenSkillInPanel,
  onSwitchThread,
  onDeleteThread,
  onRenameThread,
  onNewThread,
  openSettings,
  onOpenPluginSettings,
  modPanesDocked,
  sessionCardsDocked,
  sessionCardsPopoverOpen,
  onSessionCardsPopoverClose,
  runtimeConnection,
  loadProviderMissingPrompt,
  onAdoptDefaultSelection,
  onChooseModel,
  onSelectSessionModel,
  onSetAutoCompactWindow,
  loadContextPanel,
  pickFolder,
  onSelectProjectFolder,
  onOpenProjectFolder,
  onRevealProjectFolder,
  onOpenExternalUrl,
  onOpenTerminalPane,
  initialComposerDraft,
  composerEnterSends,
  composerInsert,
  onComposerEdit,
  onPendingQuestionsChange,
}: AssistantUiThreadProps) {
  const t = useT()
  const {
    modSessionId,
    sessionProposals,
    sessionTurnBoard,
    sessionComposerHint,
    sessionChapters,
    modUi,
    sessionCardsPopover,
  } = useThreadSessionFeeds({
    state,
    readOnly,
    threadSessionId,
    runtimeConnection,
    onOpenPluginSettings,
    modPanesDocked,
    sessionCardsDocked,
    sessionCardsPopoverOpen,
    onSessionCardsPopoverClose,
  })
  const configuredCatalog = useMemo(
    () =>
      state.snapshot
        ? createConfiguredModelCatalog(state.snapshot.modelCatalog)
        : undefined,
    [state.snapshot],
  )
  const { confirmSend, notice: sharedAutoApproveNotice } = useSharedAutoApproveNotice({
    providerId: state.snapshot?.currentSelection?.providerId,
    catalog: configuredCatalog,
    permissionMode: state.snapshot?.currentPermissionMode,
    isForeground: activeSessionId == null || state.snapshot?.sessionId === activeSessionId,
  })
  const resubmitPrompt = useAskedFirst(confirmSend, submitPrompt)
  const sendActionMessage = useAskedFirst(confirmSend, submitActionMessage)
  // `BrowserRuntimeClient.continueConversation` submits a hidden `isMeta` continuation, never
  // a visible user turn. Absent ⇒ Continue stays hidden.
  const handleContinueConversation = useAskedFirst(confirmSend, continueConversation)
  const {
    continueInCodeCall,
    setContinueInCodeCall,
    finishContinueInCode,
    runtimeMessagesRef,
    transcriptMessagesRef,
    liveEventsRef,
    messageActionsValue,
  } = useThreadMessageActions({
    state,
    readOnly,
    onUnarchive,
    submitPrompt: resubmitPrompt ?? submitPrompt,
    submitActionMessage: sendActionMessage,
    onContinueInCode,
    onForkFromMessage,
    onForkAfterMessage,
    onRewindToMessage,
    onEditFromMessage,
    onStartSideChat,
    onChooseModel,
    openSettings,
  })
  const [providerPrompt, setProviderPrompt] = useState<string | null>(null)
  // Draft text to put back into the composer after a send was intercepted by
  // the adopt-default path in `onNew` (the runtime has already cleared the
  // composer by then, same as the ProviderMissingDialog case).
  const [restoreComposerText, setRestoreComposerText] = useState<string | null>(
    null,
  )
  const clearRestoreComposerText = useCallback(
    () => setRestoreComposerText(null),
    [],
  )
  const hasValidProvider =
    state.snapshot !== null &&
    isSelectionEnabled(configuredCatalog, state.snapshot.currentSelection)
  const providerPromptResources = useProviderMissingPrompt(
    loadProviderMissingPrompt,
    state.snapshot,
    hasValidProvider,
  )

  // The active session's template type → its per-type welcome page
  // (`src/template/<type>/welcome.md`, rendered in the empty viewport).
  const activeTemplateType = sessions?.find(
    (s) => s.sessionId === activeSessionId,
  )?.templateType
  const {
    approvalQueue,
    queuedPlanConfirm,
    queuedEnterPlanConfirm,
    queuedPermissionConfirm,
  } = useThreadApprovalQueue({
    state,
  })

  const {
    projectFolderControls,
  } = useProjectFolderControls({
    state,
    activeSessionId,
    activeTemplateType,
    onSelectProjectFolder,
    onOpenProjectFolder,
    onRevealProjectFolder,
    onOpenExternalUrl,
  })

  const {
    railSessionId,
    sessionRail,
  } = useSessionRailValue({
    state,
    loadContextPanel,
    openSettings,
    runtimeConnection,
    pickFolder,
  })

  const {
    planPanelValue,
    enterPlanApprovalValue,
    permissionAskValue,
  } = useThreadApprovalContexts({
    state,
    queuedPlanConfirm,
    queuedEnterPlanConfirm,
    queuedPermissionConfirm,
    submitToolResult,
    setPermissionMode,
    resolveToolUseConfirm,
    clearPlanApproval,
    rejectPlanApproval,
    onOpenPlanPanel,
  })

  const snapshotRef = useRef(state.snapshot)
  snapshotRef.current = state.snapshot
  // `isRuntimeBusy` as of the last render, for `onNew` (declared above it).
  const runtimeBusyRef = useRef(false)

  // --- Lock-to-bottom controller -------------------------------------------
  // Nexus owns auto-scroll (thread.tsx disables assistant-ui's). Per mounted session, starts
  // ON: sending or scrolling to the bottom locks, scrolling elsewhere unlocks; while locked,
  // new content is pinned before paint. First foreground entry snaps to the bottom.
  const lockToBottomRef = useRef(true)
  const hasEnteredForegroundRef = useRef(false)
  // Mirror of isForegroundSession for the render-independent observer/scroll
  // callbacks below — a hidden session must never scroll itself.
  const isForegroundRef = useRef(false)
  // Root of THIS thread's pane. Viewport lookups scope to this subtree rather
  // than `document.querySelector` — during a switch BACK to an already-mounted
  // session, MultiSessionShell reorders `mountedSessionIds` one commit late, so
  // the visible session isn't the first viewport in document order for a beat.
  const threadRootRef = useRef<HTMLDivElement | null>(null)
  const {
    chapterMarksValue,
  } = useChapterMarksValue({
    sessionChapters,
    transcriptMessagesRef,
    liveEventsRef,
    runtimeMessagesRef,
    threadRootRef,
  })
  const findViewport = useCallback(
    (): HTMLElement | null => {
      return findConversationViewport(threadRootRef.current ?? document)
    },
    [],
  )
  // --------------------------------------------------------------------------

  const {
    composerModelCapabilities,
    effortSessionId,
    sessionEffort,
    attachmentAdapter,
    pickAttachmentFilesWithCapability,
  } = useComposerModelControls({
    state,
    configuredCatalog,
    onSelectSessionModel,
    onPickAttachmentFiles,
    t,
  })

  // Drafts persist per session: MultiSessionShell keeps the last 3 thread trees mounted, so
  // each composer DOM survives `display: none`. A session evicted from the LRU loses its draft.

  const {
    nextDeliveryRef,
    composerDelivery,
    composerSendHold,
  } = useThreadComposerSendHold({
    state,
    activeSessionId: sendSessionId,
  })
  const giveBackRef = useRef<(text: string, files: readonly File[]) => void>(() => {})
  const giveBack = useCallback((text: string, files: readonly File[]) => giveBackRef.current(text, files), [])
  const {
    passageStore,
    onNew,
  } = useComposerSubmit({
    state,
    readOnly,
    activeSessionId: sendSessionId,
    submitPrompt,
    submitComposerMessage,
    interceptComposerText,
    onSendInForkedSession,
    onAdoptDefaultSelection,
    snapshotRef,
    runtimeBusyRef,
    lockToBottomRef,
    nextDeliveryRef,
    findViewport,
    setProviderPrompt,
    setRestoreComposerText,
    sendHold: composerSendHold,
    confirmSend,
    giveBack,
  })

  const messages = useThreadTranscriptMessages({
    state,
    t,
  })
  const showLoadingSkeleton = shouldShowLoadingSkeleton(state, messages.length)
  // Only a loaded session that has never had a message seats its composer at mid-view.
  const centerComposer = !showLoadingSkeleton && !state.transcriptOnly
    && state.snapshot?.messageCount === 0 && messages.length === 0

  useNoHydratableBodySettle({
    state,
    messages,
  })
  const {
    shouldLoadGenerativeToolUIs,
    appBoard,
    shouldLoadA2uiSurfaces,
  } = useThreadSurfaceLoading({
    state,
    messages,
    runtimeConnection,
    activeTemplateType,
  })
  const conversationTitle = useMemo(() => getConversationTitle(state), [state])
  const sessionId = state.snapshot?.sessionId ?? 'pending'
  const {
    backgroundTasksValue,
    sessionConnectors,
    rightPanelContentValue,
    shellCommandValue,
    filePathContextValue,
    terminalsAvailable,
  } = useThreadPanelContexts({
    state,
    readOnly,
    runtimeConnection,
    onOpenBackgroundTasks,
    runningBackgroundTaskCount,
    backgroundTaskRows,
    onStopBackgroundTask,
    onOpenBackgroundTasksList,
    openSettings,
    loadTurnDiffDetail,
    onOpenDiffInPanel,
    onOpenFileInPanel,
    onOpenSkillInPanel,
    onOpenTerminalInPanel,
    statFilePaths,
  })
  // "Open in terminal pane" only where this connection has terminals.
  const folderControls = useMemo<ProjectFolderControls | null>(
    () =>
      projectFolderControls && onOpenTerminalPane && terminalsAvailable
        ? { ...projectFolderControls, onOpenTerminalPane }
        : projectFolderControls,
    [projectFolderControls, onOpenTerminalPane, terminalsAvailable],
  )
  const handleComposerEdit = useCallback(
    (composerDraft: string, editedAt: number) => {
      if (!sessionId || sessionId === 'pending') return
      onComposerEdit?.(sessionId, composerDraft, editedAt)
    },
    [sessionId, onComposerEdit],
  )
  const {
    currentSelection,
    usageProviderId,
    providerUsage,
    activeModelFree,
  } = useThreadProviderUsage({
    state,
    configuredCatalog,
  })

  // Permission-mode picker wiring. This thread is the foreground session when
  // its snapshot sessionId matches the shell's activeSessionId (the picker
  // only binds the Shift+Ctrl+M shortcut for the foreground thread). Falls
  // back to active when no activeSessionId is provided (single-session embeds).
  const rawPermissionMode = state.snapshot?.currentPermissionMode ?? 'default'
  const hasPendingPlanApproval = Boolean(
    queuedPlanConfirm ||
      (state.snapshot?.pendingPlanApproval &&
        Object.keys(state.snapshot.pendingPlanApproval).length > 0),
  )
  const permissionMode = hasPendingPlanApproval ? 'plan' : rawPermissionMode
  const isForegroundSession =
    activeSessionId == null || state.snapshot?.sessionId === activeSessionId

  // First foreground entry of a mounted thread locks to the bottom. Later
  // switch-backs keep the session's existing lock state: locked sessions re-pin
  // in <Thread>, unlocked sessions preserve their scrollTop.
  useLayoutEffect(() => {
    engageConversationLockOnFirstForeground({
      isForeground: isForegroundSession,
      hasEnteredForegroundRef,
      isForegroundRef,
      lockRef: lockToBottomRef,
      viewport: findViewport(),
    })
  }, [isForegroundSession, findViewport])

  usePendingMessageJumpReveal({
    state,
    messages,
    sessionId,
    isForegroundSession,
    threadRootRef,
  })
  useSessionViewRestore({
    sessionId,
    messages,
    isForegroundSession,
    threadRootRef,
    lockToBottomRef,
  })

  const {
    bypassPending,
    handleSetPermissionMode,
    handleBypassAccept,
    handleBypassCancel,
  } = useBypassPermissionsGate({
    state,
    permissionMode,
    isForegroundSession,
    setPermissionMode,
    setSkipDangerousMode,
  })

  const isRuntimeBusy =
    state.status === 'submitting' ||
    state.snapshot?.isBusy === true ||
    holdsOwnTurn(approvalQueue) ||
    // A pending prompt only counts as "busy" while a turn is actually live.
    // After a `worker.error` the prompt is intentionally retained (so the
    // failed turn's content stays visible), but the runtime is NOT busy —
    // counting it here would leave the composer stuck in the running state.
    (state.pendingPrompt !== null && state.status !== 'error')
  runtimeBusyRef.current = isRuntimeBusy

  const {
    handleCancel,
    composerCancelState,
  } = useComposerCancel({
    state,
    interrupt,
  })

  const {
    runtimeMessages,
    historyContentWindow,
  } = useWindowedRuntimeMessages({
    messages,
    runtimeMessagesRef,
  })
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: runtimeMessages,
    convertMessage: message => message,
    isRunning: isRuntimeBusy,
    onNew,
    adapters: {
      attachments: attachmentAdapter,
    },
    onAddToolResult: async options => {
      await submitToolResult({
        toolCallId: options.toolCallId,
        toolName: options.toolName,
        result: options.result,
        isError: options.isError,
      })
    },
    onCancel: handleCancel,
  })

  const {
    removeInjectMessageRestoringFiles,
    giveBackMessage,
  } = useInjectRestoreFiles({
    state,
    runtime,
    onRemoveInjectMessage,
  })
  giveBackRef.current = giveBackMessage

  const {
    handleOpenSettings,
    errorMessage,
    errorDetail,
    errorKey,
  } = useThreadErrorBanner({
    state,
    openSettings,
    t,
  })

  // Compute if conversation is resumable using helper from sessionStorage
  const isResumable = useMemo(() => {
    const snapshot = state.snapshot
    if (!snapshot) return false

    return isConversationResumable(
      snapshot.lastTerminalReason,
      state.transcriptMessages,
      state.status,
    )
  }, [state.snapshot?.lastTerminalReason, state.transcriptMessages, state.status])

  return (
    <RouteNamesContext.Provider value={configuredCatalog ?? null}>
    <ComposerDeliveryContext.Provider value={composerDelivery}>
    <ComposerSendHoldContext.Provider value={readOnly ? null : composerSendHold}>
    <AssistantRuntimeProvider runtime={runtime}>
      <HistoryContentWindowContext.Provider value={historyContentWindow}>
      <MessageActionsContext.Provider value={messageActionsValue}>
      <BackgroundTasksContext.Provider value={backgroundTasksValue}>
      <SessionConnectorsContext.Provider value={sessionConnectors}>
      <RightPanelContentContext.Provider value={rightPanelContentValue}>
      <ShellCommandContext.Provider value={shellCommandValue}>
      <FilePathContext.Provider value={filePathContextValue}>
      <ComposerPassagesProvider store={readOnly ? null : passageStore}>
      <ChapterMarksProvider value={chapterMarksValue}>
      <ComposerDraftSync
        initialComposerDraft={initialComposerDraft}
        onComposerEdit={handleComposerEdit}
        passages={readOnly ? undefined : passageStore}
      />
      <ToolCallDetailProvider
        key={threadContentKey(state.snapshot?.sessionId, threadSessionId)}
        loadToolCallDetail={loadToolCallDetail}
      >
        {shouldLoadGenerativeToolUIs && (
          <Suspense fallback={null}>
            <GenerativeToolUIs />
          </Suspense>
        )}
        <TooltipProvider>
          {/*
            Sidebar is rendered once at MultiSessionShell scope (sibling to
            all mounted thread sections); this component owns only the "right
            pane" — the thread body. The sidebar show/hide toggle lives in the
            topbar now (NexusTopBar), so there's no in-pane floating trigger.
          */}
          <div
            ref={threadRootRef}
            className="relative flex h-full w-full flex-col overflow-hidden"
          >
            {errorMessage !== null && errorKey !== null && (
              <ThreadErrorBanner errorKey={errorKey} message={errorMessage} detail={errorDetail} />
            )}
            {/* Permission ASK moved OUT of this top banner into the composer
                footer (PermissionAskFooterControl, via PermissionAskContext) —
                same place as the plan-approval control. */}
            {/* Bypass-Permissions warning (F-13). Foreground session only —
                MultiSessionShell mounts several threads at once, so gating on
                isForegroundSession prevents stacked modals. */}
            {isForegroundSession ? (
              <BypassPermissionsDialog
                open={bypassPending !== null}
                onAccept={handleBypassAccept}
                onCancel={handleBypassCancel}
              />
            ) : null}
            {sharedAutoApproveNotice}
            {/* Plan approval lives in the composer footer (PlanApprovalFooterControl) and the
                right-side PlanDetailsPanel. */}
            <div className="flex min-h-0 flex-1 flex-row overflow-hidden">
            <main className="relative min-w-0 flex-1 overflow-hidden">
              {/* Thread is static-imported, so no Suspense boundary is needed here. */}
              <TokenUsageProvider
                value={{
                  messages: state.transcriptMessages,
                  liveEvents: state.liveEvents,
                  modelId:
                    currentSelection?.modelId ?? state.snapshot?.activeModelId,
                  providerId: currentSelection?.providerId,
                  catalog: configuredCatalog,
                  isStreaming: state.status === 'submitting',
                  planUsage: providerUsage?.usage,
                  autoCompact: state.snapshot?.autoCompact,
                  onSetAutoCompactWindow:
                    onSetAutoCompactWindow && effortSessionId
                      ? value => onSetAutoCompactWindow(effortSessionId, value)
                      : undefined,
                  modelFree: activeModelFree,
                  onPlanUsageOpen: usageProviderId
                    ? () => getProviderUsageStore().refresh(usageProviderId)
                    : undefined,
                }}
              >
                <ComposerModelCapabilitiesProvider
                  value={composerModelCapabilities}
                >
                <SessionEffortProvider value={sessionEffort}>
                <ComposerCancelStateProvider value={composerCancelState}>
                {/* "A turn is in flight" straight off the runtime client — the
                    running indicator's gate. Union of the optimistic submit
                    status and the worker snapshot so it covers the moment
                    between send and the worker's first `worker.state`, and the
                    retry window (where the snapshot stays busy while
                    assistant-ui's message-derived isRunning is false). */}
                <SessionBusyProvider
                  value={
                    state.status === 'submitting' ||
                    state.snapshot?.isBusy === true
                  }
                >
                <SnapshotNeedsAnswerProvider value={snapshotNeedsAnswer(state.snapshot) || !!onUnarchive}>
                <ArchivedSessionProvider value={onUnarchive ? { onUnarchive } : null}>
                <UnreadSettingsProvider value={state.snapshot?.unreadSettings ?? NO_UNREAD_SETTINGS}>
                <AwaitingOwnerApprovalProvider value={state.snapshot?.awaitingOwnerApproval === true}>
                <SnapshotBlocksComposerInputProvider
                  value={
                    readOnly || snapshotBlocksComposerInput(state.snapshot) || !!onUnarchive
                  }
                >
                  <PermissionModeProvider
                    value={
                      setPermissionMode
                        ? {
                            mode: permissionMode,
                            isActive: isForegroundSession,
                            setMode: handleSetPermissionMode,
                            bypassDisabled:
                              state.snapshot?.bypassPermissionsModeDisabled ===
                              true,
                            known: permissionStateKnown(state.snapshot),
                          }
                        : null
                    }
                  >
                  <ProjectFolderProvider value={folderControls}>
                  <PlanPanelContext.Provider value={planPanelValue}>
                  <EnterPlanApprovalContext.Provider value={enterPlanApprovalValue}>
                  <PermissionAskContext.Provider value={permissionAskValue}>
                  <SlashCommandsProvider
                    value={state.snapshot?.commandNames ?? []}
                  >
                  <ModUiContext.Provider value={modUi}>
                  <CodeReviewProvider value={{ connection: runtimeConnection, sessionId: modSessionId ?? threadSessionId, readOnly }}>
                  <SessionProposalsContext.Provider value={sessionProposals}>
                  <TurnBoardContext.Provider value={sessionTurnBoard}>
                  <ComposerHintContext.Provider value={sessionComposerHint}>
                  <SessionCardsPopoverContext.Provider value={sessionCardsPopover}>
                  <SessionRailContext.Provider value={sessionRail}>
                  <ViewSessionContext.Provider value={railSessionId}>
                  <SessionChangeFiguresContext.Provider value={state.sessionChangeFigures ?? null}>
                  <AgentChangesContext.Provider value={state.agentChanges ?? NO_AGENT_CHANGES}>
                  <ComposerAttachmentPickerProvider
                    value={
                      // Only the real chromium host implements the native picker (`canPickProjectFolder`);
                      // elsewhere the paperclip uses assistant-ui's `<input>`. The wrapper carries the active
                      // model's image capability.
                      state.snapshot?.canPickProjectFolder === true
                        ? pickAttachmentFilesWithCapability ?? null
                        : null
                    }
                  >
                    {shouldLoadA2uiSurfaces ? (
                      // Wrap the conversation with the shared A2UI runtime so the
                      // a2ui_* cards (rendered inside <Thread/>) and the side pane
                      // share one processor and action loop.
                      // fallback keeps <Thread/> visible during the lazy chunk load.
                      <Suspense fallback={
                        <ContinueConversationProvider value={{ onContinueConversation: handleContinueConversation }}>
                        <IsResumableProvider value={isResumable}>
                        <LastTerminalReasonProvider value={state.snapshot?.lastTerminalReason}>
                          <Thread templateType={activeTemplateType} sessionId={sessionId} isForeground={isForegroundSession} lockToBottomRef={lockToBottomRef} turnDiffHistory={state.turnDiffHistory} onPendingQuestionsChange={onPendingQuestionsChange} pendingMessage={state.pendingMessage} pendingMessageEntries={state.pendingMessageEntries} onClearPendingMessage={onClearPendingMessage} injectRestore={state.injectRestore} onRemoveInjectMessage={removeInjectMessageRestoringFiles} composerEnterSends={composerEnterSends} centerComposer={centerComposer} />
                        </LastTerminalReasonProvider>
                        </IsResumableProvider>
                        </ContinueConversationProvider>
                      }>
                        <A2uiProviderHost
                          sessionId={sessionId}
                          messages={state.transcriptMessages}
                          submitActionMessage={onUnarchive ? undefined : sendActionMessage}
                          busy={state.status === 'submitting'}
                          appBoard={appBoard}
                        >
                          <ContinueConversationProvider value={{ onContinueConversation: handleContinueConversation }}>
                          <IsResumableProvider value={isResumable}>
                          <LastTerminalReasonProvider value={state.snapshot?.lastTerminalReason}>
                            <Thread templateType={activeTemplateType} sessionId={sessionId} isForeground={isForegroundSession} lockToBottomRef={lockToBottomRef} turnDiffHistory={state.turnDiffHistory} onPendingQuestionsChange={onPendingQuestionsChange} pendingMessage={state.pendingMessage} pendingMessageEntries={state.pendingMessageEntries} onClearPendingMessage={onClearPendingMessage} injectRestore={state.injectRestore} onRemoveInjectMessage={removeInjectMessageRestoringFiles} composerEnterSends={composerEnterSends} centerComposer={centerComposer} />
                          </LastTerminalReasonProvider>
                          </IsResumableProvider>
                          </ContinueConversationProvider>
                        </A2uiProviderHost>
                      </Suspense>
                    ) : (
                      <ContinueConversationProvider value={{ onContinueConversation: handleContinueConversation }}>
                      <IsResumableProvider value={isResumable}>
                      <LastTerminalReasonProvider value={state.snapshot?.lastTerminalReason}>
                        <Thread templateType={activeTemplateType} sessionId={sessionId} isForeground={isForegroundSession} lockToBottomRef={lockToBottomRef} turnDiffHistory={state.turnDiffHistory} onPendingQuestionsChange={onPendingQuestionsChange} pendingMessage={state.pendingMessage} pendingMessageEntries={state.pendingMessageEntries} onClearPendingMessage={onClearPendingMessage} injectRestore={state.injectRestore} onRemoveInjectMessage={removeInjectMessageRestoringFiles} composerEnterSends={composerEnterSends} centerComposer={centerComposer} />
                      </LastTerminalReasonProvider>
                      </IsResumableProvider>
                      </ContinueConversationProvider>
                    )}
                  </ComposerAttachmentPickerProvider>
                  </AgentChangesContext.Provider>
                  </SessionChangeFiguresContext.Provider>
                  </ViewSessionContext.Provider>
                  </SessionRailContext.Provider>
                  </SessionCardsPopoverContext.Provider>
                  </ComposerHintContext.Provider>
                  </TurnBoardContext.Provider>
                  </SessionProposalsContext.Provider>
                  </CodeReviewProvider>
                  </ModUiContext.Provider>
                  </SlashCommandsProvider>
                  </PermissionAskContext.Provider>
                  </EnterPlanApprovalContext.Provider>
                  </PlanPanelContext.Provider>
                  </ProjectFolderProvider>
                  </PermissionModeProvider>
                </SnapshotBlocksComposerInputProvider>
                </AwaitingOwnerApprovalProvider>
                </UnreadSettingsProvider>
                </ArchivedSessionProvider>
                </SnapshotNeedsAnswerProvider>
                </SessionBusyProvider>
</ComposerCancelStateProvider>
                </SessionEffortProvider>
                </ComposerModelCapabilitiesProvider>
              </TokenUsageProvider>
            </main>
            </div>
            {/*
              Loading overlay: while s.thread.isEmpty AND shouldShowLoadingSkeleton, which is false for
              an empty new thread and for a delivered transcript with no renderable messages.
            */}
            <LoadingSkeletonReport sessionId={threadSessionId} loading={showLoadingSkeleton} />
            {showLoadingSkeleton && (
              <AuiIf condition={(s) => s.thread.isEmpty}>
                <div
                  className="absolute inset-0 z-30 flex flex-col bg-background"
                  style={{
                    ["--thread-max-width" as string]: "44rem",
                  }}
                >
                  <ThreadWelcome />
                </div>
              </AuiIf>
            )}
          </div>
          {providerPrompt !== null && (
            <ProviderMissingDialog
              pendingText={providerPrompt}
              resources={providerPromptResources}
              onClose={() => setProviderPrompt(null)}
              onOpenSettings={openSettings ? handleOpenSettings : undefined}
            />
          )}
          {composerInsert && <ComposerTextInsert insert={composerInsert} />}
          {restoreComposerText !== null && (
            <ComposerTextRestore
              text={restoreComposerText}
              onDone={clearRestoreComposerText}
            />
          )}
          <ForcedProjectFolderDialog
            snapshot={state.snapshot}
            threadSessionId={threadSessionId}
            activeSessionId={activeSessionId}
            onOpenProjectFolder={onOpenProjectFolder}
            onSelectProjectFolder={onSelectProjectFolder}
            onDeleteThread={onDeleteThread}
          />
          {continueInCodeCall && (
            <WorkspaceProjectFolderDialog
              onOpenFolder={() => finishContinueInCode({ pick: true })}
              onSelectFolder={path => void finishContinueInCode({ path })}
              onCancel={() => setContinueInCodeCall(null)}
              cancelLabel={t('continueInCode.cancel')}
            />
          )}
        </TooltipProvider>
      </ToolCallDetailProvider>
      </ChapterMarksProvider>
      </ComposerPassagesProvider>
      </FilePathContext.Provider>
      </ShellCommandContext.Provider>
      </RightPanelContentContext.Provider>
      </SessionConnectorsContext.Provider>
      </BackgroundTasksContext.Provider>
      </MessageActionsContext.Provider>
      </HistoryContentWindowContext.Provider>
    </AssistantRuntimeProvider>
    </ComposerSendHoldContext.Provider>
    </ComposerDeliveryContext.Provider>
    </RouteNamesContext.Provider>
  )
}

// Re-exported to keep this module's public surface unchanged after the
// component split; `Sidebar` and `SessionListItem` now live in ./Sidebar.
export { Sidebar, SessionListBody, type SessionListItem } from './Sidebar'
