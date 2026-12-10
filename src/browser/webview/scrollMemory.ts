/**
 * Where the window's scroll regions stood (F-43): the docked sidebar's list, and each session's
 * conversation. Each is saved as it scrolls into a localStorage item whose runtime copy is this
 * client's UI state. The sidebar's is put back when the window's page next shows; a session's
 * conversation whenever that session comes to the front again: after a switch, after its thread was
 * unmounted, and in a reopened window, where both land before its ready signal so the frame matches
 * the picture of its last one. (P-6)
 *
 * The conversation is virtualized, so its position is kept as a row, not a pixel offset: the message
 * at the viewport's top and how far its top sits from the viewport's top, or "at the bottom".
 */
import { readStoredActiveSessionId } from './bootSessionPointer'
import { noteUiStateItem } from './uiState/uiStateItems'

export const SIDEBAR_SCROLL_STORAGE_KEY = 'nexus:sidebar:scrollTop'
export const CONVERSATION_SCROLL_STORAGE_KEY = 'nexus:conversation:scroll'

/** A scroll is saved once it has been still this long. */
export const SCROLL_SAVE_DELAY_MS = 200
/** A conversation whose transcript is in but lacks the saved message gives up restoring after this. */
export const SCROLL_RESTORE_MAX_MS = 1500
/** How long a restore waits for its position to land before the ready signal stops waiting for it. */
export const SCROLL_RESTORE_CONTENT_WAIT_MS = 5000
/** How long a restored position is kept against loading content, unless the person acts first. */
export const SCROLL_RESTORE_KEEP_MS = 10_000

/** Sessions whose conversation position is kept; the least recently saved go first. */
export const CONVERSATION_SCROLL_MAX_SESSIONS = 50

/**
 * A row position also records the viewport width and the row's height when saved: a different
 * width rewraps the text, so the offset is then taken as the same fraction of the row.
 */
export type ConversationAnchor = { messageId: string; offsetPx: number; rowHeightPx?: number; viewWidthPx?: number }
export type ConversationPosition = { atBottom: true } | ConversationAnchor
export type ConversationScroll = { sessionId: string } & ConversationPosition

export type RowBox = { index: number; top: number; bottom: number }

function readItem(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function writeItem(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value)
  } catch {
    // Storage may be unavailable; the position is simply not kept.
  }
  noteUiStateItem(key)
}

export function parseSidebarScroll(raw: string | null): number | null {
  if (raw === null) return null
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null
}

function positiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function parsePosition(value: unknown): ConversationPosition | null {
  if (!value || typeof value !== 'object') return null
  const entry = value as Record<string, unknown>
  if (entry.atBottom === true) return { atBottom: true }
  if (typeof entry.messageId === 'string' && entry.messageId && typeof entry.offsetPx === 'number' &&
      Number.isFinite(entry.offsetPx)) {
    const anchor: ConversationAnchor = { messageId: entry.messageId, offsetPx: Math.round(entry.offsetPx) }
    if (positiveNumber(entry.rowHeightPx)) anchor.rowHeightPx = Math.round(entry.rowHeightPx)
    if (positiveNumber(entry.viewWidthPx)) anchor.viewWidthPx = Math.round(entry.viewWidthPx)
    return anchor
  }
  return null
}

/** The saved conversation positions by session id, oldest first; damaged entries are left out. */
export function parseConversationScrolls(raw: string | null): Map<string, ConversationPosition> {
  const out = new Map<string, ConversationPosition>()
  if (!raw) return out
  try {
    const value = JSON.parse(raw) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return out
    for (const [sessionId, entry] of Object.entries(value as Record<string, unknown>)) {
      const position = parsePosition(entry)
      if (sessionId && position) out.set(sessionId, position)
    }
  } catch {
    // A damaged item is no position.
  }
  return out
}

export function readSidebarScroll(): number | null {
  return parseSidebarScroll(readItem(SIDEBAR_SCROLL_STORAGE_KEY))
}

export function writeSidebarScroll(scrollTop: number): void {
  writeItem(SIDEBAR_SCROLL_STORAGE_KEY, String(Math.max(0, Math.round(scrollTop))))
}

/** `sessionId`'s saved conversation position, or null. */
export function readConversationScroll(sessionId: string): ConversationPosition | null {
  return parseConversationScrolls(readItem(CONVERSATION_SCROLL_STORAGE_KEY)).get(sessionId) ?? null
}

