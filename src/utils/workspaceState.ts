/**
 * The user's workspace index (sidebar projects, recent folders, last folder per
 * template type, recent searches) as pure data and transitions, applied by the
 * runtime (authoritative) and the page mirror (optimistic). Every reader
 * sanitises whatever shape comes in rather than rejecting it.
 */
import type { AddedProject, RecentFolder, WorkspaceState } from '../browser/runtimeProtocol/workspace'
import { folderKey } from './folderKey'
import { basenameRuntimePath, normalizeRuntimePath } from './runtimePaths'

export type { AddedProject, RecentFolder, WorkspaceState }

/** The file in the runtime directory that holds this state. */
export const WORKSPACE_STATE_FILE = 'workspace-state.json'

/** Hard cap on added projects — older additions fall off the tail. */
export const MAX_ADDED_PROJECTS = 50
/** Hard cap on the recent-folders MRU. */
export const MAX_RECENT_FOLDERS = 15
/** Hard cap on remembered search queries. */
export const MAX_SEARCH_HISTORY = 12

export const EMPTY_WORKSPACE_STATE: WorkspaceState = Object.freeze({
  projects: [],
  recentFolders: [],
  lastFolderByType: {},
  searchHistory: [],
})

/**
 * Project identity keeps directory-name case, canonicalises Windows separators
 * and drive-letter case, and retains filesystem roots. The tree and workspace
 * transitions use the same identity for grouping and removal.
 */
export function normalizeProjectPath(path: string): string {
  const trimmed = path.trim()
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    const normalized = normalizeRuntimePath(trimmed)
    return normalized[0]!.toUpperCase() + normalized.slice(1)
  }
  if (/^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(trimmed)) {
    return normalizeRuntimePath(trimmed.replace(/\//g, '\\'))
  }
  return trimmed.replace(/\/+$/, '') || (trimmed.startsWith('/') ? '/' : '')
}

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function sanitizeProjects(value: unknown): AddedProject[] {
  if (!Array.isArray(value)) return []
  const out: AddedProject[] = []
  for (const entry of value) {
    if (!isDict(entry) || typeof entry.path !== 'string') continue
    const path = normalizeProjectPath(entry.path)
    if (!path || out.some(existing => existing.path === path)) continue
    out.push({ path, addedAt: typeof entry.addedAt === 'number' ? entry.addedAt : 0 })
  }
  return out.slice(0, MAX_ADDED_PROJECTS)
}

export function sanitizeRecentFolders(value: unknown): RecentFolder[] {
  if (!Array.isArray(value)) return []
  const out: RecentFolder[] = []
  for (const entry of value) {
    if (!isDict(entry) || typeof entry.path !== 'string' || entry.path.length === 0) continue
    const key = folderKey(entry.path)
    if (out.some(existing => folderKey(existing.path) === key)) continue
    out.push({
      path: entry.path,
      // Re-derived when absent so an older / hand-edited entry still renders.
      name: typeof entry.name === 'string' && entry.name.length > 0 ? entry.name : basenameRuntimePath(entry.path),
      lastUsedAt: typeof entry.lastUsedAt === 'number' ? entry.lastUsedAt : 0,
      ...(typeof entry.firstUsedAt === 'number' ? { firstUsedAt: entry.firstUsedAt } : {}),
    })
  }
  return out.slice(0, MAX_RECENT_FOLDERS)
}

export function sanitizeLastFolderByType(value: unknown): Record<string, string> {
  if (!isDict(value)) return {}
  const out: Record<string, string> = {}
  for (const [type, path] of Object.entries(value)) {
    if (type.length > 0 && typeof path === 'string' && path.length > 0) out[type] = path
  }
  return out
}

export function sanitizeSearchHistory(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (trimmed && !out.some(existing => existing.toLowerCase() === trimmed.toLowerCase())) out.push(trimmed)
  }
  return out.slice(0, MAX_SEARCH_HISTORY)
}

/** Any value → a valid state; unknown keys are dropped. */
export function sanitizeWorkspaceState(value: unknown): WorkspaceState {
  const dict = isDict(value) ? value : {}
  return {
    projects: sanitizeProjects(dict.projects),
    recentFolders: sanitizeRecentFolders(dict.recentFolders),
    lastFolderByType: sanitizeLastFolderByType(dict.lastFolderByType),
    searchHistory: sanitizeSearchHistory(dict.searchHistory),
  }
}

// ---- transitions ------------------------------------------------------------

/** Add (or refresh) a project: deduped by normalised path, moved to the front. A blank path changes nothing. */
export function withProjectAdded(state: WorkspaceState, path: string, now: number): WorkspaceState {
  const key = normalizeProjectPath(path)
  if (!key) return state
  const projects = [{ path: key, addedAt: now }, ...state.projects.filter(entry => entry.path !== key)]
  return { ...state, projects: projects.slice(0, MAX_ADDED_PROJECTS) }
}

export function withProjectRemoved(state: WorkspaceState, path: string): WorkspaceState {
  const key = normalizeProjectPath(path)
  return { ...state, projects: state.projects.filter(entry => entry.path !== key) }
}

/** Promote a folder in the MRU (deduped by `folderKey`). A blank path changes nothing. */
export function withRecentFolder(state: WorkspaceState, path: string, now: number): WorkspaceState {
  const trimmed = path.trim()
  if (!trimmed) return state
  const known = state.recentFolders.find(entry => folderKey(entry.path) === folderKey(trimmed))
  const firstUsedAt = known ? known.firstUsedAt : now
  const recentFolders = [
    { path: trimmed, name: basenameRuntimePath(trimmed), lastUsedAt: now, ...(firstUsedAt === undefined ? {} : { firstUsedAt }) },
    ...state.recentFolders.filter(entry => folderKey(entry.path) !== folderKey(trimmed)),
  ]
  return { ...state, recentFolders: recentFolders.slice(0, MAX_RECENT_FOLDERS) }
}

/** Take a folder off the MRU; the folder itself and its project are untouched. */
export function withRecentFolderRemoved(state: WorkspaceState, path: string): WorkspaceState {
  const key = folderKey(path)
  return { ...state, recentFolders: state.recentFolders.filter(entry => folderKey(entry.path) !== key) }
}

/** Remember `path` as the last folder of `templateType`; other types are untouched. */
export function withLastFolderForType(state: WorkspaceState, templateType: string, path: string): WorkspaceState {
  const trimmed = path.trim()
  if (!templateType || !trimmed) return state
  return { ...state, lastFolderByType: { ...state.lastFolderByType, [templateType]: trimmed } }
}

/** Put a query at the front of the history (case-insensitive dedupe). A blank query changes nothing. */
export function withSearchQuery(state: WorkspaceState, query: string): WorkspaceState {
  const trimmed = query.trim()
  if (!trimmed) return state
  const lowered = trimmed.toLowerCase()
  const searchHistory = [trimmed, ...state.searchHistory.filter(entry => entry.toLowerCase() !== lowered)]
  return { ...state, searchHistory: searchHistory.slice(0, MAX_SEARCH_HISTORY) }
}

export function withSearchHistoryCleared(state: WorkspaceState): WorkspaceState {
  return { ...state, searchHistory: [] }
}

export function workspaceStatesEqual(a: WorkspaceState, b: WorkspaceState): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
