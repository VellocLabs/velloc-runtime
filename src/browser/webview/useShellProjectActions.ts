import { useMemo, useState, type RefObject } from 'react'
import {
  createShellHandleSelectProjectFolder,
  createShellHandleOpenProjectFolder,
  createShellHandleChatInstead,
  createShellRequestSessionDelete,
  createShellDeleteAndAwaitRemoval,
  createShellHandleLaunchInProject,
  createShellHandleAddProject,
  createShellStartInNewProject,
  createShellCanStartInNewProject,
  createShellHandleLaunchThread,
  createShellLaunchCliIn,
  createShellPickCliFolder,
  createShellPickHostFolder,
  createShellHandleCopyProjectPath,
  createShellHandleRevealProjectFolder,
} from './shellThreadActions'
import { useWorkspaceState } from './workspaceStore'
import type { ProjectDeleteTarget } from './ProjectDeleteDialog'
import type { SessionDeleteTarget } from './SessionDeleteDialog'
import type { useSessionManager } from './useSessionManager'
import type { useMultiSessionClients } from './useMultiSessionClients'
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import type { SessionListItem } from './Sidebar'
import type { CapabilityQuery } from './useCan'

export interface ShellProjectActionsInputs {
  hostBridgeTransport: BrowserBridgeTransport
  runtimeCapabilities: CapabilityQuery
  sessionRemovalWaitersRef: RefObject<Map<string, (removed: boolean) => void>>
  getSessionTemplateType: ReturnType<typeof useSessionManager>['getSessionTemplateType']
  openNewSession: ReturnType<typeof useSessionManager>['openNewSession']
  rebindProjectFolder: ReturnType<typeof useMultiSessionClients>['rebindProjectFolder']
  updateSessionMeta: ReturnType<typeof useSessionManager>['updateSessionMeta']
  updateSessionMetadata: ReturnType<typeof useMultiSessionClients>['updateSessionMetadata']
  sessionItemsRef: RefObject<SessionListItem[]>
  handleDeleteThread: (sessionId: string) => void
}

