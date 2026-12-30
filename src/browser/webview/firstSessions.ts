/**
 * Who is offered starting suggestions (F-17): somebody at the very beginning,
 * told from the sessions and folders the runtime knows.
 */
import { useCallback, useSyncExternalStore } from 'react'

import { folderKey } from '../../utils/folderKey'
import type { WorkspaceState } from '../../utils/workspaceState'
import { isSandboxProjectRoot } from './projectTree'
import { useCapabilities } from './useCan'
import { getWorkspaceStore } from './workspaceStore'

type KnownSession = {
  sessionId: string
  templateType?: string
  projectRoot?: string
  createdAt?: number
  messageCount?: number
}

/** A folder picked for a session is noted a moment before the session is made. */
const PICKED_BEFORE_MS = 10_000

const isUsed = (session: KnownSession): boolean => (session.messageCount ?? 0) > 0

/** Whether the person knew a project folder before they started on their first session. */
function hadFolderBefore(
  sessions: readonly KnownSession[],
  { projects, recentFolders, lastFolderByType }: Pick<WorkspaceState, 'projects' | 'recentFolders' | 'lastFolderByType'>,
): boolean {
  const unused = sessions.filter(session => !isUsed(session))
  const started = Math.min(...unused.map(session => session.createdAt ?? Infinity)) - PICKED_BEFORE_MS
  const since = [
    ...projects.map(({ path, addedAt }) => ({ path, at: addedAt })),
    ...recentFolders.map(({ path, firstUsedAt }) => ({ path, at: firstUsedAt ?? 0 })),
    ...sessions.map(({ projectRoot, createdAt }) => ({ path: projectRoot ?? '', at: createdAt ?? 0 })),
  ].filter(({ path }) => path !== '' && !isSandboxProjectRoot(path))
  const dated = new Set(since.map(({ path }) => folderKey(path)))
  return since.some(({ at }) => at < started)
    || Object.values(lastFolderByType).some(path => !isSandboxProjectRoot(path) && !dated.has(folderKey(path)))
}

/**
 * Whether session `sessionId` is among the person's first: no Code session
 * holds a message yet (for a session of another type, no session at all), and
 * no project folder was known before. The folder chosen in a first session
 * keeps it one. `isRead`: the runtime said all it has; null is answered while
 * it still reads (undefined), and no when it could not (false).
 */
export function isFirstSession(
  sessionId: string,
  sessions: readonly KnownSession[],
  workspace: Pick<WorkspaceState, 'projects' | 'recentFolders' | 'lastFolderByType'>,
  isRead: boolean | undefined,
): boolean | null {
  const own = sessions.find(session => session.sessionId === sessionId)
  if (!own) return false
  if (sessions.some(session => isUsed(session) && (own.templateType !== 'code' || session.templateType === 'code'))) return false
  if (isRead === undefined) return null
  return isRead && !hadFolderBefore(sessions, workspace)
}

/** Whether the session list on this page has every stored session; undefined while that is not known. Page state only. */
let isListRead: boolean | undefined
const listeners = new Set<() => void>()
export function noteSessionListRead(isRead: boolean | undefined): void {
  if (isListRead === isRead) return
  isListRead = isRead
  for (const listener of [...listeners]) listener()
}

/** {@link isFirstSession} for a session on this page. A client that sees only some sessions cannot tell, so none is. */
export function useIsFirstSession(sessionId: string | null, sessions: readonly KnownSession[] | undefined): boolean | null {
  const store = getWorkspaceStore()
  const seesAll = useCapabilities().allSessions?.() ?? true
  const subscribe = useCallback((listener: () => void) => {
    listeners.add(listener)
    const stop = store.subscribe(listener)
    return () => {
      listeners.delete(listener)
      stop()
    }
  }, [store])
  // The answer itself is the snapshot: a change of the workspace that leaves it alone draws nothing.
  const read = () => (sessionId && seesAll
    ? isFirstSession(sessionId, sessions ?? [], store.getState(), isListRead && !store.isConfirmed() ? undefined : isListRead)
    : false)
  return useSyncExternalStore(subscribe, read, read)
}
