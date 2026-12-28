import { useMemo, useRef, useEffect, type Dispatch, type SetStateAction } from 'react'
import { snapshotNeedsAnswer } from '@/utils/sessionNeedsAnswer'
import { parentsNeedingAnswer, withoutListedSideChats } from './sideChat'
import { SessionReadTracker, publishUnseenSince } from './sessionReadMarks'
import type { SessionListItem } from './Sidebar'
import { publishSessionStatuses } from './sessionStatusStore'
import { sessionStatusEntries, type SessionActivityById } from './sessionStatusEntries'
import { useContributionsSnapshot } from './mods/modContributionsView'
import { hiddenSessionIds } from './sessionVisibility'
import { unlistedAppSessionKey, unlistedAppSessionIds, unlistedAppSessionSet } from './apps/appLaunch'
import { useShownApp } from './apps/appView'
import { isRuntimeReady } from './RuntimeConnectionBanner'
import { useAppViewAsks } from './apps/appViewAsk'
import { useModelsLandingAsks } from './apps/providerSettingsAsk'
import type { RuntimeConnection, ConnectionState } from '../runtimeClient/RuntimeConnection'
import type { SettingsSectionId } from './settings/SettingsScreen'
import type { BrowserRuntimeClientState } from './browserRuntimeClientState'
import type { SessionPaneRecord } from './layout/paneLayout'
import type { LocalSessionEntry } from './useSessionManager'

/**
 * An opaque identity of what a snapshot is halted ON — the ids of its pending
 * tool-use confirms, permissions, plan approvals and user interactions, in a
 * stable order. Two snapshots halted on the same asks give the same key; a
 * new ask after an answer gives a different one. Empty when nothing pends.
 * Feeds `needsInputKeys` of the attention reconcile — the counterpart of
 * `snapshotNeedsAnswer`, which only says THAT the session is halted.
 */
function snapshotAskKey(
  snapshot: Parameters<typeof snapshotNeedsAnswer>[0],
): string {
  if (!snapshot) return ''
  const ids = [
    ...(snapshot.approvalQueue ?? []).map(item => item.approvalCallId),
    ...Object.keys(snapshot.pendingPermissions ?? {}),
    ...Object.keys(snapshot.pendingPlanApproval ?? {}),
    ...Object.keys(snapshot.pendingUserInteraction ?? {}),
  ]
  return ids.sort().join('\u0000')
}

export interface ShellSessionItemsInputs {
  runtimeConnection: (() => Promise<RuntimeConnection>) | undefined
  connectionState: ConnectionState | null
  sessions: LocalSessionEntry[]
  activeSessionId: string
  runningSessionIds: ReadonlySet<string>
  summaryNeedsAnswerIds: ReadonlySet<string>
  sessionActivity: SessionActivityById
  sessionReplies: ReadonlyMap<string, number>
  sessionsWithPendingQuestions: ReadonlySet<string>
  customizeOpen: boolean
  conversationCovered: boolean
  sessionStates: ReadonlyMap<string, BrowserRuntimeClientState>
  settingsSection: SettingsSectionId | null
  setSettingsSection: Dispatch<SetStateAction<SettingsSectionId | null>>
  activePaneRecord: SessionPaneRecord
  updatePaneRecord: (fn: (prev: SessionPaneRecord) => SessionPaneRecord, sessionId?: string) => void
  handleOpenApp: (type: string) => string
  setProviderSettingsRequest: Dispatch<SetStateAction<{ providerId: string; seq: number; } | null>>
}

