import {
  useState,
  useMemo,
  useRef,
  useEffect,
  type Dispatch,
  type SetStateAction,
  type ActionDispatch,
  type RefObject,
} from 'react'
import {
  createShellSetModsPaneDismissedFor,
  createShellClosePaneFor,
  createShellOpenBrowserTab,
  createShellActivateBrowserTab,
  createShellCloseBrowserTab,
  createShellNavigateBrowserTab,
  createShellShowPictureTab,
  createShellTogglePane,
  createShellHandleResetLayout,
  createShellCommitPaneResize,
  createShellCommitPaneMove,
  createShellUpdatePaneUi,
  type PaneSessionUi,
} from '../shellPaneActions'
import { followBrowserTabs, type SidePaneKind, type SessionPaneRecord } from './paneLayout'
import type { BrowserBridgeTransport } from '../../bridge/browserBridgeProtocol'
import type { SessionLayoutsStore } from './sessionLayouts'
import type { RightPanelPresenceEvent } from './rightPanelPresence'
import type { OpenSidePane } from '../openSidePane'

export interface ShellPaneActionsInputs {
  hostBridgeTransport: BrowserBridgeTransport
  activeSessionId: string
  setBackgroundTaskFocusSessionId: Dispatch<SetStateAction<string | null>>
  presentRightPanel: ActionDispatch<[event: RightPanelPresenceEvent]>
  sessionTabCounts: ReadonlyMap<string, { nexus: number; total: number; }>
  setPictureTabs: Dispatch<SetStateAction<ReadonlyMap<string, number>>>
  sessionLayoutsStore: SessionLayoutsStore
  setPaneSessionUi: Dispatch<SetStateAction<Map<string, PaneSessionUi>>>
  activeSessionIdRef: RefObject<string>
  sessionTabCountsRef: RefObject<ReadonlyMap<string, { nexus: number; total: number; }>>
  readPaneRecord: (sessionId: string) => SessionPaneRecord
  activeCliRef: RefObject<string | undefined>
  focusedPaneRef: RefObject<Map<string, SidePaneKind>>
  lastClosedPaneRef: RefObject<Map<string, SidePaneKind>>
  updatePaneRecord: (fn: (prev: SessionPaneRecord) => SessionPaneRecord, sessionId?: string) => void
  focusPane: (kind: SidePaneKind) => void
  openSidePane: OpenSidePane
}

/** The side panes' actions for the shell (F-9): close, toggle, reset, resize and move, the browser pane's tabs, and following new host tabs. */
export function useShellPaneActions({
  hostBridgeTransport, activeSessionId, setBackgroundTaskFocusSessionId, presentRightPanel,
  sessionTabCounts, setPictureTabs, sessionLayoutsStore, setPaneSessionUi, activeSessionIdRef,
  sessionTabCountsRef, readPaneRecord, activeCliRef, focusedPaneRef, lastClosedPaneRef,
  updatePaneRecord, focusPane, openSidePane,
}: ShellPaneActionsInputs) {
  // The sessions whose Plugins pane the person closed: a mod's own open
  // waits there until the person opens the pane or asks for a pane.
  const [modsPaneDismissed, setModsPaneDismissed] = useState<ReadonlySet<string>>(() => new Set())
  const setModsPaneDismissedFor = useMemo(
    () => createShellSetModsPaneDismissedFor(setModsPaneDismissed),
    [],
  )
  const closePaneFor = useMemo(
    () => createShellClosePaneFor(activeSessionIdRef, readPaneRecord, updatePaneRecord, lastClosedPaneRef, focusedPaneRef, sessionTabCountsRef, setModsPaneDismissedFor),
    [updatePaneRecord, readPaneRecord, setModsPaneDismissedFor],
  )
  /** A new session-owned tab inside the browser pane: the host creates it in
   *  this window; the count change then places the pane (`followBrowserTabs`). */
  const openBrowserTab = useMemo(
    () => createShellOpenBrowserTab(updatePaneRecord, hostBridgeTransport),
    [updatePaneRecord, hostBridgeTransport],
  )
  /** The strip's tab press, close and the address field: each acts on one of
   *  this session's tabs; a refused one (the tab just closed) is left alone. */
  const activateBrowserTab = useMemo(
    () => createShellActivateBrowserTab(activeSessionId, hostBridgeTransport),
    [hostBridgeTransport, activeSessionId],
  )
  const closeBrowserTab = useMemo(
    () => createShellCloseBrowserTab(activeSessionId, hostBridgeTransport),
    [hostBridgeTransport, activeSessionId],
  )
  const navigateBrowserTab = useMemo(
    () => createShellNavigateBrowserTab(activeSessionId, hostBridgeTransport),
    [hostBridgeTransport, activeSessionId],
  )
  /** On a paired device a tab press picks the tab whose pictures the pane shows. */
  const showPictureTab = useMemo(
    () => createShellShowPictureTab(activeSessionId, setPictureTabs),
    [activeSessionId],
  )
  /** The topbar toggle (`paneToggleAction` against the drawn record). */
  const togglePane = useMemo(
    () => createShellTogglePane(activeSessionIdRef, activeCliRef, setBackgroundTaskFocusSessionId, readPaneRecord, sessionTabCountsRef, openBrowserTab, setModsPaneDismissedFor, openSidePane, updatePaneRecord, focusPane, closePaneFor),
    [readPaneRecord, openSidePane, closePaneFor, updatePaneRecord, focusPane, openBrowserTab, setModsPaneDismissedFor],
  )
  // The browser pane follows each session's tab count: a change above zero
  // places it (unless closed at that count), zero leaves it to the prune.
  const prevTabCountsRef = useRef<ReadonlyMap<string, { nexus: number; total: number }>>(new Map())
  useEffect(() => {
    const prev = prevTabCountsRef.current
    prevTabCountsRef.current = sessionTabCounts
    for (const [sessionId, counts] of sessionTabCounts) {
      const prevTabs = prev.get(sessionId)?.nexus ?? 0
      if (counts.nexus === prevTabs) continue
      updatePaneRecord(
        r =>
          followBrowserTabs(
            r,
            { prevTabs, nextTabs: counts.nexus },
            sessionLayoutsStore.getSnapshot().weights,
          ),
        sessionId,
      )
    }
  }, [sessionTabCounts, updatePaneRecord, sessionLayoutsStore])
  const handleResetLayout = useMemo(
    () => createShellHandleResetLayout(updatePaneRecord),
    [updatePaneRecord],
  )
  // A separator run ends in one commit: the session's layout, then the weight
  // of every pane sitting directly in the root row as what its kind opens at
  // next (a column's panes have none of their own); a held float share gives
  // way to the person's own sizing.
  const commitPaneResize = useMemo(
    () => createShellCommitPaneResize(updatePaneRecord, sessionLayoutsStore, presentRightPanel),
    [updatePaneRecord, sessionLayoutsStore],
  )
  // A drop on a zone or an arrow key at a pane's handle moves the pane: one
  // record write, nothing when the tree does not change.
  const commitPaneMove = useMemo(
    () => createShellCommitPaneMove(updatePaneRecord, sessionLayoutsStore),
    [updatePaneRecord, sessionLayoutsStore],
  )
  const updatePaneUi = useMemo(
    () => createShellUpdatePaneUi(setPaneSessionUi),
    [],
  )
  return {
    modsPaneDismissed, setModsPaneDismissedFor, closePaneFor, openBrowserTab, activateBrowserTab,
    closeBrowserTab, navigateBrowserTab, showPictureTab, togglePane, handleResetLayout,
    commitPaneResize, commitPaneMove, updatePaneUi,
  }
}
