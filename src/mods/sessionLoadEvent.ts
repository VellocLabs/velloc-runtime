/**
 * `session.load` and `$.session.load` (F-25): the conversation about to be
 * swapped. `{ id }` resumes, `{ messages: [] }` clears, `{ messages }`
 * branches, both together rewind the running session. Pure: the swap itself
 * is the caller's core.
 */

import type { StoredRow } from './sessionAppendEvent'
import { sessionMessagesOf, type ModTranscriptEntry } from './sessionCompactEvent'

/** `SessionLoadInput`: the conversation to bind. */
export type SessionLoadInput = { id?: string; messages?: readonly ModTranscriptEntry[] }

/** `SessionLoadResult`: the session bound now, or why nothing changed. */
export type SessionLoadResult = { id: string } | { skip: string }

export type SessionLoadForm = 'resume' | 'clear' | 'branch' | 'rewind'

/** The swap, run once the chain hands it down. */
export type SessionLoadCore = () => Promise<SessionLoadResult>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkMessage(value: unknown, index: number): ModTranscriptEntry {
  const where = `$.session.load: messages[${index}]`
  if (!isRecord(value)) throw new TypeError(`${where} must be a message`)
  if (value.role !== 'user' && value.role !== 'assistant') throw new TypeError(`${where}.role must be "user" or "assistant"`)
  if (value.handle !== undefined && (typeof value.handle !== 'string' || value.handle === '')) {
    throw new TypeError(`${where}.handle must be a non-empty string`)
  }
  if (value.handle === undefined && typeof value.text !== 'string') throw new TypeError(`${where}.text must be a string`)
  return value as ModTranscriptEntry
}

/** The call's `e` from `$.session.load(args)`; a wrong shape is a TypeError naming it. */
export function sessionLoadArgsOf(value: unknown): SessionLoadInput {
  if (!isRecord(value)) throw new TypeError('$.session.load(args): args must be { id?, messages? }')
  const { id, messages } = value
  if (id !== undefined && (typeof id !== 'string' || id === '')) throw new TypeError('$.session.load: id must be a non-empty string')
  if (messages !== undefined && !Array.isArray(messages)) throw new TypeError('$.session.load: messages must be a list')
  if (id === undefined && messages === undefined) throw new TypeError('$.session.load: give id, messages or both')
  return {
    ...(id !== undefined ? { id } : {}),
    ...(messages !== undefined ? { messages: messages.map(checkMessage) } : {}),
  }
}

export function sessionLoadFormOf(input: SessionLoadInput): SessionLoadForm {
  if (input.messages === undefined) return 'resume'
  if (input.id !== undefined) return 'rewind'
  return input.messages.length === 0 ? 'clear' : 'branch'
}

/** `e` as hooks see it, frozen in shape: a kept row shows its `role` and
 *  `handle` alone; a note shows whole. */
export function pinnedLoadInput(input: SessionLoadInput): SessionLoadInput {
  return {
    ...(input.id !== undefined ? { id: input.id } : {}),
    ...(input.messages !== undefined
      ? {
          messages: input.messages.map(message =>
            message.handle !== undefined ? ({ role: message.role, handle: message.handle } as ModTranscriptEntry) : message,
          ),
        }
      : {}),
  }
}

export function isSessionLoadResult(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (typeof value.skip === 'string') return value.skip !== '' && value.id === undefined
  return typeof value.id === 'string' && value.id !== '' && value.skip === undefined
}

/** What the rows of a running conversation look like as `session.load`
 *  messages: every user and assistant row by its handle, nothing else. */
export function keptMessagesOf(rows: readonly StoredRow[]): ModTranscriptEntry[] {
  return sessionMessagesOf(rows).messages.map(message => ({ role: message.role, handle: message.handle } as ModTranscriptEntry))
}

/** The rows a rewind keeps, and the notes to append after them. */
export type RewindPlan = { keep: StoredRow[]; notes: string[] }

function toolCallIdsOf(row: StoredRow): { calls: string[]; results: string[] } {
  const message = isRecord(row.message) ? row.message : {}
  const parts = Array.isArray(message.content) ? message.content : []
  const calls: string[] = []
  const results: string[] = []
  for (const part of parts) {
    if (!isRecord(part)) continue
    if (part.type === 'tool-call' || part.type === 'tool_use') calls.push(String(part.toolCallId ?? part.id ?? ''))
    if (part.type === 'tool-result' || part.type === 'tool_result') results.push(String(part.toolCallId ?? part.tool_use_id ?? ''))
  }
  return { calls, results }
}

/**
 * The rewind `messages` asks of `rows`, or why it cannot be bound whole: the
 * running conversation's first messages, each by the handle the engine gave
 * and in order (one at least), then `user` notes of text with no handle. The
 * kept part runs up to and with the last kept message's row; a tool call it
 * keeps must keep its result.
 */
export function rewindPlanOf(rows: readonly StoredRow[], messages: readonly ModTranscriptEntry[]): RewindPlan | { refused: string } {
  const { messages: own, byHandle } = sessionMessagesOf(rows)
  let kept = 0
  while (kept < messages.length && messages[kept]!.handle !== undefined) {
    const handle = messages[kept]!.handle!
    const expected = own[kept]
    if (!expected) return { refused: `messages[${kept}] (${handle}) is past the end of the conversation` }
    if (expected.handle !== handle) {
      return { refused: `messages[${kept}] is ${handle}; the conversation's row there is ${expected.handle}: hand the first rows back in order` }
    }
    kept += 1
  }
  if (kept === 0) return { refused: 'a rewind keeps one row at least: read them with $.session.messages({ id }); clear with { messages: [] }' }
  const notes: string[] = []
  for (let index = kept; index < messages.length; index++) {
    const message = messages[index]!
    if (message.handle !== undefined) return { refused: `messages[${index}] has a handle after a note: kept rows come first` }
    if (message.role !== 'user' || (message.toolUses?.length ?? 0) > 0 || (message.toolResults?.length ?? 0) > 0) {
      return { refused: `messages[${index}] is not a user row of text: a note after the kept rows is text alone` }
    }
    if (message.text.trim() === '') return { refused: `messages[${index}] is an empty note` }
    notes.push(message.text)
  }
  const cut = rows.indexOf(byHandle.get(own[kept - 1]!.handle!)!)
  const keep = rows.slice(0, cut + 1)
  const open = new Set<string>()
  for (const row of keep) {
    const { calls, results } = toolCallIdsOf(row)
    for (const id of calls) open.add(id)
    for (const id of results) open.delete(id)
  }
  const unanswered = [...open][0]
  if (unanswered !== undefined) return { refused: `the cut keeps tool call ${unanswered} without its result` }
  return { keep, notes }
}
