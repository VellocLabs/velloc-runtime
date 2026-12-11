/**
 * One session's view as this client left it (F-43): its pane layout and side panels, where its
 * conversation was scrolled, its terminal tabs, what had focus with the caret in it, and every part
 * a UI registered (`viewPartRegistry.ts`). Every part is optional; `usedAt` orders the cap.
 */
import { sanitizeSessionPaneRecord } from '../layout/layoutSanitize'
import type { SessionPaneRecord } from '../layout/paneLayout'
import { sanitizeSessionTerminals, type SessionTerminalMemory } from '../terminal/terminalMemory'
import { parseConversationPosition, type ConversationPosition } from './conversationPosition'
import {
  isRegisteredViewPart,
  isViewPartName,
  loadViewPart,
  registerViewPart,
  VIEW_PART_MAX_UNREGISTERED,
} from './viewPartRegistry'

/** A text selection; `backward` when the caret sits at `start`, `file` when a file editor saved it. */
export type CaretMemory = { start: number; end: number; backward?: boolean; file?: string }

/** The focused element, by its `data-view-focus` name, and the caret in it when it has one. */
export type FocusMemory = { target: string; caret?: CaretMemory }

export type SessionViewParts = {
  layout?: SessionPaneRecord
  scroll?: ConversationPosition
  terminal?: SessionTerminalMemory
  focus?: FocusMemory
}

export type SessionViewPart = keyof SessionViewParts

export type SessionView = SessionViewParts & {
  /** When the session was last shown or its view changed, ms since the epoch. */
  usedAt: number
  /** A registered part's value, by part name. */
  [part: string]: unknown
}

/** `data-view-focus` names: a letter, then letters, digits and dashes. */
const FOCUS_TARGET = /^[a-z][a-z0-9-]{0,39}$/

const CARET_MAX = 10_000_000

const CARET_FILE_MAX = 4096

function caretOffset(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= CARET_MAX ? value : null
}

/** The file a caret was saved for; a stored value is untrusted, so a damaged one is dropped. */
function caretFile(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= CARET_FILE_MAX ? value : undefined
}

export function isFocusTargetName(value: unknown): value is string {
  return typeof value === 'string' && FOCUS_TARGET.test(value)
}

/** Security: a stored value is untrusted; a damaged caret is dropped, a damaged target is null. */
export function sanitizeFocusMemory(value: unknown): FocusMemory | null {
  if (!value || typeof value !== 'object') return null
  const entry = value as Record<string, unknown>
  if (!isFocusTargetName(entry.target)) return null
  const focus: FocusMemory = { target: entry.target }
  const caret = entry.caret as Record<string, unknown> | undefined
  if (caret && typeof caret === 'object') {
    const start = caretOffset(caret.start)
    const end = caretOffset(caret.end)
    if (start !== null && end !== null && start <= end) {
      const file = caretFile(caret.file)
      const selection: CaretMemory = { start, end }
      if (caret.backward === true) selection.backward = true
      if (file !== undefined) selection.file = file
      focus.caret = selection
    }
  }
  return focus
}

registerViewPart('layout', raw => (raw && typeof raw === 'object' ? sanitizeSessionPaneRecord(raw) : undefined))
registerViewPart('scroll', raw => parseConversationPosition(raw) ?? undefined)
registerViewPart('terminal', raw => sanitizeSessionTerminals(raw) ?? undefined)
registerViewPart('focus', raw => sanitizeFocusMemory(raw) ?? undefined)

/** Whether a view holds any part. */
export function hasViewParts(view: SessionView): boolean {
  return Object.keys(view).some(name => name !== 'usedAt' && view[name] !== undefined)
}

/**
 * Security: localStorage and the runtime's rows are untrusted, so each part is checked on its own
 * (`loadViewPart`); a part that does not load is left out and the rest is kept. Null when nothing
 * is usable.
 */
export function sanitizeSessionView(value: unknown): SessionView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entry = value as Record<string, unknown>
  const usedAt = typeof entry.usedAt === 'number' && Number.isFinite(entry.usedAt) && entry.usedAt >= 0 ? entry.usedAt : 0
  const view: SessionView = { usedAt }
  let unregistered = 0
  for (const [name, raw] of Object.entries(entry)) {
    if (!isViewPartName(name)) continue
    if (!isRegisteredViewPart(name) && ++unregistered > VIEW_PART_MAX_UNREGISTERED) continue
    const part = loadViewPart(name, raw)
    if (part !== undefined) view[name] = part
  }
  return hasViewParts(view) ? view : null
}

/** The records of a stored map, each sanitized; damaged entries are left out. */
export function sanitizeSessionViews(value: unknown): Map<string, SessionView> {
  const out = new Map<string, SessionView>()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [sessionId, entry] of Object.entries(value as Record<string, unknown>)) {
    const view = sessionId ? sanitizeSessionView(entry) : null
    if (view) out.set(sessionId, view)
  }
  return out
}

/** The `keep` most recently used ids of `views`; the rest are the ones to drop. */
export function leastRecentlyUsed(views: ReadonlyMap<string, SessionView>, keep: number): string[] {
  if (views.size <= keep) return []
  return [...views.entries()]
    .sort((a, b) => b[1].usedAt - a[1].usedAt)
    .slice(Math.max(0, keep))
    .map(([id]) => id)
}
