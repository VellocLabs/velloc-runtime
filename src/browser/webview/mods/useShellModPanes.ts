import { useState, useRef, useMemo, useEffect, type RefObject } from 'react'
import { useSessionModUi } from './useSessionModUi'
import { loadModPanesAsked } from '../layout/layoutStorage'
import {
  createShellWriteModPanesAsked,
  createShellBringModsPane,
  createShellHandleCloseModTab,
} from '../shellSettingsActions'
import {
  modsPanePlaces,
  type ModsPaneRow,
  newModPaneOpens,
  rememberAskedPanes,
  opensBringModsPane,
  modPaneOfKey,
} from '../layout/modsPane'
import {
  dropModsPane,
  hasPane,
  type PaneLayout,
  type SidePaneKind,
  type SessionPaneRecord,
} from '../layout/paneLayout'
import type { ModUiSeatPlaces } from '@/components/assistant-ui/mod-ui-context'
import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import type { SessionLayoutsStore } from '../layout/sessionLayouts'
import type { OpenSidePane } from '../openSidePane'
import type { CapabilityQuery } from '../useCan'

export interface ShellModPanesInputs {
  runtimeConnection: (() => Promise<RuntimeConnection>) | undefined
  runtimeCapabilities: CapabilityQuery
  activeSessionId: string
  sessionLayoutsStore: SessionLayoutsStore
  modPaneCountsRef: RefObject<Map<string, number>>
  modCellWidth: number
  modRowWidth: number
  modRowCells: number
  modPanesDocked: boolean
  readPaneRecord: (sessionId: string) => SessionPaneRecord
  paneLayout: PaneLayout
  paneMaximized: SidePaneKind | null
  openSidePane: OpenSidePane
  modsPaneDismissed: ReadonlySet<string>
  setModsPaneDismissedFor: (sessionId: string, dismissed: boolean) => void
  handleOpenPluginSettings: (plugin: string) => void
}