/** Project folders, project and session deletes, and CLI launches for the shell's sidebar and topbar. */
export function useShellProjectActions({
  hostBridgeTransport, runtimeCapabilities, sessionRemovalWaitersRef, getSessionTemplateType,
  openNewSession, rebindProjectFolder, updateSessionMeta, updateSessionMetadata, sessionItemsRef, handleDeleteThread,
}: ShellProjectActionsInputs) {
  // Re-bind a code session to a known recent folder (chip dropdown pick). The
  // rebind rebuilds the runtime in the new folder; it no-ops (resolves false)
  // once the session has messages — folder is locked. Only on an accepted
  // rebind do we promote the folder in the MRU list and persist it on the
  // session (optimistic local + authoritative fs), so a locked session never
  // reorders recents or rewrites its metadata.
  const handleSelectProjectFolder = useMemo(
    () => createShellHandleSelectProjectFolder(rebindProjectFolder, getSessionTemplateType, updateSessionMetadata),
    [rebindProjectFolder, updateSessionMetadata, getSessionTemplateType],
  )

  // Open the native OS folder picker for a code session, then bind the chosen
  // folder. Used by the chip's "Open folder…" item and the row under the
  // composer. A cancel (no path) is a silent no-op.
  const handleOpenProjectFolder = useMemo(
    () => createShellHandleOpenProjectFolder(hostBridgeTransport, handleSelectProjectFolder),
    [hostBridgeTransport, handleSelectProjectFolder],
  )

  // "Just chat instead" of choosing a folder: a Chat session, the draft with it.
  const handleChatInstead = useMemo(
    () => createShellHandleChatInstead(openNewSession, updateSessionMeta, updateSessionMetadata),
    [openNewSession, updateSessionMeta, updateSessionMetadata],
  )

  // --- Sidebar "Projects" node -------------------------------------------
  //
  // The tree itself is DERIVED from `sessionItems[].projectRoot` (already
  // broadcast from each session's `meta.json`), so nothing here reads the
  // filesystem. This state covers only the gap that derivation cannot fill: a
  // project the user just added and has not opened a session in yet, which no
  // summary mentions. See `projectsStorage`. The list is the runtime's
  // (`workspace`); this re-renders whenever the mirror changes.
  const addedProjects = useWorkspaceState(state => state.projects)
  const addedProjectPaths = useMemo(
    () => addedProjects.map(entry => entry.path),
    [addedProjects],
  )
  const addedProjectOrder = useMemo(
    () => new Map(addedProjects.map(entry => [entry.path, entry.addedAt])),
    [addedProjects],
  )
  // The project awaiting delete confirmation (`null` = no dialog); the dialog
  // counts what the delete would remove from the live session list.
  const [projectDeleteTarget, setProjectDeleteTarget] = useState<ProjectDeleteTarget | null>(null)

  // The session awaiting delete confirmation (`null` = no dialog), with the
  // Projects folder its Delete was pressed in, if any. A sidebar row's Delete
  // lands here; the dialog's confirm runs the deletion, with the sessions that
  // list nests under it when asked (F-36). The dialog reads the row from the
  // live list, so one deleted elsewhere meanwhile closes it.
  const [sessionDeleteTarget, setSessionDeleteTarget] = useState<SessionDeleteTarget | null>(null)
  const requestSessionDelete = useMemo(
    () => createShellRequestSessionDelete(setSessionDeleteTarget),
    [],
  )
  // A confirmed delete runs one session at a time: each resolves `true` on the
  // runtime's `session.removed` for it, or `false` when the timeout ends the wait.
  const deleteAndAwaitRemoval = useMemo(
    () => createShellDeleteAndAwaitRemoval(handleDeleteThread, sessionRemovalWaitersRef),
    [handleDeleteThread],
  )

  // Launch a session of `templateType` bound to `projectRoot`, from a project
  // node's ⋯ menu. The folder is bound AT CREATION (`openNewSession`'s second
  // argument), which is what makes a `code` session created this way ask
  // for none: `createSessionInitPayload` reads the folder back via
  // `getSessionProjectRoot`, so the runtime resolves a real project root and
  // `needsProjectFolder` never goes true. Verified by the e2e
  // "creates a code session in a project WITHOUT the folder picker".
  const handleLaunchInProject = useMemo(
    () => createShellHandleLaunchInProject(openNewSession),
    [openNewSession],
  )
  // "+" on the Projects header: native folder picker → registered project, then
  // a code session in it. A cancel (no path) is a silent no-op.
  const handleAddProject = useMemo(
    () => createShellHandleAddProject(hostBridgeTransport, handleLaunchInProject),
    [hostBridgeTransport, handleLaunchInProject],
  )
  // A folder template with no project yet opens the folder picker first.
  const startInNewProject = useMemo(
    () => createShellStartInNewProject(hostBridgeTransport, handleLaunchInProject),
    [hostBridgeTransport, handleLaunchInProject],
  )
  const canStartInNewProject = useMemo(
    () => createShellCanStartInNewProject(runtimeCapabilities, sessionItemsRef),
    [runtimeCapabilities],
  )

  // The sidebar launcher row: a CLI type first asks for its folder (F-34);
  // a cancel creates nothing. Every other type opens at once.
  const [cliLaunchType, setCliLaunchType] = useState<string | null>(null)
  const handleLaunchThread = useMemo(
    () => createShellHandleLaunchThread(setCliLaunchType, openNewSession, canStartInNewProject, startInNewProject),
    [openNewSession, canStartInNewProject, startInNewProject],
  )
  const launchCliIn = useMemo(
    () => createShellLaunchCliIn(cliLaunchType, setCliLaunchType, handleLaunchInProject),
    [cliLaunchType, handleLaunchInProject],
  )
  const pickCliFolder = useMemo(
    () => createShellPickCliFolder(hostBridgeTransport, launchCliIn),
    [hostBridgeTransport, launchCliIn],
  )

  // Copy a project's path (⋯ menu). Mirrors the composer chip's Copy path.
  const handleCopyProjectPath = useMemo(
    () => createShellHandleCopyProjectPath(),
    [],
  )

  // Reveal the bound folder in the native OS file manager (chip "Show in
  // Explorer"). Fire-and-forget; chromium-host only (mock/dev hosts reject).
  const handleRevealProjectFolder = useMemo(
    () => createShellHandleRevealProjectFolder(hostBridgeTransport),
    [hostBridgeTransport],
  )
  // The Edit environment dialog's "Add" folder (F-9): the host's folder picker.
  const pickHostFolder = useMemo(() => createShellPickHostFolder(hostBridgeTransport), [hostBridgeTransport])
  return {
    handleSelectProjectFolder, handleOpenProjectFolder, addedProjectPaths, addedProjectOrder,
    projectDeleteTarget, setProjectDeleteTarget, sessionDeleteTarget, setSessionDeleteTarget,
    requestSessionDelete, deleteAndAwaitRemoval, handleLaunchInProject, handleAddProject,
    cliLaunchType, setCliLaunchType, handleLaunchThread, launchCliIn, pickCliFolder,
    handleCopyProjectPath, handleRevealProjectFolder, pickHostFolder, handleChatInstead,
  }
}
