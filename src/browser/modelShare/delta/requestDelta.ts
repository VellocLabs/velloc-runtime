/**
 * Contract: a model request as a change of one the sharer already has, and
 * the whole request rebuilt from it (F-47). The hash of the whole decides
 * whether the rebuilt one is right.
 *
 * Security: a rebuilt request is as untrusted as one that came whole; the
 * caller reads it in the closed format like any other.
 */
import { base64UrlEncode } from '../base64url'
import { source, utf8 } from '../bytes'
import type { ModelShareStreamStartDelta } from '../wire'
import { applyChange, changeBetween } from './jsonChange'
import type { RequestBase } from './requestBases'

type Dict = Record<string, unknown>

/** SHA-256 of the UTF-8 of a request's JSON. */
export async function requestHash(encoded: Uint8Array): Promise<string> {
  return base64UrlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', source(encoded))))
}

/** A request in the form both sides keep. */
export async function requestBase(encoded: Uint8Array): Promise<RequestBase> {
  return { hash: await requestHash(encoded), encoded }
}
const parsed = ({ encoded }: RequestBase): Dict => JSON.parse(new TextDecoder().decode(encoded)) as Dict

const SKETCH_END = 64
const sketches = new WeakMap<RequestBase, Map<number, number>>()

/** A number for a part's length and ends. A slice as the key would keep the whole text in memory. */
function markOf(text: string): number {
  let mark = text.length
  const add = (from: number, to: number): void => {
    for (let i = from; i < to; i += 1) mark = Math.imul(mark ^ text.charCodeAt(i), 0x01000193)
  }
  add(0, Math.min(SKETCH_END, text.length))
  add(Math.max(0, text.length - SKETCH_END), text.length)
  return mark
}

/** The larger parts of a request by length and both ends: enough to tell which request is closest. */
function sketchOf(base: RequestBase, request?: Dict): Map<number, number> {
  const known = sketches.get(base)
  if (known) return known
  const { system, tools, messages } = request ?? parsed(base)
  const sketch = new Map<number, number>()
  for (const parts of [system, tools, messages]) {
    for (const part of Array.isArray(parts) ? (parts as unknown[]) : []) {
      const text = JSON.stringify(part)
      sketch.set(markOf(text), text.length)
    }
  }
  sketches.set(base, sketch)
  return sketch
}

function closest(bases: readonly RequestBase[], next: RequestBase, request: Dict): RequestBase | null {
  const wanted = sketchOf(next, request)
  let best: RequestBase | null = null
  let most = 0
  for (const base of bases) {
    let shared = 0
    for (const [part, length] of sketchOf(base)) if (wanted.has(part)) shared += length
    // Of two alike the later one is taken.
    if (shared > 0 && shared >= most) [best, most] = [base, shared]
  }
  return best
}

/** `next`, which is `request`, as a change of one of `bases`, or null when sending it whole is no longer. */
export function writeDelta(bases: readonly RequestBase[], next: RequestBase, request: Dict): ModelShareStreamStartDelta | null {
  const base = closest(bases, next, request)
  if (!base) return null
  const delta = { base: base.hash, hash: next.hash, diff: changeBetween(parsed(base), request) }
  return utf8(JSON.stringify(delta)).byteLength < next.encoded.byteLength ? delta : null
}

export type RebuiltRequest = { request: Dict; whole: RequestBase }

/** The whole request, `too_large`, or null when the change does not lead to what the consumer meant. */
export async function rebuildRequest(base: RequestBase, delta: ModelShareStreamStartDelta, bytesMax: number): Promise<RebuiltRequest | 'too_large' | null> {
  const request = applyChange(parsed(base), delta.diff)
  if (typeof request !== 'object' || request === null || Array.isArray(request)) return null
  const encoded = utf8(JSON.stringify(request))
  if (encoded.byteLength > bytesMax) return 'too_large'
  const whole = await requestBase(encoded)
  return whole.hash === delta.hash ? { request: request as Dict, whole } : null
}