/** Mods' panes docked in the Plugins side pane (F-25): bringing the pane into the active session's layout and reporting its seat. */
export function useShellModPanes({
  runtimeConnection, runtimeCapabilities, activeSessionId, sessionLayoutsStore, modPaneCountsRef,
  modCellWidth, modRowWidth, modRowCells, modPanesDocked, readPaneRecord, paneLayout,
  paneMaximized, openSidePane, modsPaneDismissed, setModsPaneDismissedFor,
  handleOpenPluginSettings,
}: ShellModPanesInputs) {
  // Mods' panes dock in the Plugins side pane (F-25; `placement: 'dock'`),
  // one tab per pane, the runtime's `isShown` in front. The shell reads the
  // ACTIVE session's mod UI (the same per-session stores the thread reads)
  // to bring the pane into the layout on an open and to report the seat.
  const shellModUi = useSessionModUi(runtimeConnection, activeSessionId, {
    canListMods: runtimeCapabilities.can('mods', 'list'),
    onOpenPluginSettings: handleOpenPluginSettings,
    panesDocked: modPanesDocked,
  })
  // The panes the person asked for and has not closed by hand, across
  // sessions: from `REMEMBERED_FLOOR_CELLS` a mod's own open of one is placed.
  const [modPanesAsked, setModPanesAsked] = useState<readonly string[]>(loadModPanesAsked)
  const modPanesAskedRef = useRef(modPanesAsked)
  modPanesAskedRef.current = modPanesAsked
  const writeModPanesAsked = useMemo(
    () => createShellWriteModPanesAsked(modPanesAskedRef, setModPanesAsked),
    [],
  )
  const modsPlaces = modsPanePlaces({
    columns: modRowCells,
    dismissed: activeSessionId ? modsPaneDismissed.has(activeSessionId) : false,
  })
  const modsPlacesRef = useRef(modsPlaces)
  modsPlacesRef.current = modsPlaces
  const modRowWidthRef = useRef(0)
  modRowWidthRef.current = modRowWidth
  // Bring the Plugins pane into a session's layout: at its slot, else beside
  // the chat as wide as `columns` cells (a width the person dragged wins);
  // `forward` also shows it over a pane expanded in front.
  const bringModsPane = useMemo(
    () => createShellBringModsPane(openSidePane, sessionLayoutsStore, modCellWidth, modRowWidthRef),
    [openSidePane, sessionLayoutsStore, modCellWidth],
  )
  // Per session: the opens last folded (`newModPaneOpens`'s `seen`), and
  // the mod's own opens that wait for the pane (placed when the window
  // widens to their floor).
  const modPaneSeenRef = useRef(new Map<string, Map<string, number>>())
  const modPanesWaitingRef = useRef(new Map<string, ModsPaneRow[]>())
  useEffect(() => {
    if (!activeSessionId || !shellModUi.isLoaded) return
    const id = activeSessionId
    const panes = shellModUi.panes
    modPaneCountsRef.current.set(id, panes.length)
    const { opens, seen } = newModPaneOpens(panes, modPaneSeenRef.current.get(id))
    modPaneSeenRef.current.set(id, seen)
    // Inline above the prompt: every pane is drawn there.
    if (!modPanesDocked) return
    if (panes.length === 0) {
      // No pane left: the Plugins pane leaves the stored layout too, its
      // slot kept, so a later open is decided afresh.
      modPanesWaitingRef.current.delete(id)
      const stored = sessionLayoutsStore.get(id)
      const dropped = dropModsPane(stored)
      if (dropped !== stored) sessionLayoutsStore.put(id, dropped)
      return
    }
    if (opens.length === 0) return
    writeModPanesAsked(rememberAskedPanes(modPanesAskedRef.current, opens))
    const record = readPaneRecord(id)
    const forward = opens.some(open => open.asked === true || open.focus === true)
    if (forward) setModsPaneDismissedFor(id, false)
    const inLayout = hasPane(record.layout, 'mods')
    if (inLayout && !(forward && record.maximized !== null && record.maximized !== 'mods')) return
    if (!opensBringModsPane(opens, modsPlacesRef.current, new Set(modPanesAskedRef.current))) {
      const waiting = modPanesWaitingRef.current.get(id) ?? []
      modPanesWaitingRef.current.set(id, [...waiting, ...opens])
      return
    }
    modPanesWaitingRef.current.delete(id)
    bringModsPane(id, opens[opens.length - 1]?.columns, forward)
  }, [activeSessionId, shellModUi.isLoaded, shellModUi.panes, modPanesDocked, readPaneRecord, sessionLayoutsStore, writeModPanesAsked, setModsPaneDismissedFor, bringModsPane])
  // Widened from inline to the dock floor: the panes drawn inline dock, so
  // the Plugins pane comes in (unless the person closed it).
  const modPanesDockedBeforeRef = useRef(modPanesDocked)
  useEffect(() => {
    const before = modPanesDockedBeforeRef.current
    modPanesDockedBeforeRef.current = modPanesDocked
    if (before || !modPanesDocked || !activeSessionId || !shellModUi.isLoaded) return
    if (shellModUi.panes.length === 0 || modsPaneDismissed.has(activeSessionId)) return
    if (hasPane(readPaneRecord(activeSessionId).layout, 'mods')) return
    bringModsPane(activeSessionId, undefined, false)
  }, [modPanesDocked, activeSessionId, shellModUi.isLoaded, shellModUi.panes, modsPaneDismissed, readPaneRecord, bringModsPane])
  // A window widened to a waiting open's floor brings the pane in.
  useEffect(() => {
    if (!activeSessionId || !modPanesDocked) return
    const waiting = modPanesWaitingRef.current.get(activeSessionId)
    if (!waiting || waiting.length === 0) return
    if (hasPane(readPaneRecord(activeSessionId).layout, 'mods')) {
      modPanesWaitingRef.current.delete(activeSessionId)
      return
    }
    if (!opensBringModsPane(waiting, modsPlaces, new Set(modPanesAskedRef.current))) return
    modPanesWaitingRef.current.delete(activeSessionId)
    bringModsPane(activeSessionId, waiting[waiting.length - 1]?.columns, false)
  }, [activeSessionId, modPanesDocked, modsPlaces, readPaneRecord, bringModsPane])
  // The person's close mark on a tab: `ui.close`, origin `person`; the pane
  // is no longer one they asked for.
  const { closePane: closeModPane } = shellModUi
  const handleCloseModTab = useMemo(
    () => createShellHandleCloseModTab(writeModPanesAsked, modPanesAskedRef, closeModPane),
    [closeModPane, writeModPanesAsked],
  )
  // Where this window draws the active session's panes (`mods.seat`): what
  // places a mod's own open and what `$.ui.panes()` reports shown. In view
  // while the Plugins pane is in the layout and no other pane is expanded
  // over it; otherwise hidden, naming the mod's own opens it would still
  // bring into view. A session left behind is told this window no longer
  // draws it.
  const { reportSeat: reportModSeat } = shellModUi
  const modsPaneInLayout = hasPane(paneLayout, 'mods')
  const modSeat = !modPanesDocked
    ? 'inline'
    : modsPaneInLayout && (paneMaximized === null || paneMaximized === 'mods')
      ? 'dock-visible'
      : 'dock-hidden'
  const modShownPane =
    modSeat === 'dock-visible' ? shellModUi.panes.find(pane => pane.isShown) : undefined
  const modSeatShowingPlugin = modShownPane?.plugin
  const modSeatShowingId = modShownPane?.id
  const modSeatPlaces: ModUiSeatPlaces | undefined =
    modSeat === 'dock-hidden' && !modsPaneInLayout
      ? modsPlaces === 'all'
        ? 'all'
        : modsPlaces === 'remembered'
          ? modPanesAsked.map(modPaneOfKey).filter((pane): pane is { plugin: string; id: string } => pane !== null)
          : undefined
      : undefined
  const modSeatPlacesKey = modSeatPlaces === undefined ? '' : JSON.stringify(modSeatPlaces)
  const modSeatReportedRef = useRef<{
    sessionId: string
    report: NonNullable<typeof reportModSeat>
  } | null>(null)
  useEffect(() => {
    const last = modSeatReportedRef.current
    if (last && (last.sessionId !== activeSessionId || last.report !== reportModSeat)) {
      if (last.sessionId !== activeSessionId) void last.report('none').catch(() => {})
      modSeatReportedRef.current = null
    }
    if (!activeSessionId || !reportModSeat) return
    modSeatReportedRef.current = { sessionId: activeSessionId, report: reportModSeat }
    const showing =
      modSeatShowingPlugin !== undefined && modSeatShowingId !== undefined
        ? { plugin: modSeatShowingPlugin, id: modSeatShowingId }
        : undefined
    const places = modSeatPlacesKey === '' ? undefined : (JSON.parse(modSeatPlacesKey) as ModUiSeatPlaces)
    void reportModSeat(modSeat, showing, places).catch(() => {})
  }, [activeSessionId, reportModSeat, modSeat, modSeatShowingPlugin, modSeatShowingId, modSeatPlacesKey])
  return {
    shellModUi, handleCloseModTab,
  }
}
