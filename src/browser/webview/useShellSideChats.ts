import { useMemo, useEffect, useRef, type RefObject, type Dispatch, type SetStateAction } from 'react'
import { sideChatsOf, pickSideChat } from './sideChat'
import type { SidePaneKind } from './layout/paneLayout'
import {
  createShellHandleSelectSideChat,
  createShellHandleAddSideChat,
  createShellHandleStartSideChat,
  createShellHandleDetachSideChat,
  createShellHandleArchiveSideChat,
} from './shellSelectionActions'
import type { useSessionManager, LocalSessionEntry } from './useSessionManager'
import type { SessionListChannel } from '../runtimeClient/sessionListChannel'
import type { SessionListItem } from './Sidebar'
import type { BrowserRuntimeClientState } from './browserRuntimeClientState'

export interface ShellSideChatsInputs {
  sessionChannelRef: RefObject<SessionListChannel | null>
  handleArchiveThread: (sessionId: string, archived: boolean) => void
  activeSessionId: string
  sessions: LocalSessionEntry[]
  forkSession: ReturnType<typeof useSessionManager>['forkSession']
  setShownSideChatId: Dispatch<SetStateAction<string | null>>
  sideChatSelection: ReadonlyMap<string, string>
  setSideChatSelection: Dispatch<SetStateAction<ReadonlyMap<string, string>>>
  sessionStates: ReadonlyMap<string, BrowserRuntimeClientState>
  activeSessionIdRef: RefObject<string>
  openPanes: SidePaneKind[]
  allSessionItems: SessionListItem[]
}

/** The active session's side chats (F-36): which one the Side chats pane shows, and its add, start, detach and archive actions. */
export function useShellSideChats({
  sessionChannelRef, handleArchiveThread, activeSessionId, sessions, forkSession,
  setShownSideChatId, sideChatSelection, setSideChatSelection, sessionStates, activeSessionIdRef,
  openPanes, allSessionItems,
}: ShellSideChatsInputs) {
  // The active session's side chats, the one its pane shows, and the pane's
  // attention mark (F-36). The shown id settles through state so the mounted
  // set below the hook can follow it.
  const activeSideChats = useMemo(
    () => sideChatsOf(allSessionItems, activeSessionId),
    [allSessionItems, activeSessionId],
  )
  const wantedSideChatId = openPanes.includes('sidechat')
    ? pickSideChat(activeSideChats, sideChatSelection.get(activeSessionId))
    : null
  useEffect(() => {
    setShownSideChatId(wantedSideChatId)
  }, [wantedSideChatId])
  const sideChatPaneAttention = useMemo(
    () => new Set<SidePaneKind>(activeSideChats.some(item => item.needsAnswer) ? ['sidechat'] : []),
    [activeSideChats],
  )
  const canAddSideChat =
    (sessions.find(s => s.sessionId === activeSessionId)?.messageCount ?? 0) > 0
  const handleSelectSideChat = useMemo(
    () => createShellHandleSelectSideChat(activeSessionIdRef, setSideChatSelection),
    [],
  )
  // `+`: a side chat cut at the conversation's end, nothing in its composer.
  const handleAddSideChat = useMemo(
    () => createShellHandleAddSideChat(activeSessionIdRef, forkSession),
    [forkSession],
  )
  // The selection toolbar: a side chat cut at the selected row, the selection
  // quoted in its composer.
  // Read through a ref: the states map changes on every stream delta, and the
  // callback's identity keys every mounted thread's memo.
  const sessionStatesRef = useRef(sessionStates)
  sessionStatesRef.current = sessionStates
  const handleStartSideChat = useMemo(
    () => createShellHandleStartSideChat(sessionStatesRef, forkSession),
    [forkSession],
  )
  const handleDetachSideChat = useMemo(
    () => createShellHandleDetachSideChat(sessionChannelRef),
    [],
  )
  // Closing a side chat archives it; Archived lists it, naming its parent.
  const handleArchiveSideChat = useMemo(
    () => createShellHandleArchiveSideChat(handleArchiveThread),
    [handleArchiveThread],
  )
  return {
    activeSideChats, sideChatPaneAttention, canAddSideChat, handleSelectSideChat,
    handleAddSideChat, handleStartSideChat, handleDetachSideChat, handleArchiveSideChat,
  }
}
