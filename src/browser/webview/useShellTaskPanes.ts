import { useMemo, useRef, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { filterSubAgentRowsBySession } from './backgroundSubAgents'
import type { NexusTaskSummaryRow, NexusSessionSkillRow } from '../bridge/protocol/ui'
import {
  createShellSubAgentRowsForSession,
  createShellHandleStopBackgroundTask,
  createShellHandleSelectSkill,
  createShellHandleOpenBackgroundTasks,
  createShellHandleOpenBackgroundTasksList,
} from './shellTaskActions'
import { restoreSessionSkillsFromTranscript, buildSessionSkillPanelList } from './sessionSkills'
import type { useMultiSessionClients } from './useMultiSessionClients'
import type { SessionListChannel } from '../runtimeClient/sessionListChannel'
import type { SidePaneKind } from './layout/paneLayout'
import type { BrowserRuntimeClientState } from './browserRuntimeClientState'
import type { OpenSidePane } from './openSidePane'
import type { RightPanelSkillTarget } from '../../components/assistant-ui/right-panel-content-context'

export interface ShellTaskPanesInputs {
  sessionChannel: SessionListChannel | undefined
  handleStopSubAgent: (subAgentSessionId: string) => void
  activeSessionId: string
  subAgentRows: readonly NexusTaskSummaryRow[]
  setBackgroundTaskFocusSessionId: Dispatch<SetStateAction<string | null>>
  sessionSkillRows: readonly NexusSessionSkillRow[]
  submitPromptToSession: ReturnType<typeof useMultiSessionClients>['submitPromptToSession']
  activeState: BrowserRuntimeClientState
  openPanes: SidePaneKind[]
  openSidePane: OpenSidePane
  openSkillInPanel: (target: RightPanelSkillTarget) => void
}

/** The Background Tasks and Skills panes' data for the active session: its sub-agent rows, loaded skills, and the actions that open or stop them. */
export function useShellTaskPanes({
  sessionChannel, handleStopSubAgent, activeSessionId, subAgentRows,
  setBackgroundTaskFocusSessionId, sessionSkillRows, submitPromptToSession, activeState, openPanes,
  openSidePane, openSkillInPanel,
}: ShellTaskPanesInputs) {
  // Background Tasks is per-session content (P6): the active session's panel
  // shows only the sub-agents IT launched, never another session's. Drives both
  // the panel rows and the topbar badge so the two always agree.
  const activeSessionSubAgentRows = useMemo(
    () => filterSubAgentRowsBySession(subAgentRows, activeSessionId),
    [subAgentRows, activeSessionId],
  )
  // Each mounted thread's own rows: the same array while that session's rows
  // are unchanged, so another session's feed change re-renders nothing here.
  const subAgentRowsSeenRef = useRef(new Map<string, NexusTaskSummaryRow[]>())
  const subAgentRowsForSession = useMemo(
    () => createShellSubAgentRowsForSession(subAgentRows, subAgentRowsSeenRef),
    [subAgentRows],
  )
  // A loop timer stops by asking its session to delete the routine (F-15);
  // every other task stops through the runtime. Rows read through a ref so the
  // handler keeps one identity across feed updates.
  const subAgentRowsRef = useRef(subAgentRows)
  subAgentRowsRef.current = subAgentRows
  const handleStopBackgroundTask = useMemo(
    () => createShellHandleStopBackgroundTask(subAgentRowsRef, submitPromptToSession, handleStopSubAgent),
    [handleStopSubAgent, submitPromptToSession],
  )
  // LAZY restart-recovery of the Background Tasks drawer rows: only when the
  // drawer is actually OPEN do we ask the worker to rebuild this session's
  // recovered shell + run_js rows from its persisted transcript
  // (`task.recoverBackground`, idempotent per session in the manager). A closed
  // drawer triggers no transcript scan — the deferral the user asked for.
  // Mirrors the Skills tab's open-gated scan below.
  const backgroundTasksTabOpen = openPanes.includes('tasks')
  useEffect(() => {
    // Depend on `sessionChannel` (not just the ref) so that if it is not there
    // yet when the drawer first opens, the request re-fires the moment it is —
    // never silently dropped.
    if (!backgroundTasksTabOpen || !activeSessionId || !sessionChannel) return
    sessionChannel.request('task.recoverBackground', {
      sessionId: activeSessionId,
    })
  }, [backgroundTasksTabOpen, activeSessionId, sessionChannel])
  // Skill invocations recovered from the ACTIVE session's transcript, so the
  // Skills pane survives a restart. View-only (never written to the worker
  // store), scanned only while the pane is open.
  const skillTabOpen = openPanes.includes('skill')
  const restoredSessionSkills = useMemo(
    () =>
      skillTabOpen
        ? restoreSessionSkillsFromTranscript(activeState.transcriptMessages)
        : [],
    [skillTabOpen, activeState.transcriptMessages],
  )
  // Skills loaded (invoked) in the ACTIVE session — the Skills tab's top
  // list. Membership/order/size come from the worker's invoked-skills feed,
  // extended past restarts by the transcript scan above; the registry
  // snapshot only enriches rows (description, size backfill) — the tab lists
  // what THIS session loaded, not the whole skill registry.
  const activeLoadedSkills = useMemo(
    () =>
      buildSessionSkillPanelList(
        sessionSkillRows,
        activeSessionId,
        activeState.snapshot?.loadedSkills,
        restoredSessionSkills,
      ),
    [
      sessionSkillRows,
      activeSessionId,
      activeState.snapshot?.loadedSkills,
      restoredSessionSkills,
    ],
  )
  // Select a loaded skill IN PLACE: open the (singleton) Skill tab and render
  // its body in the child view — never a new tab. Body source: the on-disk
  // `SKILL.md` when the row has a real path; otherwise (transcript-restored
  // rows with an unknown path, and bundled skills whose `path` is the
  // synthetic `bundled:<name>` — nothing readable on disk) the invocation's
  // `skill:<uuid>` sidecar via `detailId`.
  const handleSelectSkill = useMemo(
    () => createShellHandleSelectSkill(openSkillInPanel),
    [openSkillInPanel],
  )
  const handleOpenBackgroundTasks = useMemo(
    () => createShellHandleOpenBackgroundTasks(setBackgroundTaskFocusSessionId, openSidePane),
    [openSidePane],
  )
  // Tasks on its list: each request (a count) sends the drawer back from any
  // task detail it shows.
  const [backgroundTaskListRequest, setBackgroundTaskListRequest] = useState(0)
  const handleOpenBackgroundTasksList = useMemo(
    () => createShellHandleOpenBackgroundTasksList(setBackgroundTaskFocusSessionId, setBackgroundTaskListRequest, openSidePane),
    [openSidePane],
  )
  return {
    activeSessionSubAgentRows, subAgentRowsForSession, handleStopBackgroundTask,
    activeLoadedSkills, handleSelectSkill, handleOpenBackgroundTasks, backgroundTaskListRequest,
    setBackgroundTaskListRequest, handleOpenBackgroundTasksList,
  }
}
