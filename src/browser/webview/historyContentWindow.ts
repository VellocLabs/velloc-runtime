import { createContext } from 'react'
import type { ThreadMessageLike } from '@assistant-ui/react'

import { INITIAL_ACTIVE_TAIL, MESSAGE_TAIL_KEEP } from './messageVirtualization'

/**
 * Which conversation rows hand their content to assistant-ui. Rows the virtualizer does not keep go as
 * stubs (same id, role and metadata, empty content). A kept row renders only once assistant-ui holds its
 * content; the last `MESSAGE_TAIL_KEEP` rows always carry content.
 */

export type HistoryContentWindow = {
  /** Rows the virtualizer last asked for; null until it first reports. */
  readonly wanted: ReadonlySet<number> | null
  /** Called by the virtualizer with the rows it keeps, ascending. */
  publish(rows: readonly number[]): void
}

/** Absent outside a thread that windows its content — every row is real. */
export const HistoryContentWindowContext =
  createContext<HistoryContentWindow | null>(null)

/** Whether row `index` of `count` carries its content. */
export function isRowMaterialized(
  index: number,
  count: number,
  wanted: ReadonlySet<number> | null,
): boolean {
  if (index >= count - MESSAGE_TAIL_KEEP) return true
  // Before the first report the virtualizer renders exactly this tail.
  if (wanted === null) return index >= count - INITIAL_ACTIVE_TAIL
  return wanted.has(index)
}

/**
 * Rows materialized ahead of a newly wanted run, in the direction it grows. Each materialization costs
 * one O(history) sync, so chunks make them rarer (F-22).
 */
export const HISTORY_MATERIALIZE_CHUNK = 50

/**
 * How far (in rows) a materialized row may sit from every row the virtualizer keeps before rows go back
 * to stubs. Twice the chunk, so a row materialized ahead is not released before the window has moved
 * past it, and the held set stays bounded however far the reader scrolls (F-22).
 */
export const HISTORY_RELEASE_DISTANCE = 2 * HISTORY_MATERIALIZE_CHUNK

/**
 * The rows to materialize after the virtualizer publishes `rows`: `rows`, a chunk ahead of each newly
 * wanted run (none on the first publish or past the highest published row), and the rows of `current`
 * near `rows`. Once a held row is more than `release` rows from all of `rows`, every row more than
 * `release - chunk` away goes back to a stub at once, so releases, like materializations, happen about
 * once per chunk of travel. Returns `current` when the set is unchanged.
 */
export function nextWantedRows(
  current: ReadonlySet<number> | null,
  rows: readonly number[],
  chunk = HISTORY_MATERIALIZE_CHUNK,
  release = HISTORY_RELEASE_DISTANCE,
): ReadonlySet<number> {
  const next = new Set(current ?? [])
  for (const row of rows) next.add(row)
  if (current === null) return next
  if (chunk > 0) addChunks(next, current, rows, chunk)
  if (release > 0 && rows.length > 0) releaseFarRows(next, rows, release, Math.max(0, release - chunk))
  return sameRows(next, current) ? current : next
}

function addChunks(
  next: Set<number>,
  current: ReadonlySet<number>,
  rows: readonly number[],
  chunk: number,
): void {
  let last = -1
  for (const row of rows) if (row > last) last = row
  const fresh = rows.filter(row => !current.has(row)).sort((a, b) => a - b)
  const add = (from: number, to: number): void => {
    for (let row = Math.max(0, from); row <= Math.min(last, to); row++) next.add(row)
  }
  // Each contiguous run of fresh rows, extended by where it touches `current`.
  for (let start = 0; start < fresh.length; ) {
    let end = start
    while (end + 1 < fresh.length && fresh[end + 1] === fresh[end]! + 1) end++
    const low = fresh[start]!
    const high = fresh[end]!
    const heldAbove = current.has(high + 1)
    const heldBelow = current.has(low - 1)
    if (heldAbove && !heldBelow) add(low - chunk, low - 1)
    else if (heldBelow && !heldAbove) add(high + 1, high + chunk)
    else if (!heldAbove && !heldBelow) {
      const half = Math.ceil(chunk / 2)
      add(low - half, high + half)
    }
    start = end + 1
  }
}

/** When a row of `next` is farther than `release` from all of `rows`, drops every row farther than `keep`. */
function releaseFarRows(
  next: Set<number>,
  rows: readonly number[],
  release: number,
  keep: number,
): void {
  const kept = [...rows].sort((a, b) => a - b)
  const distance = new Map<number, number>()
  let farthest = 0
  for (const row of next) {
    let low = 0
    let high = kept.length - 1
    // The nearest kept row at or above `row`, then the one below it.
    while (low < high) {
      const mid = (low + high) >> 1
      if (kept[mid]! < row) low = mid + 1
      else high = mid
    }
    const above = Math.abs(kept[low]! - row)
    const below = low > 0 ? Math.abs(row - kept[low - 1]!) : Number.POSITIVE_INFINITY
    const nearest = Math.min(above, below)
    distance.set(row, nearest)
    if (nearest > farthest) farthest = nearest
  }
  if (farthest <= release) return
  for (const [row, nearest] of distance) if (nearest > keep) next.delete(row)
}

function sameRows(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false
  for (const row of a) if (!b.has(row)) return false
  return true
}

/** `metadata.custom` key marking a stub; see `stubRowsKey`. */
export const CONTENT_STUB_KEY = 'contentWindowStub'

// One stub per message object, so a culled row hands assistant-ui the same
// object on every render and its (contentless) client is reused, not rebuilt.
const stubs = new WeakMap<ThreadMessageLike, ThreadMessageLike>()

function stubOf(message: ThreadMessageLike): ThreadMessageLike {
  let stub = stubs.get(message)
  if (!stub) {
    const metadata = message.metadata
    stub = {
      ...message,
      content: [],
      metadata: {
        ...metadata,
        custom: { ...metadata?.custom, [CONTENT_STUB_KEY]: true },
      },
    }
    stubs.set(message, stub)
  }
  return stub
}

/**
 * `messages` with every row that is not materialized replaced by its stub
 * (system rows excepted — see the loop).
 * Returns `messages` itself when nothing is stubbed.
 */
export function windowMessageContent(
  messages: readonly ThreadMessageLike[],
  wanted: ReadonlySet<number> | null,
): readonly ThreadMessageLike[] {
  const count = messages.length
  let out: ThreadMessageLike[] | null = null
  for (let index = 0; index < count; index++) {
    if (isRowMaterialized(index, count, wanted)) continue
    // assistant-ui rejects a system message without exactly one text part
    // (and the whole thread with it). One text part is all a system row has
    // anyway — nothing to save by stubbing it.
    if (messages[index]!.role === 'system') continue
    out ??= messages.slice()
    out[index] = stubOf(messages[index]!)
  }
  return out ?? messages
}

/**
 * The stubbed row indices among assistant-ui's own messages, as a stable
 * string (`"3,4,9"`, `""` for none) — cheap to select per store update and
 * equal across updates that don't move it.
 */
export function stubRowsKey(
  messages: readonly { readonly metadata?: { readonly custom?: unknown } }[],
): string {
  let key = ''
  for (let index = 0; index < messages.length; index++) {
    const custom = messages[index]?.metadata?.custom as
      | Record<string, unknown>
      | undefined
    if (custom?.[CONTENT_STUB_KEY] === true) key += key ? `,${index}` : `${index}`
  }
  return key
}
