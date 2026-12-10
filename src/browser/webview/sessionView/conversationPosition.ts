/**
 * Where a session's conversation stood (P-6). The conversation is virtualized, so the position is a
 * row, not a pixel offset: the message at the viewport's top and how far its top sits from the
 * viewport's top, or "at the bottom".
 */

/**
 * A row position also records the viewport width and the row's height when saved: a different
 * width rewraps the text, so the offset is then taken as the same fraction of the row.
 */
export type ConversationAnchor = { messageId: string; offsetPx: number; rowHeightPx?: number; viewWidthPx?: number }
export type ConversationPosition = { atBottom: true } | ConversationAnchor

function positiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** Security: a stored value is untrusted; anything that is not a position is null. */
export function parseConversationPosition(value: unknown): ConversationPosition | null {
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
