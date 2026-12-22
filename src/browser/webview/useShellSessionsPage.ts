import { useState, useRef, useEffect, useMemo } from 'react'
import {
  createShellHandleRequestBulkDelete,
  createShellHandleCloseBulkDelete,
  createShellHandleArchiveSessions,
  createShellHandleOpenSessionsPage,
  createShellHandleCloseSessionsPage,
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

/** The Sessions page (F-17): open and close, opening a session from its list, and its bulk archive and delete. */
export function useShellSessionsPage({
  handleArchiveThread, activeSessionId, focusSession, openNewSession,
}: ShellSessionsPageInputs) {
  // The Sessions page ("View all", F-17) takes the conversation's place beside
  // the sidebar; the mounted threads stay mounted under it. Any switch of the
  // active session closes it.
  const [sessionsPageOpen, setSessionsPageOpen] = useState(false)
  // The picks awaiting the page's one bulk delete confirmation; held through
  // its run, so the screen moving off a deleted session keeps the page up.
  const [bulkDeleteIds, setBulkDeleteIds] = useState<readonly string[] | null>(null)
  const bulkDeletePendingRef = useRef(false)
  bulkDeletePendingRef.current = bulkDeleteIds !== null
  useEffect(() => {
    if (!bulkDeletePendingRef.current) setSessionsPageOpen(false)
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
    () => createShellHandleOpenSessionsPage(setSessionsPageOpen),
    [],
  )
  const closeSessionsPage = useMemo(
    () => createShellHandleCloseSessionsPage(setSessionsPageOpen),
    [],
  )
  const openSessionFromList = useMemo(
    () => createShellHandleOpenListedSession(setSessionsPageOpen, focusSession),
    [focusSession],
  )
  const openNewSessionFromPage = useMemo(
    () => createShellHandleNewSessionFromList(setSessionsPageOpen, openNewSession),
    [openNewSession],
  )
  return {
    sessionsPageOpen, bulkDeleteIds, requestBulkDelete, closeBulkDelete, archivePickedSessions,
    openSessionsPage, closeSessionsPage, openSessionFromList, openNewSessionFromPage,
  }
}
