import { useState, useRef, useMemo, type RefObject } from 'react'
import {
  createShellHandleFileDirtyChange,
  createShellOpenFileInPanel,
  createShellOpenFile,
  createShellOpenTerminalInPanel,
  createShellOpenFileFromTree,
  createShellOpenFileTabInWindow,
  createShellHandleActivateFileTab,
  createShellHandleCloseFileTab,
  createShellHandleCloseFileTabs,
  createShellAttachPathToComposer,
  createShellOpenDiffInPanel,
  createShellDismissDiffTarget,
  createShellOpenSkillInPanel,
  type PaneSessionUi,
} from '../shellPaneActions'
import { createFilePathProbe } from '@/components/assistant-ui/file-path-context'
import type { useMultiSessionClients } from '../useMultiSessionClients'
import type { BrowserRuntimeClientState } from '../browserRuntimeClientState'
import type { SessionPaneRecord } from '../layout/paneLayout'
import type { OpenSidePane } from '../openSidePane'
import type { CapabilityQuery } from '../useCan'

export interface ShellFilePanelsInputs {
  runtimeCapabilities: CapabilityQuery
  statFilePaths: ReturnType<typeof useMultiSessionClients>['statFilePaths']
  activeState: BrowserRuntimeClientState
  openFileInWindow: ReturnType<typeof useMultiSessionClients>['openFileInWindow']
  activeSessionIdRef: RefObject<string>
  updatePaneRecord: (fn: (prev: SessionPaneRecord) => SessionPaneRecord, sessionId?: string) => void
  openSidePane: OpenSidePane
  updatePaneUi: (sessionId: string, fn: (prev: PaneSessionUi) => PaneSessionUi) => void
}

/** Opening files, diffs, skills and terminals in the side panes, the Files view's tabs and unsaved-edit marks, and the right panel's content context. */
export function useShellFilePanels({
  runtimeCapabilities, statFilePaths, activeState, openFileInWindow, activeSessionIdRef,
  updatePaneRecord, openSidePane, updatePaneUi,
}: ShellFilePanelsInputs) {
  // Paths whose Files-view editor currently holds UNSAVED edits. Reported by
  // the mounted `FilePanel`s (and cleared by them on unmount), so this only
  // ever describes bodies that are alive right now — which is exactly the set
  // that must be exempt from the panel's body LRU and its file-tab cap.
  const [dirtyFilePaths, setDirtyFilePaths] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const dirtyFilePathsRef = useRef(dirtyFilePaths)
  dirtyFilePathsRef.current = dirtyFilePaths
  const handleFileDirtyChange = useMemo(
    () => createShellHandleFileDirtyChange(setDirtyFilePaths),
    [],
  )

  // The panes render outside AssistantUiThread's provider tree, so the shell
  // provides its own path probe + open handles around them.
  const shellFilePathProbe = useMemo(
    () => createFilePathProbe(statFilePaths),
    [statFilePaths],
  )
  const shellFilePathContextValue = useMemo(
    () => ({
      projectRoot: activeState.snapshot?.projectRoot,
      probe: shellFilePathProbe,
    }),
    [activeState.snapshot?.projectRoot, shellFilePathProbe],
  )

  // Monotonic nonce for fileReveal — a plain counter (no Date.now) so two
  // clicks in the same millisecond still read as two requests.
  const fileRevealNonceRef = useRef(0)
  // Open a file as a tab of the Files pane; past the strip's cap the oldest
  // tab is dropped, never the active or a dirty one.
  const openFileInPanel = useMemo(
    () => createShellOpenFileInPanel(activeSessionIdRef, updatePaneRecord, dirtyFilePathsRef, openSidePane, updatePaneUi, fileRevealNonceRef),
    [updatePaneRecord, openSidePane, updatePaneUi],
  )
  // Every file open goes by its kind (`fileOpenKind`): text becomes a Files tab, media loads in
  // the host's viewer window. A media file the viewer cannot take, and a file of no listed kind,
  // become a Files tab whose notice says so; neither is read.
  const openFile = useMemo(
    () => createShellOpenFile(runtimeCapabilities, openFileInPanel, openFileInWindow),
    [openFileInPanel, openFileInWindow, runtimeCapabilities],
  )
  // A chat Run card ran a command (F-31): the Terminal pane opens on that terminal's tab.
  const openTerminalInPanel = useMemo(
    () => createShellOpenTerminalInPanel(openSidePane),
    [openSidePane],
  )
  const openFileFromTree = useMemo(
    () => createShellOpenFileFromTree(openFile),
    [openFile],
  )
  const openFileTabInWindow = useMemo(
    () => createShellOpenFileTabInWindow(openFileInWindow),
    [openFileInWindow],
  )
  // The Files tree's roots: the session's working folder, once the session has reported one.
  const hasActiveSnapshot = activeState.snapshot != null
  const activeCwd = activeState.snapshot?.cwd ?? activeState.snapshot?.projectRoot
  const filesTreeRoots = useMemo(
    () => (hasActiveSnapshot ? (activeCwd ? [activeCwd] : []) : null),
    [hasActiveSnapshot, activeCwd],
  )
  const handleActivateFileTab = useMemo(
    () => createShellHandleActivateFileTab(updatePaneRecord),
    [updatePaneRecord],
  )
  const handleCloseFileTab = useMemo(
    () => createShellHandleCloseFileTab(updatePaneRecord),
    [updatePaneRecord],
  )
  // The tab menu's bulk closes never close a tab with unsaved edits.
  const handleCloseFileTabs = useMemo(
    () => createShellHandleCloseFileTabs(updatePaneRecord, dirtyFilePathsRef),
    [updatePaneRecord],
  )
  // *Attach as context* (F-9): the path goes into the active session's
  // composer as the same `@"path"` mention an attachment sends as.
  const [composerInsert, setComposerInsert] = useState<{
    sessionId: string
    text: string
    nonce: number
  } | null>(null)
  const composerInsertNonceRef = useRef(0)
  const attachPathToComposer = useMemo(
    () => createShellAttachPathToComposer(activeSessionIdRef, setComposerInsert, composerInsertNonceRef),
    [],
  )
  const openDiffInPanel = useMemo(
    () => createShellOpenDiffInPanel(activeSessionIdRef, updatePaneUi, openSidePane),
    [updatePaneUi, openSidePane],
  )
  const dismissDiffTarget = useMemo(
    () => createShellDismissDiffTarget(activeSessionIdRef, updatePaneUi),
    [updatePaneUi],
  )

  // Skill card "View skill" → the Skill pane: stores the target the pane
  // body reads and opens the pane.
  const openSkillInPanel = useMemo(
    () => createShellOpenSkillInPanel(activeSessionIdRef, updatePaneUi, openSidePane),
    [updatePaneUi, openSidePane],
  )

  // Open handles for FilePathLinks rendered INSIDE the panel (plan text /
  // `.md` preview) — same handlers the transcript uses.
  const shellRightPanelContentValue = useMemo(
    () => ({
      openFile,
      openDiff: openDiffInPanel,
      openSkill: openSkillInPanel,
    }),
    [openFile, openDiffInPanel, openSkillInPanel],
  )
  return {
    dirtyFilePaths, handleFileDirtyChange, shellFilePathContextValue, openFile,
    openTerminalInPanel, openFileFromTree, openFileTabInWindow, filesTreeRoots,
    handleActivateFileTab, handleCloseFileTab, handleCloseFileTabs, composerInsert,
    attachPathToComposer, openDiffInPanel, dismissDiffTarget, openSkillInPanel,
    shellRightPanelContentValue,
  }
}