/** Saves one session's position as the newest, dropping the oldest past the cap. */
export function writeConversationScroll(position: ConversationScroll): void {
  const all = parseConversationScrolls(readItem(CONVERSATION_SCROLL_STORAGE_KEY))
  const { sessionId, ...rest } = position
  const saved = all.get(sessionId)
  if (saved && JSON.stringify(saved) === JSON.stringify(rest) && [...all.keys()].pop() === sessionId) return
  all.delete(sessionId)
  all.set(sessionId, rest)
  while (all.size > CONVERSATION_SCROLL_MAX_SESSIONS) all.delete(all.keys().next().value as string)
  writeItem(CONVERSATION_SCROLL_STORAGE_KEY, JSON.stringify(Object.fromEntries(all)))
}

/**
 * The conversation's position from its rows' boxes (viewport coordinates): the first row whose
 * bottom is below the viewport's top, and its top's distance from the viewport's top (0 or less).
 * Null when no row reaches into the viewport.
 */
export function anchorRow(
  viewportTop: number,
  rows: readonly RowBox[],
): { index: number; offsetPx: number; heightPx: number } | null {
  let best: RowBox | null = null
  for (const row of rows) {
    if (row.bottom <= viewportTop) continue
    if (!best || row.top < best.top) best = row
  }
  return best
    ? { index: best.index, offsetPx: Math.round(best.top - viewportTop), heightPx: Math.round(best.bottom - best.top) }
    : null
}

/**
 * The offset to restore a saved anchor at, checked against the view it was saved in. The same width
 * (within 1 px) wraps the text the same way: the saved offset, exact. A different width rewraps it:
 * the same fraction of the row's height now, an approximate position. A row whose top was below the
 * viewport's top (a positive offset) keeps its offset.
 */
export function anchorOffsetFor(saved: ConversationAnchor, viewWidthPx: number, rowHeightPx: number): number {
  const sameView = saved.viewWidthPx === undefined || Math.abs(saved.viewWidthPx - viewWidthPx) <= 1
  if (sameView || saved.offsetPx >= 0 || !saved.rowHeightPx || rowHeightPx <= 0) return saved.offsetPx
  const fraction = Math.min(1, -saved.offsetPx / saved.rowHeightPx)
  return -Math.round(fraction * rowHeightPx)
}

/** How far to move `scrollTop` so the row's top sits `offsetPx` below the viewport's top. */
export function scrollDeltaToAnchor(rowTop: number, viewportTop: number, offsetPx: number): number {
  return rowTop - viewportTop - offsetPx
}

// --- Restore bookkeeping -------------------------------------------------------------------------
// Read first when the shell renders, after the boot has put the runtime's items into storage.

type RestoreState = { sidebar: boolean; conversation: boolean }

let restore: RestoreState | null = null
const listeners = new Set<() => void>()

function state(): RestoreState {
  if (restore) return restore
  const active = readStoredActiveSessionId()
  const conversation = active ? readConversationScroll(active) : null
  restore = {
    sidebar: readSidebarScroll() !== null,
    conversation: conversation !== null && !('atBottom' in conversation),
  }
  return restore
}

function changed(): void {
  for (const listener of listeners) listener()
}

/** A saved position still waits to be put back. */
export function isScrollRestorePending(): boolean {
  const current = state()
  return current.sidebar || current.conversation
}

export function subscribeScrollRestore(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

let sidebarTaken = false

/**
 * The sidebar's saved position until a docked list has started putting it back
 * (`markSidebarRestoreTaken`); null when there is none or it was taken. A rail, or a list unmounted
 * before it was shown, does not take it, so a list docked later still gets it.
 */
export function sidebarRestoreTarget(): number | null {
  return sidebarTaken ? null : readSidebarScroll()
}

export function markSidebarRestoreTaken(): void {
  sidebarTaken = true
}

export function finishSidebarRestore(): void {
  const current = state()
  if (!current.sidebar) return
  current.sidebar = false
  changed()
}

/** The row position to put back in `sessionId`'s conversation; null at the bottom or when none is saved. */
export function conversationRestoreTarget(sessionId: string): ConversationAnchor | null {
  const saved = readConversationScroll(sessionId)
  return saved && !('atBottom' in saved) ? saved : null
}

/** The boot's wait for the shown conversation's position is over (landed, or given up). */
export function finishConversationRestore(): void {
  const current = state()
  if (!current.conversation) return
  current.conversation = false
  changed()
}

/** Test seam: forget the bookkeeping, as in a fresh page. */
export function resetScrollRestoreForTesting(): void {
  restore = null
  sidebarTaken = false
  listeners.clear()
}
