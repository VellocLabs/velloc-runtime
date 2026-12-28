import type { Dispatch, SetStateAction } from 'react'
import { markLastChoiceLaunch } from './lastChoiceLaunch'

// The Sessions page's handlers (F-17), built outside the shell's render so no
// handler keeps a render scope alive.

/** What stands in the conversation's place: the Sessions page or Model sharing (F-47). */
export type CoveringPage = 'sessions' | 'sharing' | null
type SetCoveringPage = Dispatch<SetStateAction<CoveringPage>>

export function createShellHandleOpenSharingPage(setPage: SetCoveringPage) {
  return () => {
    setPage('sharing')
  }
}

/** Closes Model sharing only, so that it never takes the Sessions page away. */
export function createShellHandleCloseSharingPage(setPage: SetCoveringPage) {
  return () => {
    setPage(shown => (shown === 'sharing' ? null : shown))
  }
}

export function createShellHandleOpenSessionsPage(
  setPage: SetCoveringPage,
) {
  return () => {
    setPage('sessions')
  }
}

export function createShellHandleCloseSessionsPage(
  setPage: SetCoveringPage,
) {
  return () => {
    setPage(null)
  }
}

/**
 * Opens a session picked from the page or the sidebar. Closes the page itself:
 * picking the active session leaves the active id unchanged.
 */
export function createShellHandleOpenListedSession(
  setPage: SetCoveringPage,
  focusSession: (sessionId: string) => void,
) {
  return (sessionId: string) => {
    setPage(null)
    focusSession(sessionId)
  }
}

/** Archives (`true`) or unarchives (`false`) each picked session. */
export function createShellHandleArchiveSessions(
  archiveThread: (sessionId: string, archived: boolean) => void,
) {
  return (sessionIds: readonly string[], archived: boolean) => {
    for (const sessionId of sessionIds) archiveThread(sessionId, archived)
  }
}

/** Shows the one bulk delete confirmation for the picked sessions. */
export function createShellHandleRequestBulkDelete(
  setBulkDeleteIds: Dispatch<SetStateAction<readonly string[] | null>>,
) {
  return (sessionIds: readonly string[]) => {
    if (sessionIds.length > 0) setBulkDeleteIds([...sessionIds])
  }
}

export function createShellHandleCloseBulkDelete(
  setBulkDeleteIds: Dispatch<SetStateAction<readonly string[] | null>>,
) {
  return () => {
    setBulkDeleteIds(null)
  }
}

/** Starts a session from the type's last choice (F-9) and closes the page, also when the start reuses an empty session. */
export function createShellHandleNewSessionFromList(
  setPage: SetCoveringPage,
  openNewSession: () => string,
) {
  return () => {
    setPage(null)
    markLastChoiceLaunch(openNewSession())
  }
}
