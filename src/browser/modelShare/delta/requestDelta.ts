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

/** A request in the form both sides keep: its own copy, with the hash of its JSON. */
export async function requestBase(request: Dict, encoded: Uint8Array): Promise<RequestBase> {
  return { request, hash: await requestHash(encoded), bytes: encoded.byteLength }
}

const SKETCH_END = 64
const sketches = new WeakMap<Dict, Map<string, number>>()

/** The larger parts of a request by length and both ends: enough to tell which request is closest. */
function sketchOf(request: Dict): Map<string, number> {
  const known = sketches.get(request)
  if (known) return known
  const sketch = new Map<string, number>()
  for (const parts of [request.system, request.tools, request.messages]) {
    for (const part of Array.isArray(parts) ? (parts as unknown[]) : []) {
      const text = JSON.stringify(part)
      sketch.set(`${text.length}:${text.slice(0, SKETCH_END)}${text.slice(-SKETCH_END)}`, text.length)
    }
  }
  sketches.set(request, sketch)
  return sketch
}

function closest(bases: readonly RequestBase[], request: Dict): RequestBase | null {
  const wanted = sketchOf(request)
  let best: RequestBase | null = null
  let most = 0
  for (const base of bases) {
    let shared = 0
    for (const [part, length] of sketchOf(base.request)) if (wanted.has(part)) shared += length
    // Of two alike the later one is taken.
    if (shared > 0 && shared >= most) [best, most] = [base, shared]
  }
  return best
}

/** `next` as a change of one of `bases`, or null when sending it whole is no longer. */
export function writeDelta(bases: readonly RequestBase[], next: RequestBase): ModelShareStreamStartDelta | null {
  const base = closest(bases, next.request)
  if (!base) return null
  const delta = { base: base.hash, hash: next.hash, diff: changeBetween(base.request, next.request) }
  return utf8(JSON.stringify(delta)).byteLength < next.bytes ? delta : null
}

/** The whole request, `too_large`, or null when the change does not lead to what the consumer meant. */
export async function rebuildRequest(base: RequestBase, delta: ModelShareStreamStartDelta, bytesMax: number): Promise<RequestBase | 'too_large' | null> {
  const request = applyChange(base.request, delta.diff)
  if (typeof request !== 'object' || request === null || Array.isArray(request)) return null
  const encoded = utf8(JSON.stringify(request))
  if (encoded.byteLength > bytesMax) return 'too_large'
  const rebuilt = await requestBase(request as Dict, encoded)
  return rebuilt.hash === delta.hash ? rebuilt : null
}
