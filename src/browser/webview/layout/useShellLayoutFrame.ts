import {
  useMemo,
  useState,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
  type RefObject,
  type ActionDispatch,
} from 'react'
import { sideRegionMetrics } from './paneGeometry'
import { resolveShellLayout, rightPanelWantWidth } from './shellLayout'
import { RIGHT_PANEL_MIN_WIDTH_PX, PANE_GUTTER_PX } from './layoutConstants'
import {
  type PaneLayout,
  type SidePaneKind,
  paneWeightFor,
  CHAT_WEIGHT as PANE_CHAT_WEIGHT,
  type SessionPaneRecord,
} from './paneLayout'
import { useSessionCardPrefs } from '@/components/assistant-ui/session-card-stack'
import { createShellHandleToggleSessionCards, createShellCloseSessionCardsPopover } from '../shellTaskActions'
import type { RightPanelPresence, RightPanelPresenceEvent } from './rightPanelPresence'
import type { SessionLayoutsSnapshot } from './sessionLayouts'

export interface ShellLayoutFrameInputs {
  activeSessionId: string
  sidebarCollapsed: boolean
  setSidebarPeek: Dispatch<SetStateAction<boolean>>
  sidebarPeek: boolean
  sidebarHiddenRef: RefObject<boolean>
  sidebarRailRef: RefObject<boolean>
  rightPanelPresence: RightPanelPresence
  presentRightPanel: ActionDispatch<[event: RightPanelPresenceEvent]>
  sessionAreaWidth: number
  sidebarWidth: number
  sessionLayouts: SessionLayoutsSnapshot
  paneLayout: PaneLayout
  openPanes: SidePaneKind[]
  paneMaximized: SidePaneKind | null
  sideVisible: boolean
  rowWidthForRef: RefObject<(layout: PaneLayout) => number | null>
  updatePaneRecord: (fn: (prev: SessionPaneRecord) => SessionPaneRecord, sessionId?: string) => void
  agentOpenRightPanelRef: RefObject<(view: SidePaneKind) => void>
}