/** The session rows the sidebar, tab strip and attention read: answer and unread marks, rows hidden by a channel or an app, and the shown app. */
export function useShellSessionItems({
  runtimeConnection, connectionState, sessions, activeSessionId, runningSessionIds,
  summaryNeedsAnswerIds, sessionActivity, sessionReplies, sessionsWithPendingQuestions,
  customizeOpen, conversationCovered, sessionStates, settingsSection, setSettingsSection,
  activePaneRecord, updatePaneRecord, handleOpenApp, setProviderSettingsRequest,
}: ShellSessionItemsInputs) {
  // sessionItems intentionally excludes `isActive` — the Sidebar
  // computes that internally from the separate `activeSessionId`
  // prop. Keeping it out lets sessions+sessionItems be stable across
  // switches, so React.memo on AssistantUiThread can shallow-compare
  // and skip re-renders of hidden mounted siblings.
  // Sessions HALTED awaiting the user: snapshot-derived approval controls
  // (plan / permission asks, read per mounted session) unioned with the
  // thread-reported unanswered questions. Drives the session-list attention dot.
  const needsAnswerSessionIds = useMemo(() => {
    const ids = new Set<string>()
    // Three sources, unioned: client snapshots (mounted sessions — immediate,
    // no summary-coalesce latency), the worker summary flag (covers sessions
    // whose client was disposed on mount-LRU eviction), and thread-reported
    // AskUserQuestion cards (which don't ride the worker snapshot).
    for (const [sessionId, sessionState] of sessionStates) {
      if (snapshotNeedsAnswer(sessionState.snapshot)) ids.add(sessionId)
    }
    for (const sessionId of summaryNeedsAnswerIds) ids.add(sessionId)
    for (const sessionId of sessionsWithPendingQuestions) ids.add(sessionId)
    return ids
  }, [sessionStates, summaryNeedsAnswerIds, sessionsWithPendingQuestions])

  // WHICH ask each halted session is halted on, for the sessions whose
  // snapshot is mounted. The attention queue's event id is per session, so
  // this is what lets it tell "answered and asked again" from "the same ask
  // blinked" (see `sessionAttention` — Identity). Summary-only and
  // thread-reported sessions carry no key; that reads as unknown, not as new.
  const needsInputAskKeys = useMemo(() => {
    const keys = new Map<string, string>()
    for (const [sessionId, sessionState] of sessionStates) {
      const key = snapshotAskKey(sessionState.snapshot)
      if (key) keys.set(sessionId, key)
    }
    return keys
  }, [sessionStates])

  // A listed side chat waiting for the person marks its parent's row too.
  const sideChatParentsNeedingAnswer = useMemo(
    () => parentsNeedingAnswer(sessions, needsAnswerSessionIds),
    [sessions, needsAnswerSessionIds],
  )
  // How many replies each session got that this client has not seen, and
  // since when the open one was unseen, for the row count and the
  // transcript's "New" divider.
  const readTrackerRef = useRef<SessionReadTracker | null>(null)
  readTrackerRef.current ??= new SessionReadTracker()
  const readTracker = readTrackerRef.current
  const readMarks = useMemo(
    () =>
      readTracker.update(
        sessions.map(s => ({
          sessionId: s.sessionId,
          updatedAt: s.updatedAt,
          replies: sessionReplies.get(s.sessionId),
        })),
        activeSessionId ?? null,
      ),
    [readTracker, sessions, sessionReplies, activeSessionId],
  )
  const unreadCounts = readMarks.unread
  useEffect(() => {
    publishUnseenSince(readMarks.unseenSince)
  }, [readMarks])
  const allSessionItems: SessionListItem[] = useMemo(
    () =>
      sessions.map(s => ({
        sessionId: s.sessionId,
        title: s.title,
        templateType: s.templateType,
        // Feeds the sidebar's Projects node — already persisted in the
        // session's `meta.json` and already on the summary broadcast, so
        // grouping by it costs no extra reads.
        projectRoot: s.projectRoot,
        spawnerSessionId: s.spawnerSessionId,
        teammateName: s.teammateName,
        parentSessionId: s.parentSessionId,
        lineageKind: s.lineageKind,
        familyName: s.familyName,
        detached: s.detached,
        starting: s.starting,
        startFailed: s.startFailed,
        sideChat: s.sideChat,
        archived: s.archived,
        shutdown: s.shutdown,
        shutdownAt: s.shutdownAt,
        previewText: s.previewText,
        updatedAt: s.updatedAt,
        // Only the topbar tab strip reads it: a lead's teammates are ordered
        // newest-first, so the child just spawned sits next to the lead.
        createdAt: s.createdAt,
        lastComposerEditAt: s.lastComposerEditAt,
        pinned: s.pinned,
        renamed: s.renamed === true,
        messageCount: s.messageCount,
        running: runningSessionIds.has(s.sessionId),
        needsAnswer: needsAnswerSessionIds.has(s.sessionId),
        ...(sideChatParentsNeedingAnswer.has(s.sessionId) ? { sideChatNeedsAnswer: true } : {}),
        ...(unreadCounts.has(s.sessionId) ? { unreadCount: unreadCounts.get(s.sessionId) } : {}),
      })),
    [sessions, runningSessionIds, needsAnswerSessionIds, sideChatParentsNeedingAnswer, unreadCounts],
  )

  // The transcript's start cards and session chips read what the runtime
  // published about a session from this index, never from the runtime.
  useEffect(() => {
    publishSessionStatuses(sessionStatusEntries(allSessionItems, sessionActivity))
  }, [allSessionItems, sessionActivity])

  // Sessions this channel does not show: a type its launcher catalog does not
  // list (a `team` created on beta, opened on stable), a plugin type no plugin
  // offers now, plus that session's teammates. See `sessionVisibility.ts`.
  // Re-judged when a plugin is switched, removed, or its provider comes back;
  // null until the first snapshot, which hides no plugin type.
  const modContributions = useContributionsSnapshot()
  const hiddenIds = useMemo(
    () => hiddenSessionIds(allSessionItems, modContributions),
    [allSessionItems, modContributions],
  )
  const appTypes = useMemo(() => new Set((modContributions?.apps ?? []).map(app => app.type)), [modContributions])
  const unlistedKey = useMemo(
    () => unlistedAppSessionKey(unlistedAppSessionIds(sessions, appTypes, activeSessionId)),
    [sessions, appTypes, activeSessionId],
  )
  const unlistedIds = useMemo(() => unlistedAppSessionSet(unlistedKey), [unlistedKey])
  // The app on screen (F-40): its icon pressed; covered, its pane closes.
  const shownAppType = useShownApp({
    sessionId: activeSessionId,
    templateType: activeSessionId ? sessions.find(entry => entry.sessionId === activeSessionId)?.templateType : undefined,
    appTypes,
    record: activePaneRecord,
    covered: settingsSection !== null || customizeOpen || conversationCovered,
    updatePaneRecord,
    runtimeConnection,
    linkReady: isRuntimeReady(connectionState),
  })
  // What an app's background module asks of the pages: the app opened, or its pane closed.
  useAppViewAsks({ runtimeConnection, openApp: handleOpenApp, shownAppType, updatePaneRecord })
  const modelsLandingRequest = useModelsLandingAsks({
    runtimeConnection,
    onModels: settingsSection === 'models',
    openModels: () => {
      setProviderSettingsRequest(null)
      setSettingsSection('models')
    },
  })

  // THE one place teammates and channel-hidden sessions are dropped.
  // Everything the sidebar, the search corpus and the thread list read is this
  // filtered array, so no component has to know what a team or a channel is;
  // the unfiltered array above exists only for the tab strip, which is where a
  // teammate becomes reachable.
  // A side chat stays in its parent's pane (F-36): neither the sidebar nor the
  // tab strip lists it while the parent is listed.
  const sessionItems: SessionListItem[] = useMemo(
    () =>
      withoutListedSideChats(allSessionItems).filter(
        s => !s.spawnerSessionId && !hiddenIds.has(s.sessionId) && !unlistedIds.has(s.sessionId),
      ),
    [allSessionItems, hiddenIds, unlistedIds],
  )
  // The tab strip reads every visible session, teammates included — a hidden
  // lead takes its whole family out of it.
  const tabSessionItems: SessionListItem[] = useMemo(
    () => withoutListedSideChats(allSessionItems).filter(s => !hiddenIds.has(s.sessionId)),
    [allSessionItems, hiddenIds],
  )
  return {
    needsAnswerSessionIds, needsInputAskKeys, allSessionItems, modContributions, hiddenIds,
    shownAppType, modelsLandingRequest, sessionItems, tabSessionItems,
  }
}
