/**
 * `$` calls that stream with no event of their own (F-25): `$.model.stream`
 * and `$.http.stream`. A hook hears each once, as the plain call it streams
 * (`model.complete`, `http.fetch`); where any hook would hear that event the
 * call is raised as it, and what it answers arrives as one piece. Where none
 * would, the pieces come from core as they arrive.
 */

import { toBase64 } from './modBytes'
import { checkHttpFetchInput, type ModHttpBytesResponse, type ModHttpHost, type ModHttpInit, type ModHttpResponse } from './modHttp'
import type { ModModelCompleteRequest, ModModelCompleteResult, ModModelHost } from './modModel'
import type { DispatchedStream } from './streamChain'

/** The most bytes of a response body one piece of `$.http.stream` holds. */
export const HTTP_STREAM_PIECE_BYTES = 64 * 1024

/** The stream `run` gives, with `result`: what it returned, or why it ended
 *  early ("closed before its end" when the reader left). */
export function streamWithResult(run: () => AsyncGenerator<unknown, unknown, undefined>): DispatchedStream<unknown, unknown> {
  let settle!: { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  const result = new Promise<unknown>((resolve, reject) => {
    settle = { resolve, reject }
  })
  result.catch(() => undefined)
  async function* tracked(): AsyncGenerator<unknown, unknown, undefined> {
    let ended = false
    try {
      const value = yield* run()
      ended = true
      settle.resolve(value)
      return value
    } catch (error) {
      ended = true
      settle.reject(error)
      throw error
    } finally {
      if (!ended) settle.reject(new Error('the stream was closed before its end'))
    }
  }
  return Object.assign(tracked(), { result })
}

/** How one heard stream is read: the event's arguments from `e`, and the
 *  pieces and result from what the event answered. */
export type HeardStreamShape = {
  heardAs: { noun: string; method: string }
  heardArgs(e: unknown): unknown[]
  /** `rawBody`: the bytes behind a text the event's core fetched, when that
   *  text came back unchanged. */
  fromAnswer(answer: unknown, e: unknown, rawBody?: (text: string) => Uint8Array | undefined): { pieces: unknown[]; result: unknown }
  /** Another event the call is heard as, for this `e`. */
  alsoHeardAs?(e: unknown): string | undefined
  /** The event's core fetches a body whose bytes the pieces need. */
  keepsBodies?: true
}

/** `http` with the last body its `fetch` read kept as bytes, so a heard
 *  `as: "bytes"` stream sends the bytes that came, not their text re-encoded. */
export function keepingBodies(http: ModHttpHost): { http: ModHttpHost; rawBody(text: string): Uint8Array | undefined } {
  const fetchBytes = http.fetchBytes
  if (!fetchBytes) return { http, rawBody: () => undefined }
  let kept: { text: string; body: Uint8Array } | undefined
  return {
    http: {
      fetchBytes: (input, options) => fetchBytes.call(http, input, options),
      fetch: async (input, options) => {
        const { body, ...rest } = await fetchBytes.call(http, input, options)
        const text = new TextDecoder('utf-8').decode(body)
        kept = { text, body }
        return { ...rest, text }
      },
    },
    rawBody: text => (kept !== undefined && kept.text === text ? kept.body : undefined),
  }
}

/**
 * Serve a heard stream. `viaEvent` raises the plain event; `core` streams.
 * Nothing runs before the first pull; leaving the loop aborts the signal both
 * are handed.
 */
export function serveHeardStream(params: {
  e: unknown
  shape: HeardStreamShape
  /** Asked at the first pull: whether a hook would hear the plain event. */
  hooked: () => boolean
  signal?: AbortSignal
  viaEvent: (args: unknown[], signal: AbortSignal) => Promise<unknown>
  core: (signal: AbortSignal) => AsyncIterator<unknown, unknown>
  rawBody?: (text: string) => Uint8Array | undefined
}): DispatchedStream<unknown, unknown> {
  const { e, shape } = params
  return streamWithResult(async function* () {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    if (params.signal?.aborted) controller.abort()
    else params.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      if (params.hooked()) {
        const answer = await params.viaEvent(shape.heardArgs(e), controller.signal)
        const { pieces, result } = shape.fromAnswer(answer, e, params.rawBody)
        for (const piece of pieces) yield piece
        return result
      }
      const stream = params.core(controller.signal)
      let ended = false
      try {
        for (;;) {
          const step = await stream.next()
          if (step.done === true) {
            ended = true
            return step.value
          }
          yield step.value
        }
      } finally {
        if (!ended) await Promise.resolve(stream.return?.(undefined)).catch(() => undefined)
      }
    } finally {
      params.signal?.removeEventListener('abort', onAbort)
      controller.abort()
    }
  })
}

