import { useState, useRef, useEffect, useMemo } from 'react'
import {
  createShellHandleRequestBulkDelete,
  createShellHandleCloseBulkDelete,
  createShellHandleArchiveSessions,
  createShellHandleOpenSessionsPage,
  createShellHandleCloseSessionsPage,
  createShellHandleOpenSharingPage,
  createShellHandleCloseSharingPage,
  type CoveringPage,
  createShellHandleOpenListedSession,
  createShellHandleNewSessionFromList,
} from './shellSessionsPage'
import type { useSessionManager } from './useSessionManager'

export interface ShellSessionsPageInputs {
  handleArchiveThread: (sessionId: string, archived: boolean) => void
  activeSessionId: string
  focusSession: ReturnType<typeof useSessionManager>['focusSession']
  openNewSession: ReturnType<typeof useSessionManager>['openNewSession']
}

/**
 * What stands in the conversation's place: the Sessions page (F-17), with opening a session from its list and its
 * bulk archive and delete, or Model sharing (F-47). One at a time; going to a session closes either.
 */
export function useShellSessionsPage({
  handleArchiveThread, activeSessionId, focusSession, openNewSession,
}: ShellSessionsPageInputs) {
  // The Sessions page ("View all", F-17) takes the conversation's place beside
  // the sidebar; the mounted threads stay mounted under it. Any switch of the
  // active session closes it.
  const [page, setPage] = useState<CoveringPage>(null)
  const openSharingPage = useMemo(() => createShellHandleOpenSharingPage(setPage), [])
  const closeSharingPage = useMemo(() => createShellHandleCloseSharingPage(setPage), [])
  // The picks awaiting the page's one bulk delete confirmation; held through
  // its run, so the screen moving off a deleted session keeps the page up.
  const [bulkDeleteIds, setBulkDeleteIds] = useState<readonly string[] | null>(null)
  const bulkDeletePendingRef = useRef(false)
  bulkDeletePendingRef.current = bulkDeleteIds !== null
  useEffect(() => {
    if (!bulkDeletePendingRef.current) setPage(null)
  }, [activeSessionId])
  const requestBulkDelete = useMemo(
    () => createShellHandleRequestBulkDelete(setBulkDeleteIds),
    [],
  )
  const closeBulkDelete = useMemo(
    () => createShellHandleCloseBulkDelete(setBulkDeleteIds),
    [],
  )
  const archivePickedSessions = useMemo(
    () => createShellHandleArchiveSessions(handleArchiveThread),
    [handleArchiveThread],
  )
  const openSessionsPage = useMemo(
    () => createShellHandleOpenSessionsPage(setPage),
    [],
  )
  const closeSessionsPage = useMemo(
    () => createShellHandleCloseSessionsPage(setPage),
    [],
  )
  const openSessionFromList = useMemo(
    () => createShellHandleOpenListedSession(setPage, focusSession),
    [focusSession],
  )
  const openNewSessionFromPage = useMemo(
    () => createShellHandleNewSessionFromList(setPage, openNewSession),
    [openNewSession],
  )
  return {
    sessionsPageOpen: page === 'sessions', sharingPageOpen: page === 'sharing', conversationCovered: page !== null,
    openSharingPage, closeSharingPage, bulkDeleteIds, requestBulkDelete, closeBulkDelete, archivePickedSessions,
    openSessionsPage, closeSessionsPage, openSessionFromList, openNewSessionFromPage,
  }
}
