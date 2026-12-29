/**
 * Contract: collects the pieces of a person's large request (F-47). One
 * unfinished request per person; it goes after a while without a new piece, or
 * when a piece of another request comes. A piece that is already here is taken
 * as read, so that sending goes on after a lost connection, but keeps nothing
 * alive. When there is no memory left for a piece, requests that stand still
 * give way to it, the one that has for longest first.
 *
 * Security: nothing is known of the text until it is whole; its size is
 * limited per request and for everyone, and its hash has to match.
 */
import { concatBytes, utf8 } from '../bytes'
import { requestHash } from '../delta/requestDelta'
import type { ModelShareStreamStartPiece } from '../wire'

export type PieceLimits = {
  requestBytes: number
  totalBytes: number
  idleMs: number
  /** Without a new piece for this long, a request may lose its memory to another person's. */
  stalledMs?: number
}
const STALLED_MS = 30_000

/** `missing`: earlier pieces are gone or the whole is not what was meant. `full`: no memory for it now. */
export type Collected = 'more' | 'missing' | 'too_large' | 'full' | { text: string }

export type PieceCollector = {
  collect(person: string, piece: ModelShareStreamStartPiece): Promise<Collected>
  retain(stays: (person: string) => boolean): void
  clear(): void
}

export function createPieceCollector(limits: PieceLimits): PieceCollector {
  type Unfinished = { message: string; pieces: number; parts: Uint8Array[]; bytes: number; at: number; timer?: ReturnType<typeof setTimeout> }
  const unfinished = new Map<string, Unfinished>()

  const drop = (person: string): void => {
    clearTimeout(unfinished.get(person)?.timer)
    unfinished.delete(person)
  }
  const total = (): number => Array.from(unfinished.values()).reduce((sum, { bytes }) => sum + bytes, 0)
  /** Whether there is room for `bytes` more of `person`, once those that stand still have made some. */
  const makeRoom = (person: string, bytes: number): boolean => {
    const stalled = Array.from(unfinished)
      .filter(([other, { at }]) => other !== person && Date.now() - at >= (limits.stalledMs ?? STALLED_MS))
      .sort(([, a], [, b]) => a.at - b.at)
    while (total() + bytes > limits.totalBytes) {
      const next = stalled.shift()
      if (!next) return false
      drop(next[0])
    }
    return true
  }

  return {
    async collect(person, { message, piece, pieces, text }) {
      let mine = unfinished.get(person)
      if (!mine || mine.message !== message || mine.pieces !== pieces) {
        if (piece !== 1) return 'missing'
        drop(person)
        mine = { message, pieces, parts: [], bytes: 0, at: Date.now() }
        unfinished.set(person, mine)
      }
      if (piece > mine.parts.length + 1) return 'missing'
      if (piece === mine.parts.length + 1) {
        const part = utf8(text)
        const refused = mine.bytes + part.byteLength > limits.requestBytes ? 'too_large' : makeRoom(person, part.byteLength) ? null : 'full'
        if (refused) {
          drop(person)
          return refused
        }
        mine.parts.push(part)
        mine.bytes += part.byteLength
        mine.at = Date.now()
        clearTimeout(mine.timer)
        mine.timer = setTimeout(() => drop(person), limits.idleMs)
      }
      if (mine.parts.length < pieces) return 'more'
      drop(person)
      const whole = concatBytes(...mine.parts)
      return (await requestHash(whole)) === message ? { text: new TextDecoder().decode(whole) } : 'missing'
    },
    retain(stays) {
      for (const person of Array.from(unfinished.keys())) if (!stays(person)) drop(person)
    },
    clear() {
      for (const person of Array.from(unfinished.keys())) drop(person)
    },
  }
}
