import { useRef, useState, useMemo, useEffect, type ActionDispatch } from 'react'
import { type SessionLayoutsStore, createSessionLayoutsStore, useSessionLayouts } from './sessionLayouts'
import {
  PaneSessionUi,
  EMPTY_PANE_UI,
  createShellReadPaneRecord,
  CLI_SESSION_PANES,
  createShellUpdatePaneRecord,
  createShellFocusPane,
} from '../shellPaneActions'
import { withPictureTab } from '../browserView/browserViewClient'
import { useModCellWidth } from '@/components/assistant-ui/mod-render'
import { SIDEBAR_RAIL_WIDTH_PX } from './layoutConstants'
import { DOCK_FLOOR_CELLS } from './modsPane'
import { cliOfTemplateType } from '../../../prompting/templateCatalog'
import { pruneUnrestorable, keepOnlyPanes, paneRecordWhenNotOpened, panesIn, type SidePaneKind, type PaneLayout } from './paneLayout'
import { createShellOpenSidePane } from '../openSidePane'
import { requestPaneFlash } from '../panes/paneFlash'
import type { useSessionManager, LocalSessionEntry } from '../useSessionManager'
import type { SessionTabEntry } from '../../bridge/protocol/session'
import type { SettingsSectionId } from '../settings/SettingsScreen'
import type { RightPanelPresenceEvent } from './rightPanelPresence'

const EMPTY_TAB_LIST: readonly SessionTabEntry[] = []

export interface ShellPaneLayoutInputs {
  activeSessionId: string
  getSessionTemplateType: ReturnType<typeof useSessionManager>['getSessionTemplateType']
  sessions: LocalSessionEntry[]
  sidebarCollapsed: boolean
  presentRightPanel: ActionDispatch<[event: RightPanelPresenceEvent]>
  sessionAreaWidth: number
  sidebarWidth: number
  sessionTabCounts: ReadonlyMap<string, { nexus: number; total: number; }>
  sessionTabLists: ReadonlyMap<string, readonly SessionTabEntry[]>
  browserPictures: boolean
  pictureTabs: ReadonlyMap<string, number>
  settingsSection: SettingsSectionId | null
  /** The active session could not open: its chat, which says why, is drawn uncovered and without the app view. */
  activeOpenFailed: boolean
}

