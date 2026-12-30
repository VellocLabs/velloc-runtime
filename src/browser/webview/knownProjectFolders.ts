import { useMemo, useSyncExternalStore } from 'react'

import { basenameRuntimePath } from '../../utils/runtimePaths'
import {
  normalizeProjectPath,
  type AddedProject,
  type RecentFolder,
} from '../../utils/workspaceState'
import { useCapabilities } from './useCan'
import { isSandboxProjectRoot } from './projectTree'
import { getWorkspaceStore, useWorkspaceState } from './workspaceStore'

/** A folder a session may be bound to directly, without the host's picker. */
export type KnownProjectFolder = { path: string; name: string }

/** How many known folders a folder choice lists. */
export const MAX_KNOWN_FOLDERS = 8

/**
 * The quick picks of a folder choice: the workspace's projects, then its recent
 * folders, one entry per folder, capped at {@link MAX_KNOWN_FOLDERS}.
 * Every one is a folder the runtime already knows, so ANY scope may bind it
 * (`runtimeHub/knownProjects.ts`).
 */
export function knownProjectFolders(
  projects: readonly AddedProject[],
  recentFolders: readonly RecentFolder[],
): KnownProjectFolder[] {
  const out: KnownProjectFolder[] = []
  const seen = new Set<string>()
  const add = (path: string, name?: string) => {
    const key = normalizeProjectPath(path)
    if (!key || seen.has(key) || out.length >= MAX_KNOWN_FOLDERS) return
    seen.add(key)
    out.push({ path, name: name || basenameRuntimePath(path) || path })
  }
  for (const project of projects) add(project.path)
  for (const folder of recentFolders) add(folder.path, folder.name)
  return out
}

/** Whether the workspace names a folder of the person's own; null until the runtime said what it holds. */
function workspaceHasFolder(): boolean | null {
  const store = getWorkspaceStore()
  const { projects, recentFolders, lastFolderByType } = store.getState()
  if (projects.length > 0 || recentFolders.length > 0) return true
  if (Object.values(lastFolderByType).some(path => !isSandboxProjectRoot(path))) return true
  return store.isConfirmed() ? false : null
}

/** Whether this person has a project folder, in the workspace or in one of `sessions`; null while that is not known. */
export function useHasProjectFolder(sessions: readonly { projectRoot?: string }[] | undefined): boolean | null {
  const store = getWorkspaceStore()
  const inWorkspace = useSyncExternalStore(listener => store.subscribe(listener), workspaceHasFolder, workspaceHasFolder)
  const inSessions = useMemo(
    () => sessions?.some(({ projectRoot }) => !!projectRoot && !isSandboxProjectRoot(projectRoot)) ?? false,
    [sessions],
  )
  return inSessions || inWorkspace
}

/**
 * The page's workspace mirror as quick picks. Call it only in a component
 * mounted while a folder is being chosen: every workspace change hands the
 * mirror new arrays and re-renders the caller.
 */
export function useKnownProjectFolders(): KnownProjectFolder[] {
  const projects = useWorkspaceState(workspace => workspace.projects)
  const recentFolders = useWorkspaceState(workspace => workspace.recentFolders)
  // The runtime accepts a workspace folder only from a grant that covers every
  // session; a connection limited to some sessions would be offered picks
  // that each fail with `forbidden_scope`.
  const workspaceNameable = useCapabilities().allSessions?.() ?? true
  return useMemo(
    () => (workspaceNameable ? knownProjectFolders(projects, recentFolders) : []),
    [projects, recentFolders, workspaceNameable],
  )
}