/** `$.model.stream`'s shape: heard as `model.complete`, whose answered text
 *  is its one piece. */
export const MODEL_STREAM_SHAPE: HeardStreamShape = {
  heardAs: { noun: 'model', method: 'complete' },
  heardArgs: e => [e],
  // One that goes on from the conversation is a fork of it too.
  alsoHeardAs: e => ((e as ModModelCompleteRequest).from ? 'model.fork' : undefined),
  fromAnswer: answer => {
    const result = answer as ModModelCompleteResult
    return { pieces: result.isAnswered && result.text !== '' ? [{ text: result.text }] : [], result }
  },
}

/** `$.model.stream`'s core: the host's stream, or `complete` as one piece
 *  where the host has none. */
export async function* modelStreamCore(
  host: ModModelHost,
  request: ModModelCompleteRequest,
  signal: AbortSignal,
): AsyncGenerator<unknown, unknown, undefined> {
  if (host.stream) return yield* host.stream(request, { signal })
  const result = await host.complete(request, { signal })
  if (result.isAnswered && result.text !== '') yield { text: result.text }
  return result
}

/** `$.http.stream(url, init, { as })` as its event-less `e`. */
export type ModHttpStreamInput = { url: string; init?: ModHttpInit; as: 'text' | 'bytes' }

export function httpStreamInput(args: readonly unknown[]): ModHttpStreamInput {
  const options = args[2]
  const as = options !== null && typeof options === 'object' ? (options as { as?: unknown }).as : undefined
  if (as !== undefined && as !== 'text' && as !== 'bytes') {
    throw new TypeError('$.http.stream: options.as must be "text" or "bytes"')
  }
  const fetched = checkHttpFetchInput({ url: args[0], ...(args[1] !== undefined ? { init: args[1] } : {}) })
  return { ...fetched, as: as ?? 'text' }
}

/** `$.http.stream`'s shape: heard as `http.fetch`, whose body is its one
 *  piece; the result is the response with its text empty. */
export const HTTP_STREAM_SHAPE: HeardStreamShape = {
  heardAs: { noun: 'http', method: 'fetch' },
  heardArgs: e => {
    const { url, init } = e as ModHttpStreamInput
    return init === undefined ? [url] : [url, init]
  },
  fromAnswer: (answer, e, rawBody) => {
    const response = answer as ModHttpResponse
    const { as } = e as ModHttpStreamInput
    const bytes = (): Uint8Array => rawBody?.(response.text) ?? new TextEncoder().encode(response.text)
    const pieces = response.text === '' ? [] : [as === 'bytes' ? { base64: toBase64(bytes()) } : { text: response.text }]
    return { pieces, result: { ...response, text: '' } }
  },
  keepsBodies: true,
}

/** `$.http.stream`'s core: the body fetched under fetch's rules, in pieces of
 *  at most `HTTP_STREAM_PIECE_BYTES`, text cut on whole characters. */
export async function* httpStreamCore(
  host: ModHttpHost,
  input: ModHttpStreamInput,
  signal: AbortSignal,
): AsyncGenerator<unknown, unknown, undefined> {
  const request = { url: input.url, ...(input.init !== undefined ? { init: input.init } : {}) }
  let response: ModHttpBytesResponse
  if (host.fetchBytes) {
    response = await host.fetchBytes(request, { signal })
  } else {
    const { text, ...rest } = await host.fetch(request, { signal })
    response = { ...rest, body: new TextEncoder().encode(text) }
  }
  const { body, ...rest } = response
  const decoder = input.as === 'text' ? new TextDecoder('utf-8') : undefined
  for (let at = 0; at < body.length; at += HTTP_STREAM_PIECE_BYTES) {
    signal.throwIfAborted()
    const bytes = body.subarray(at, at + HTTP_STREAM_PIECE_BYTES)
    if (!decoder) {
      yield { base64: toBase64(bytes) }
      continue
    }
    const last = at + HTTP_STREAM_PIECE_BYTES >= body.length
    const text = decoder.decode(bytes, { stream: !last })
    if (text !== '') yield { text }
  }
  return { ...rest, text: '' }
}
