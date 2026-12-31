import { Suspense, type ComponentProps, type ReactNode } from 'react'
import { AssistantUiThread } from './AssistantUiThread'
import { ThreadErrorBoundary } from './ThreadErrorBoundary'
import { CliSessionView } from './coldUi'
import { countRunning } from './backgroundSubAgents'
import { threadMount } from './sideChat'
import { getTemplateTitle } from '../../prompting/templateCatalog'
import type { BrowserRuntimeClientState } from './BrowserRuntimeClient'
import type { SessionBoundActions } from './useMultiSessionClients'
import type { SessionMessageCallbacks } from './sessionMessageCallbacks'
import type { SidePaneKind } from './layout/paneLayout'
import type { TranslateFn } from './i18n/translate'
import type { NexusTaskSummaryRow } from '../bridge/protocol/ui'

type ThreadProps = ComponentProps<typeof AssistantUiThread>

/**
 * Contract: the shell values one conversation reads. Each is handed to the
 * thread as-is, so a value's identity is the identity the shell holds.
 */
export interface ShellSessionThreadInputs {
  activeSessionId: string
  /** The session of a running voice conversation: it sends for itself while off screen (F-24). */
  voiceCallSession: string | null
  sessionActionsFor: (sessionId: string) => SessionBoundActions
  sessionStates: ReadonlyMap<string, BrowserRuntimeClientState>
  activeState: BrowserRuntimeClientState
  getSessionMessageCallbacks: (sessionId: string) => SessionMessageCallbacks
  cliSessions: ReadonlyMap<string, { cli: string; type: string }>
  runtimeConnection: ThreadProps['runtimeConnection']
  openTerminalLink: (url: string) => void
  t: TranslateFn
  shutdownSessionIds: ReadonlySet<string>
  submitPrompt: ThreadProps['submitPrompt']
  submitActionMessage: ThreadProps['submitActionMessage']
  continueConversation: ThreadProps['continueConversation']
  submitComposerMessage: ThreadProps['submitComposerMessage']
  pickComposerAttachmentFiles: ThreadProps['onPickAttachmentFiles']
  submitToolResult: ThreadProps['submitToolResult']
  loadToolCallDetail: ThreadProps['loadToolCallDetail']
  loadTurnDiffDetail: ThreadProps['loadTurnDiffDetail']
  interrupt: ThreadProps['interrupt']
  setPermissionMode: ThreadProps['setPermissionMode']
  setSkipDangerousMode: ThreadProps['setSkipDangerousMode']
  clearPendingMessage: ThreadProps['onClearPendingMessage']
  removeInjectMessage: ThreadProps['onRemoveInjectMessage']
  resolveToolUseConfirm: ThreadProps['resolveToolUseConfirm']
  clearPlanApproval: ThreadProps['clearPlanApproval']
  rejectPlanApproval: ThreadProps['rejectPlanApproval']
  sessionItems: ThreadProps['sessions']
  /** Archive (`true`) or unarchive a session. (F-36) */
  handleArchiveThread: (sessionId: string, archived: boolean) => void
  handleOpenBackgroundTasks: ThreadProps['onOpenBackgroundTasks']
  subAgentRowsForSession: (sessionId: string) => NexusTaskSummaryRow[]
  handleStopBackgroundTask: ThreadProps['onStopBackgroundTask']
  handleOpenBackgroundTasksList: ThreadProps['onOpenBackgroundTasksList']
  /** Opens a side pane; absent where the shell has none, and their entry points hide. */
  openSidePane?: (kind: SidePaneKind) => void
  openFile: ThreadProps['onOpenFileInPanel']
  openTerminalInPanel: ThreadProps['onOpenTerminalInPanel']
  statFilePaths: ThreadProps['statFilePaths']
  openDiffInPanel: ThreadProps['onOpenDiffInPanel']
  openSkillInPanel: ThreadProps['onOpenSkillInPanel']
  focusSession: ThreadProps['onSwitchThread']
  retitleSession: ThreadProps['onRenameThread']
  handlePendingQuestionsChange: ThreadProps['onPendingQuestionsChange']
  openNewSession: ThreadProps['onNewThread']
  handleOpenSettings: ThreadProps['openSettings']
  handleOpenPluginSettings: ThreadProps['onOpenPluginSettings']
  modPanesDocked: ThreadProps['modPanesDocked']
  sessionCardsDocked: ThreadProps['sessionCardsDocked']
  sessionCardsFit: boolean
  sessionCardsPopoverOpen: boolean
  closeSessionCardsPopover: ThreadProps['onSessionCardsPopoverClose']
  handleAdoptDefaultSelection: ThreadProps['onAdoptDefaultSelection']
  handleChooseModel: ThreadProps['onChooseModel']
  globalDefaultSelection?: ThreadProps['defaultModel']
  handleUseDefaultModel: ThreadProps['onUseDefaultModel']
  handleSessionSelectModel: ThreadProps['onSelectSessionModel']
  handleSetAutoCompactWindow: ThreadProps['onSetAutoCompactWindow']
  loadContextPanelForSession: ThreadProps['loadContextPanel']
  pickFolder?: ThreadProps['pickFolder']
  handleSelectProjectFolder: ThreadProps['onSelectProjectFolder']
  handleOpenProjectFolder: ThreadProps['onOpenProjectFolder']
  handleChatInstead: ThreadProps['onChatInstead']
  handleRevealProjectFolder: ThreadProps['onRevealProjectFolder']
  sessionDraftBySessionId: ReadonlyMap<string, string>
  composerInsert: { sessionId: string; text: string; nonce: number } | null
  handleComposerEdit: ThreadProps['onComposerEdit']
  composerEnterSends?: ThreadProps['composerEnterSends']
  interceptComposerText?: ThreadProps['interceptComposerText']
}