/** Each session's side-pane layout (F-9): the persisted records, the active session's drawn layout and focus, and the record updates the panes go through. */
export function useShellPaneLayout({
  activeSessionId, getSessionTemplateType, sessions, sidebarCollapsed, presentRightPanel,
  sessionAreaWidth, sidebarWidth, sessionTabCounts, sessionTabLists, browserPictures, pictureTabs,
  settingsSection, activeOpenFailed,
}: ShellPaneLayoutInputs) {
  // Side panes (F-9). Each session's arrangement is a persisted record held
  // in one store seeded at boot; the pane content that is not layout stays
  // in memory per session.
  const sessionLayoutsStoreRef = useRef<SessionLayoutsStore | null>(null)
  if (sessionLayoutsStoreRef.current === null) {
    sessionLayoutsStoreRef.current = createSessionLayoutsStore()
  }
  const sessionLayoutsStore = sessionLayoutsStoreRef.current
  const sessionLayouts = useSessionLayouts(sessionLayoutsStore)
  const [paneSessionUi, setPaneSessionUi] = useState<Map<string, PaneSessionUi>>(
    () => new Map(),
  )
  const activeSessionIdRef = useRef(activeSessionId)
  activeSessionIdRef.current = activeSessionId
  const notOpenedSessionRef = useRef<string | null>(null)
  notOpenedSessionRef.current = activeOpenFailed ? activeSessionId : null
  const settingsOpenRef = useRef(false)
  settingsOpenRef.current = settingsSection !== null

  const activePaneUi =
    (activeSessionId ? paneSessionUi.get(activeSessionId) : undefined) ?? EMPTY_PANE_UI
  const activeNexusTabCount = activeSessionId
    ? (sessionTabCounts.get(activeSessionId)?.nexus ?? 0)
    : 0
  const hostSessionTabs = activeSessionId
    ? (sessionTabLists.get(activeSessionId) ?? EMPTY_TAB_LIST)
    : EMPTY_TAB_LIST
  const activeSessionTabs = browserPictures
    ? withPictureTab(hostSessionTabs, pictureTabs.get(activeSessionId))
    : hostSessionTabs
  const sessionTabCountsRef = useRef(sessionTabCounts)
  sessionTabCountsRef.current = sessionTabCounts
  // Each session's open mod panes, known once its mod UI has loaded: the
  // Plugins pane is pruned only for a session known to have none.
  const modPaneCountsRef = useRef(new Map<string, number>())
  // The session area beside the sidebar, in the cells a mod's tree is drawn
  // in: mod panes dock in the Plugins pane from `DOCK_FLOOR_CELLS`, else draw
  // inline above the prompt (and the Plugins pane is not drawn).
  const modCellWidth = useModCellWidth()
  const modRowWidth = Math.max(0, sessionAreaWidth - (sidebarCollapsed ? SIDEBAR_RAIL_WIDTH_PX : sidebarWidth))
  const modRowCells = Math.floor(modRowWidth / modCellWidth)
  const modPanesDocked = modRowCells >= DOCK_FLOOR_CELLS
  // The drawn record: the stored one with the panes this session cannot show
  // right now pruned (a browser pane while it owns no tab, the Plugins pane
  // while no mod has a pane open; each slot stays, so the pane returns in
  // place). Every decision reads this same pruned record.
  const readPaneRecord = useMemo(
    () => createShellReadPaneRecord(sessionLayoutsStore, sessionTabCountsRef, modPaneCountsRef, getSessionTemplateType, notOpenedSessionRef),
    [sessionLayoutsStore, getSessionTemplateType],
  )
  // CLI sessions (F-34) by id: the CLI each runs and its catalog type.
  const cliSessions = useMemo(() => {
    const out = new Map<string, { cli: string; type: string }>()
    for (const session of sessions) {
      const cli = cliOfTemplateType(session.templateType)
      if (cli && session.templateType) {
        out.set(session.sessionId, { cli, type: session.templateType })
      }
    }
    return out
  }, [sessions])
  const activeCliSession = activeSessionId ? cliSessions.get(activeSessionId) : undefined
  const activeCli = activeCliSession?.cli
  const activeCliRef = useRef(activeCli)
  activeCliRef.current = activeCli
  const storedPaneRecord = activeSessionId ? sessionLayouts.records.get(activeSessionId) : undefined
  const activePaneRecord = useMemo(() => {
    const record = pruneUnrestorable(storedPaneRecord ?? sessionLayoutsStore.get(''), {
      browserTabs: activeNexusTabCount,
      ...(modPanesDocked ? {} : { modPanes: 0 }),
    })
    // A CLI session draws only the panes it offers, whatever its record holds.
    const offered = activeCli ? keepOnlyPanes(record, CLI_SESSION_PANES) : record
    return activeOpenFailed ? paneRecordWhenNotOpened(offered) : offered
  }, [activeOpenFailed, activeCli, storedPaneRecord, activeNexusTabCount, sessionLayoutsStore, modPanesDocked])
  const paneLayout = activePaneRecord.layout
  const openPanes = useMemo(() => panesIn(paneLayout), [paneLayout])
  const paneMaximized = activePaneRecord.maximized
  const sideVisible = openPanes.length > 0
  const rightPanelDiffTarget = activePaneUi.diffTarget
  const rightPanelSkillTarget = activePaneUi.skillTarget
  const rightPanelFileReveal = activePaneUi.fileReveal
  // The pane a press or focus last landed in, and the pane last closed, per
  // session: what the close and reopen shortcuts act on.
  const focusedPaneRef = useRef(new Map<string, SidePaneKind>())
  const lastClosedPaneRef = useRef(new Map<string, SidePaneKind>())
  useEffect(() => {
    if (activeSessionId) sessionLayoutsStore.touch(activeSessionId)
  }, [activeSessionId, sessionLayoutsStore])

  // The px the chat's slot and the side region split for `layout` at the
  // current width (null when it would not sit beside the chat); set once the
  // shell layout is resolved in useShellLayoutFrame.
  const rowWidthForRef = useRef<(layout: PaneLayout) => number | null>(() => null)
  // Apply a record change to a session (the active one by default); the
  // store writes it and re-renders the shell. A record returned unchanged
  // writes nothing. A pane the change opens rebalances the root row once, in
  // the same write (never `paneWeightByKind`). The side region closing (its
  // last pane gone) is reported to the presence reducer.
  const updatePaneRecord = useMemo(
    () => createShellUpdatePaneRecord(activeSessionIdRef, readPaneRecord, rowWidthForRef, presentRightPanel, sessionLayoutsStore, notOpenedSessionRef),
    [sessionLayoutsStore, readPaneRecord],
  )
  const focusPane = useMemo(
    () => createShellFocusPane(activeSessionIdRef, focusedPaneRef),
    [],
  )
  /** Every side pane opens through this (F-9): the pane, its session, maximized or beside the chat. */
  const openSidePane = useMemo(
    () => createShellOpenSidePane(activeSessionIdRef, activeCliRef, CLI_SESSION_PANES, updatePaneRecord, sessionLayoutsStore, focusedPaneRef, presentRightPanel, requestPaneFlash),
    [updatePaneRecord, sessionLayoutsStore],
  )
  return {
    sessionLayoutsStore, sessionLayouts, setPaneSessionUi, activeSessionIdRef, settingsOpenRef,
    activeNexusTabCount, activeSessionTabs, sessionTabCountsRef, modPaneCountsRef, modCellWidth,
    modRowWidth, modRowCells, modPanesDocked, readPaneRecord, cliSessions, activeCliSession,
    activeCli, activeCliRef, activePaneRecord, paneLayout, openPanes, paneMaximized, sideVisible,
    rightPanelDiffTarget, rightPanelSkillTarget, rightPanelFileReveal, focusedPaneRef,
    lastClosedPaneRef, rowWidthForRef, updatePaneRecord, focusPane, openSidePane,
  }
}
