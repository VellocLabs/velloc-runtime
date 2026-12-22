import { useRef, useMemo, type Dispatch, type SetStateAction, type RefObject } from 'react'
import {
  createShellHandleCopyTranscriptPath,
  createShellHandleDeleteThread,
  createShellHandleComposerEdit,
  createShellHandleSendInForkedSession,
  createShellHandleContinueInCode,
  createShellHandleForkAfterMessage,
  createShellHandleForkThread,
} from './shellThreadActions'
import { createSessionMessageCallbackFactory } from './sessionMessageCallbacks'
import type { useSessionManager, LocalSessionEntry } from './useSessionManager'
import type { useMultiSessionClients } from './useMultiSessionClients'
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import type { AppendMessage } from '@assistant-ui/react'
import type { createForkSendRegistry } from './forkSend'
import type { SessionLayoutsStore } from './layout/sessionLayouts'
import type { PaneSessionUi } from './shellPaneActions'
import type { SessionListItem } from './Sidebar'

export interface ShellThreadActionsInputs {
  hostBridgeTransport: BrowserBridgeTransport
  forkSendRegistry: ReturnType<typeof createForkSendRegistry<AppendMessage>>
  handleRewindFromMessage: (fromSessionId: string, cutUuid: string, moveCutMessageToDraft?: boolean) => void
  sessions: LocalSessionEntry[]
  deleteSession: ReturnType<typeof useSessionManager>['deleteSession']
  updateSessionMeta: ReturnType<typeof useSessionManager>['updateSessionMeta']
  forkSession: ReturnType<typeof useSessionManager>['forkSession']
  setMountedSessionIds: Dispatch<SetStateAction<string[]>>
  sidebarRailRef: RefObject<boolean>
  resolveSearchHomeDir: () => Promise<string>
  disposeClient: ReturnType<typeof useMultiSessionClients>['disposeClient']
  updateSessionMetadata: ReturnType<typeof useMultiSessionClients>['updateSessionMetadata']
  sessionLayoutsStore: SessionLayoutsStore
  setPaneSessionUi: Dispatch<SetStateAction<Map<string, PaneSessionUi>>>
  sessionItems: SessionListItem[]
  handleStartSideChat: (fromSessionId: string, cutUuid: string, selection: string) => void
}

/** Per-thread actions — delete, edit, fork, continue in Code — and the stable per-session message callbacks. */
export function useShellThreadActions({
  hostBridgeTransport, forkSendRegistry, handleRewindFromMessage, sessions, deleteSession,
  updateSessionMeta, forkSession, setMountedSessionIds, sidebarRailRef, resolveSearchHomeDir,
  disposeClient, updateSessionMetadata, sessionLayoutsStore, setPaneSessionUi, sessionItems,
  handleStartSideChat,
}: ShellThreadActionsInputs) {
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  const sessionItemsRef = useRef(sessionItems)
  sessionItemsRef.current = sessionItems
  const handleCopyTranscriptPath = useMemo(
    () => createShellHandleCopyTranscriptPath(resolveSearchHomeDir, sessionItemsRef),
    [resolveSearchHomeDir],
  )
  const handleDeleteThread = useMemo(
    () => createShellHandleDeleteThread(sessionsRef, disposeClient, sessionItemsRef, sidebarRailRef, deleteSession, setMountedSessionIds, sessionLayoutsStore, setPaneSessionUi),
    [disposeClient, deleteSession, sessionLayoutsStore],
  )

  const handleComposerEdit = useMemo(
    () => createShellHandleComposerEdit(updateSessionMeta, updateSessionMetadata),
    [updateSessionMeta, updateSessionMetadata],
  )

  // Stable per-session callbacks keep the memoized <AssistantUiThread> trees from
  // re-rendering (createSessionMessageCallbackFactory). "Send in a forked session": fork with
  // an inclusive cut; resolves false when no ack arrives, so the text returns to the composer.
  const handleSendInForkedSession = useMemo(
    () => createShellHandleSendInForkedSession(forkSendRegistry, forkSession),
    [forkSession, forkSendRegistry],
  )

  // "Continue in Code": fork a chat EXCLUSIVELY at the prompt that led to the
  // offer, as a `code` session bound to the chosen folder; the ack switches to
  // it and the prompt waits in its composer. Resolves false when no folder was
  // chosen. (F-17)
  const handleContinueInCode = useMemo(
    () => createShellHandleContinueInCode(hostBridgeTransport, forkSession),
    [forkSession, hostBridgeTransport],
  )

  // The message menu's "Fork from here" on a reply: an inclusive cut, the
  // copy's composer empty (F-22).
  const handleForkAfterMessage = useMemo(
    () => createShellHandleForkAfterMessage(forkSession),
    [forkSession],
  )

  // The sidebar's Fork: copy the whole conversation; the `session.forked` ack
  // switches to the copy.
  const handleForkThread = useMemo(
    () => createShellHandleForkThread(forkSession),
    [forkSession],
  )

  const getSessionMessageCallbacks = useMemo(
    () =>
      createSessionMessageCallbackFactory(
        forkSession,
        handleRewindFromMessage,
        handleSendInForkedSession,
        handleContinueInCode,
        handleStartSideChat,
        handleForkAfterMessage,
      ),
    [
      forkSession,
      handleRewindFromMessage,
      handleSendInForkedSession,
      handleContinueInCode,
      handleStartSideChat,
      handleForkAfterMessage,
    ],
  )
  return {
    sessionItemsRef, handleCopyTranscriptPath, handleDeleteThread, handleComposerEdit,
    handleForkThread, getSessionMessageCallbacks,
  }
}