// One session's conversation: in the chat slot (shown when active, kept
// mounted hidden otherwise) or in the Side chats pane (`inPane`), where its
// actions are bound to it rather than to the active session (F-36).
// A plain render function, not a component: the shell calls it inline, so the
// element tree is the one the shell would build itself.
export function renderShellSessionThread(
  inputs: ShellSessionThreadInputs,
  sessionId: string,
  inPane: boolean,
): ReactNode {
  const {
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
    handleSetAutoCompactWindow, loadContextPanelForSession, pickFolder, handleSelectProjectFolder, handleOpenProjectFolder,
    handleChatInstead,
    handleRevealProjectFolder, sessionDraftBySessionId, composerInsert, handleComposerEdit,
    composerEnterSends, interceptComposerText,
  } = inputs
  const isActive = inPane || sessionId === activeSessionId
  const ownsSubmits = inPane || sessionId === voiceCallSession
  const bound = ownsSubmits ? sessionActionsFor(sessionId) : null
  const mount = threadMount(sessionId, inPane, activeSessionId)
        const state = sessionStates.get(sessionId) ?? activeState
        const messageCallbacks = getSessionMessageCallbacks(sessionId)
        const cliSession = cliSessions.get(sessionId)
        return (
          <section
            key={sessionId}
            // Scope for the attention reveal: every mounted thread is in the
            // DOM at once, so the reveal must find THIS session's control.
            data-session-section={sessionId}
            style={{
              height: '100%',
              flex: isActive ? 1 : undefined,
              // A maximized Right Panel covers the conversation: hide it the
              // same way an inactive session is hidden (display none keeps
              // the thread mounted, so restoring is a paint toggle).
              display: isActive ? 'flex' : 'none',
              // A row-flex item: without it the section cannot narrow below a
              // terminal's drawn width, and the emulator refits a few columns at a time.
              minWidth: 0,
            }}
          >
            <div className="flex h-full min-w-0 flex-1">
            {cliSession ? (
              <Suspense fallback={null}>
                <CliSessionView
                  sessionId={sessionId}
                  cli={cliSession.cli}
                  name={getTemplateTitle(cliSession.type)}
                  runtimeConnection={runtimeConnection}
                  openLink={openTerminalLink}
                />
              </Suspense>
            ) : (
            <ThreadErrorBoundary sessionId={sessionId} t={t}>
              <AssistantUiThread
                state={state}
                readOnly={shutdownSessionIds.has(sessionId)}
                threadSessionId={sessionId}
                onUnarchive={
                  sessionItems?.find(item => item.sessionId === sessionId)?.archived
                    ? () => handleArchiveThread(sessionId, false)
                    : undefined
                }
                submitPrompt={bound?.submitPrompt ?? submitPrompt}
                submitActionMessage={bound?.submitActionMessage ?? submitActionMessage}
                continueConversation={bound?.continueConversation ?? continueConversation}
                submitComposerMessage={bound?.submitComposerMessage ?? submitComposerMessage}
                interceptComposerText={interceptComposerText}
                onPickAttachmentFiles={pickComposerAttachmentFiles}
                submitToolResult={bound?.submitToolResult ?? submitToolResult}
                loadToolCallDetail={bound?.loadToolCallDetail ?? loadToolCallDetail}
                loadTurnDiffDetail={loadTurnDiffDetail}
                interrupt={bound?.interrupt ?? interrupt}
                setPermissionMode={bound?.setPermissionMode ?? setPermissionMode}
                setSkipDangerousMode={bound?.setSkipDangerousMode ?? setSkipDangerousMode}
                onClearPendingMessage={bound?.clearPendingMessage ?? clearPendingMessage}
                onRemoveInjectMessage={bound?.removeInjectMessage ?? removeInjectMessage}
                resolveToolUseConfirm={bound?.resolveToolUseConfirm ?? resolveToolUseConfirm}
                clearPlanApproval={bound?.clearPlanApproval ?? clearPlanApproval}
                rejectPlanApproval={bound?.rejectPlanApproval ?? rejectPlanApproval}
                sessions={sessionItems}
                activeSessionId={mount.foregroundSessionId}
                sendSessionId={ownsSubmits ? sessionId : undefined}
                onOpenBackgroundTasks={handleOpenBackgroundTasks}
                // THIS session's running background tasks (not the active
                // session's) — each mounted thread shows its own footer
                // "still working" indicator.
                runningBackgroundTaskCount={countRunning(subAgentRowsForSession(sessionId))}
                backgroundTaskRows={subAgentRowsForSession(sessionId)}
                onStopBackgroundTask={handleStopBackgroundTask}
                onOpenBackgroundTasksList={handleOpenBackgroundTasksList}
                onOpenPlanPanel={openSidePane ? () => openSidePane('plan') : undefined}
                onOpenFileInPanel={openFile}
                onOpenTerminalInPanel={openTerminalInPanel}
                statFilePaths={statFilePaths}
                onOpenDiffInPanel={openDiffInPanel}
                onOpenSkillInPanel={openSkillInPanel}
                onSwitchThread={focusSession}
                onRenameThread={retitleSession}
                onForkFromMessage={messageCallbacks.onFork}
                onForkAfterMessage={messageCallbacks.onForkAfter}
                onSendInForkedSession={messageCallbacks.onSendInFork}
                onContinueInCode={messageCallbacks.onContinueInCode}
                onRewindToMessage={messageCallbacks.onRewind}
                onEditFromMessage={messageCallbacks.onEdit}
                onStartSideChat={inPane ? undefined : messageCallbacks.onStartSideChat}
                onPendingQuestionsChange={handlePendingQuestionsChange}
                onNewThread={openNewSession}
                openSettings={mount.lightControls ? undefined : handleOpenSettings}
                onOpenPluginSettings={handleOpenPluginSettings}
                modPanesDocked={modPanesDocked}
                sessionCardsDocked={mount.sessionCards && sessionCardsDocked}
                sessionCardsPopoverOpen={mount.sessionCards && isActive && !sessionCardsFit && sessionCardsPopoverOpen}
                onSessionCardsPopoverClose={closeSessionCardsPopover}
                runtimeConnection={runtimeConnection}
                // Beside or behind the shown session it heals its own model, never that session's.
                onAdoptDefaultSelection={sessionId === activeSessionId ? handleAdoptDefaultSelection : bound?.adoptDefaultSelection ?? handleAdoptDefaultSelection}
                onChooseModel={sessionId === activeSessionId && !mount.lightControls ? handleChooseModel : undefined}
                defaultModel={globalDefaultSelection}
                onUseDefaultModel={sessionId === activeSessionId ? handleUseDefaultModel : bound?.adoptDefaultSelection}
                onSelectSessionModel={mount.lightControls ? undefined : handleSessionSelectModel}
                onSetAutoCompactWindow={handleSetAutoCompactWindow}
                loadContextPanel={loadContextPanelForSession}
                pickFolder={mount.lightControls ? undefined : pickFolder}
                onSelectProjectFolder={mount.lightControls ? undefined : handleSelectProjectFolder}
                onOpenProjectFolder={mount.lightControls ? undefined : handleOpenProjectFolder}
                onChatInstead={mount.lightControls ? undefined : handleChatInstead}
                onRevealProjectFolder={mount.lightControls ? undefined : handleRevealProjectFolder}
                onOpenExternalUrl={mount.lightControls ? undefined : openTerminalLink}
                onOpenTerminalPane={mount.lightControls || !openSidePane ? undefined : () => openSidePane('terminal')}
                initialComposerDraft={sessionDraftBySessionId.get(sessionId)}
                composerInsert={composerInsert?.sessionId === sessionId ? composerInsert : null}
                onComposerEdit={handleComposerEdit}
                composerEnterSends={composerEnterSends}
              />
            </ThreadErrorBoundary>
            )}
            </div>
          </section>
        )
}