/** The shell's drawn layout for the session area's width (F-9): sidebar form, side region, session cards, and the sidebar rail's peek. */
export function useShellLayoutFrame({
  activeSessionId, sidebarCollapsed, setSidebarPeek, sidebarPeek, sidebarHiddenRef, sidebarRailRef,
  rightPanelPresence, presentRightPanel, sessionAreaWidth, sidebarWidth, sessionLayouts,
  paneLayout, openPanes, paneMaximized, sideVisible, rowWidthForRef, updatePaneRecord,
  agentOpenRightPanelRef,
}: ShellLayoutFrameInputs) {
  // The side region as the cascade sees it: its minimum is its root-row
  // children's minimums plus gutters, its share the side weights over all
  // weights; a settled float holds its own share while its pane stays in
  // front (never saved).
  const sideMetrics = useMemo(() => sideRegionMetrics(paneLayout), [paneLayout])
  const frontPane = openPanes[0] ?? null
  const rightPanelHold = rightPanelPresence.hold
  const sideShareNow =
    rightPanelHold && frontPane !== null && rightPanelHold.kind === frontPane
      ? rightPanelHold.share
      : sideMetrics.share
  const rightPanelFloat = rightPanelPresence.float
  // The drawn layout for this width (F-9): sidebar form, the side region's
  // drawn width beside the chat's slot (the slot yields first, the chat's
  // content keeps its floor under the region), and where the card stack goes.
  const shellLayout = resolveShellLayout({
    areaW: sessionAreaWidth,
    sidebar: { collapsed: sidebarCollapsed, width: sidebarWidth },
    panel: {
      visible: sideVisible,
      maximized: paneMaximized !== null,
      share: sideShareNow,
      minWidth: Math.max(RIGHT_PANEL_MIN_WIDTH_PX, sideMetrics.minWidth),
      maxWidth: Number.POSITIVE_INFINITY,
      floatWidth: sideVisible ? rightPanelFloat?.width ?? null : null,
      gutter: PANE_GUTTER_PX,
    },
  })
  rowWidthForRef.current = (layout: PaneLayout) => {
    const metrics = sideRegionMetrics(layout)
    if (metrics.count === 0) return null
    const drawn = resolveShellLayout({
      areaW: sessionAreaWidth,
      sidebar: { collapsed: sidebarCollapsed, width: sidebarWidth },
      panel: {
        visible: true,
        maximized: false,
        share: metrics.share,
        minWidth: Math.max(RIGHT_PANEL_MIN_WIDTH_PX, metrics.minWidth),
        maxWidth: Number.POSITIVE_INFINITY,
        floatWidth: null,
        gutter: PANE_GUTTER_PX,
      },
    })
    return drawn.panel === 'beside' ? drawn.chatW + drawn.panelW : null
  }
  const sidebarHidden = shellLayout.sidebar === 'hidden'
  // The card stack docks only where it fits and the person has it shown;
  // where it does not fit, the topbar toggle opens the cards as a popover.
  const [sessionCardPrefs, writeSessionCardPrefs] = useSessionCardPrefs()
  const sessionCardsFit = shellLayout.stack === 'docked'
  const sessionCardsDocked = sessionCardsFit && sessionCardPrefs.shown
  const [sessionCardsPopoverOpen, setSessionCardsPopoverOpen] = useState(false)
  useEffect(() => {
    setSessionCardsPopoverOpen(false)
  }, [sessionCardsFit, activeSessionId])
  const handleToggleSessionCards = useMemo(
    () => createShellHandleToggleSessionCards(paneMaximized, updatePaneRecord, sessionCardsFit, writeSessionCardPrefs, sessionCardPrefs, setSessionCardsPopoverOpen),
    [
    paneMaximized,
    updatePaneRecord,
    sessionCardsFit,
    sessionCardPrefs,
    writeSessionCardPrefs,
  ],
  )
  const closeSessionCardsPopover = useMemo(
    () => createShellCloseSessionCardsPopover(setSessionCardsPopoverOpen),
    [],
  )
  sidebarHiddenRef.current = sidebarHidden
  const sidebarRail = !sidebarHidden && shellLayout.sidebar === 'rail'
  sidebarRailRef.current = sidebarRail
  const rightPanelFloating = shellLayout.panel === 'float'
  // The room a docked region splits with the chat: beside, both widths;
  // otherwise the chat's width less the gutter the region would take.
  const rightPanelRoom =
    shellLayout.chatW + shellLayout.panelW - (shellLayout.panel === 'beside' ? 0 : PANE_GUTTER_PX)
  useEffect(() => {
    presentRightPanel({ type: 'resize', areaW: sessionAreaWidth, room: rightPanelRoom })
  }, [sessionAreaWidth, rightPanelRoom])
  // The agent opening a pane while the region is closed floats it over the
  // spare width at the transcript's end, measured here.
  agentOpenRightPanelRef.current = (view: SidePaneKind) => {
    const panelOpen = sideVisible
    const section = panelOpen
      ? null
      : document.querySelector(`[data-session-section="${CSS.escape(activeSessionId)}"]`)
    const column = section?.querySelector('.aui-thread-viewport-footer')
    const weight = paneWeightFor(view, sessionLayouts.weights)
    presentRightPanel({
      type: 'agentOpen',
      view,
      sessionId: activeSessionId,
      panelOpen,
      spare:
        section && column
          ? Math.floor(section.getBoundingClientRect().right - column.getBoundingClientRect().right)
          : null,
      dockedWidth: rightPanelWantWidth(
        weight / (PANE_CHAT_WEIGHT + weight),
        rightPanelRoom,
        RIGHT_PANEL_MIN_WIDTH_PX,
        Number.POSITIVE_INFINITY,
      ),
      areaW: sessionAreaWidth,
    })
  }
  // The person's next input settles the float: a press (after its click
  // lands, so nothing moves under it), a key, a wheel.
  useEffect(() => {
    if (!rightPanelFloating) return
    const settle = () => presentRightPanel({ type: 'input' })
    const settleAfterClick = () => window.setTimeout(settle, 0)
    document.addEventListener('pointerup', settleAfterClick, true)
    document.addEventListener('keydown', settle, true)
    document.addEventListener('wheel', settle, { capture: true, passive: true })
    return () => {
      document.removeEventListener('pointerup', settleAfterClick, true)
      document.removeEventListener('keydown', settle, true)
      document.removeEventListener('wheel', settle, true)
    }
  }, [rightPanelFloating])
  useEffect(() => {
    setSidebarPeek(false)
  }, [shellLayout.sidebar])
  // The rail coming back from its peek snaps to its width: easing it in the
  // flow would push the chat over and back.
  const sidebarPeekShownRef = useRef(sidebarPeek)
  const railPeekClosing = sidebarRail && sidebarPeekShownRef.current && !sidebarPeek
  useEffect(() => {
    sidebarPeekShownRef.current = sidebarPeek
  }, [sidebarPeek])
  return {
    shellLayout, sidebarHidden, sessionCardPrefs, sessionCardsFit, sessionCardsDocked,
    sessionCardsPopoverOpen, handleToggleSessionCards, closeSessionCardsPopover, sidebarRail,
    railPeekClosing,
  }
}
