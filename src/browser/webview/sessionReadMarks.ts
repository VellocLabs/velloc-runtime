/**
 * What this client has seen of each session's transcript, for the unread
 * count on a session row and the "New" divider in its transcript (F-17).
 * Client view state, held in memory: a reload starts every session as seen.
 *
 * Contract: a mark is the session's reply count (`replies`, from the runtime)
 * and `updatedAt` (its transcript clock) when this client last had it open,
 * or when it was first listed. A session that is not open has
 * `replies - mark` unread replies; a count that goes down (clear, compaction)
 * moves the mark down with it. A session whose count is not published keeps
 * the last one seen. A mark with no transcript time yet (the row was listed
 * before its summary) follows the row, and so does the session just left,
 * for `LEAVE_GRACE_MS`: the list trails what its transcript already showed.
 */
import { useSyncExternalStore } from 'react'

export type ReadMarkRow = {
  sessionId: string
  updatedAt?: number
  /** The runtime's count of replies with text; absent when not published. */
  replies?: number
}

type ReadMark = { updatedAt: number; replies: number | undefined }

/** How long after leaving a session its list updates still count as seen. */
export const LEAVE_GRACE_MS = 2_000

export type ReadMarkUpdate = {
  /** Unread reply counts (all above 0) of the sessions not open. */
  unread: ReadonlyMap<string, number>
  /**
   * For the open session, when it was opened unread: the transcript time it
   * had been seen up to. Messages after it are new.
   */
  unseenSince: ReadonlyMap<string, number>
}

function sameCounts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false
  for (const [id, n] of a) if (b.get(id) !== n) return false
  return true
}

/**
 * Tracks the marks across updates. `update` is idempotent for the same input,
 * so a repeated render computes the same result.
 */
export class SessionReadTracker {
  private readonly marks = new Map<string, ReadMark>()
  private readonly lastReplies = new Map<string, number>()
  private openSessionId: string | null = null
  private openedSince: { sessionId: string; since: number } | null = null
  private left: { sessionId: string; at: number } | null = null
  private unread: ReadonlyMap<string, number> = new Map()

  /** `now`: the client clock, used only for the leave grace. */
  update(
    rows: readonly ReadMarkRow[],
    activeSessionId: string | null,
    now: number = Date.now(),
  ): ReadMarkUpdate {
    if (activeSessionId !== this.openSessionId) {
      if (this.openSessionId !== null) this.left = { sessionId: this.openSessionId, at: now }
      this.openSessionId = activeSessionId
      this.openedSince = null
      const mark = activeSessionId ? this.marks.get(activeSessionId) : undefined
      if (activeSessionId && mark && (this.unread.get(activeSessionId) ?? 0) > 0) {
        this.openedSince = { sessionId: activeSessionId, since: mark.updatedAt }
      }
    }
    const unread = new Map<string, number>()
    const listed = new Set<string>()
    for (const row of rows) {
      listed.add(row.sessionId)
      if (row.replies !== undefined) this.lastReplies.set(row.sessionId, row.replies)
      const replies = this.lastReplies.get(row.sessionId)
      const mark = this.marks.get(row.sessionId)
      const justLeft =
        this.left?.sessionId === row.sessionId && now - this.left.at < LEAVE_GRACE_MS
      if (!mark || mark.updatedAt === 0 || justLeft || row.sessionId === activeSessionId) {
        this.marks.set(row.sessionId, { updatedAt: row.updatedAt ?? 0, replies })
        continue
      }
      if (replies === undefined) continue
      if (mark.replies === undefined || replies < mark.replies) {
        this.marks.set(row.sessionId, { ...mark, replies })
        continue
      }
      if (replies > mark.replies) unread.set(row.sessionId, replies - mark.replies)
    }
    for (const sessionId of [...this.marks.keys()]) {
      if (listed.has(sessionId)) continue
      this.marks.delete(sessionId)
      this.lastReplies.delete(sessionId)
    }
    // The same map object while its counts are unchanged, so a switch that
    // marks nothing read keeps the session rows as they were.
    if (!sameCounts(unread, this.unread)) this.unread = unread
    const unseenSince = new Map<string, number>()
    if (this.openedSince) unseenSince.set(this.openedSince.sessionId, this.openedSince.since)
    return { unread: this.unread, unseenSince }
  }
}

type TranscriptRow = { role?: string; createdAt?: Date; metadata?: { custom?: Record<string, unknown> } }

/** A message the person wrote here: a user row, unless a mod sent it not as the person. */
function isOwnMessage(row: TranscriptRow | undefined): boolean {
  if (row?.role !== 'user') return false
  const pluginPrompt = row.metadata?.custom?.pluginPrompt as { asUser?: boolean } | undefined
  return pluginPrompt === undefined || pluginPrompt.asUser === true
}

/**
 * The transcript time of a row read from the transcript (it carries a line
 * range), else undefined: a row with no transcript entry gets its
 * `createdAt` from the client clock.
 */
function transcriptTimeOf(row: TranscriptRow | undefined): number | undefined {
  if (typeof row?.metadata?.custom?.lineFrom !== 'number') return undefined
  const at = row.createdAt?.getTime()
  return at === undefined || Number.isNaN(at) ? undefined : at
}

/**
 * Index of the earliest row whose transcript time is after `since` (ms), or
 * -1 when none is. Scans from the end, as the new rows are the tail, and
 * stops at the first row stamped at or before `since`. Rows with no
 * transcript time are passed over: the divider goes before a stamped row.
 * The person's own messages are never unseen: the divider goes before the
 * first newer row that is not one.
 */
export function firstMessageAfter(messages: readonly TranscriptRow[], since: number): number {
  let first = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index]
    const at = transcriptTimeOf(row)
    if (at === undefined) continue
    if (at <= since) break
    if (!isOwnMessage(row)) first = index
  }
  return first
}

// The open session's unseen-since time, published by the shell for its
// transcript, which never reads the session list.
type Listener = () => void
let published: ReadonlyMap<string, number> = new Map()
const listeners = new Set<Listener>()

export function publishUnseenSince(next: ReadonlyMap<string, number>): void {
  if (next.size === published.size && [...next].every(([id, at]) => published.get(id) === at)) {
    return
  }
  published = next
  for (const listener of listeners) listener()
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The transcript time this session had been seen up to, while it is open unread. */
export function useUnseenSince(sessionId: string | undefined): number | null {
  return useSyncExternalStore(
    subscribe,
    () => (sessionId ? (published.get(sessionId) ?? null) : null),
    () => null,
  )
}
