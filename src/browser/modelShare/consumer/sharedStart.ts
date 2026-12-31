/**
 * Contract: how much of a request to a shared model begins like an earlier
 * one (F-47). It is counted over what the model reads: the system text and the
 * tools, then the messages, each as the UTF-8 of its JSON. The rest of a
 * request (`row`, the output cap, the thinking tier) counts for nothing.
 *
 * - Messages count only when the system text and the tools are all the same.
 *   When only one of those two is, it counts whole and the other as far as it
 *   begins alike: some providers read the tools first, others the system text.
 *   When neither is, the one that begins alike for longer counts.
 * - An earlier request is one for the same model at the same place, which the
 *   sharer took within the last hour. The most that any of them shares counts.
 * - Something that is all the same counts to the byte, anything else in whole
 *   blocks of 256 bytes from its start.
 *
 * Of a request only a number for each block is kept. One that goes on from
 * another takes its place, so a long conversation has one entry; of others the
 * 32 latest are kept for each place. In memory only.
 */
import { utf8 } from '../bytes'

const BLOCK = 256
const KEPT_MS = 60 * 60_000
const KEPT_MAX = 32

/** `marks`: for each whole block, a number that everything up to its end gives; `all`: that of everything. */
type Text = { bytes: number; marks: Uint32Array; all: number }
type Sketch = { row: unknown; system: Text; tools: Text; messages: Text }
type Kept = Sketch & { at: number }

export type SharedStarts = {
  /** `same`: the bytes `request` begins alike with an earlier one. `taken`: the sharer took it, so that later ones are compared with it. */
  measure(place: string, request: Record<string, unknown>): { same: number; taken(): void }
}

function textOf(value: unknown): Text {
  const bytes = value === undefined ? new Uint8Array(0) : utf8(JSON.stringify(value))
  const marks = new Uint32Array(Math.floor(bytes.byteLength / BLOCK))
  let mark = 0x811c9dc5
  for (let at = 0; at < bytes.byteLength; at += 1) {
    mark = Math.imul(mark ^ bytes[at]!, 0x01000193)
    if (at % BLOCK === BLOCK - 1) marks[(at + 1) / BLOCK - 1] = mark
  }
  return { bytes: bytes.byteLength, marks, all: mark }
}

const isSame = (a: Text, b: Text): boolean => a.bytes === b.bytes && a.all === b.all

function alike(a: Text, b: Text): number {
  if (isSame(a, b)) return a.bytes
  const most = Math.min(a.marks.length, b.marks.length)
  let blocks = 0
  while (blocks < most && a.marks[blocks] === b.marks[blocks]) blocks += 1
  return blocks * BLOCK
}

function sameStart(a: Sketch, b: Sketch): number {
  const [system, tools] = [alike(a.system, b.system), alike(a.tools, b.tools)]
  const [sameSystem, sameTools] = [isSame(a.system, b.system), isSame(a.tools, b.tools)]
  if (sameSystem && sameTools) return system + tools + alike(a.messages, b.messages)
  return sameSystem || sameTools ? system + tools : Math.max(system, tools)
}

/** Whether whatever begins like `before` begins like `next` as well. */
const goesOnFrom = (before: Sketch, next: Sketch): boolean =>
  before.row === next.row && isSame(before.system, next.system) && isSame(before.tools, next.tools) &&
  alike(before.messages, next.messages) >= before.messages.marks.length * BLOCK

export function createSharedStarts(now: () => number = Date.now): SharedStarts {
  /** By place; the one taken last comes last. */
  const kept = new Map<string, Kept[]>()
  const dropOld = (): void => {
    for (const [place, all] of kept) {
      const left = all.filter(({ at }) => now() - at < KEPT_MS)
      if (left.length > 0) kept.set(place, left)
      else kept.delete(place)
    }
  }
  return {
    measure(place, { row, system, tools, messages }) {
      dropOld()
      const sketch: Sketch = { row, system: textOf(system), tools: textOf(tools), messages: textOf(messages) }
      const earlier = (kept.get(place) ?? []).filter(one => one.row === row)
      return {
        same: earlier.reduce((most, one) => Math.max(most, sameStart(one, sketch)), 0),
        taken() {
          const others = (kept.get(place) ?? []).filter(one => !goesOnFrom(one, sketch))
          kept.set(place, [...others, { ...sketch, at: now() }].slice(-KEPT_MAX))
        },
      }
    },
  }
}
