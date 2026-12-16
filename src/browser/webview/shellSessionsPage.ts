import type { Dispatch, SetStateAction } from 'react'
import { markLastChoiceLaunch } from './lastChoiceLaunch'

// The Sessions page's handlers (F-17), built outside the shell's render so no
// handler keeps a render scope alive.

export function createShellHandleOpenSessionsPage(
  setSessionsPageOpen: Dispatch<SetStateAction<boolean>>,
) {
  return () => {
    setSessionsPageOpen(true)
  }
}

export function createShellHandleCloseSessionsPage(
  setSessionsPageOpen: Dispatch<SetStateAction<boolean>>,
) {
  return () => {
    setSessionsPageOpen(false)
  }
}

/**
 * Opens a session picked from the page or the sidebar. Closes the page itself:
 * picking the active session leaves the active id unchanged.
 */
export function createShellHandleOpenListedSession(
  setSessionsPageOpen: Dispatch<SetStateAction<boolean>>,
  focusSession: (sessionId: string) => void,
) {
  return (sessionId: string) => {
    setSessionsPageOpen(false)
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
  setSessionsPageOpen: Dispatch<SetStateAction<boolean>>,
  openNewSession: () => string,
) {
  return () => {
    setSessionsPageOpen(false)
    markLastChoiceLaunch(openNewSession())
  }
}
