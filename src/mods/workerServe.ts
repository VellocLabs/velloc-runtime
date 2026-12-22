/**
 * `mod.serve` in the mod worker (F-25): a method of a noun this module provides,
 * run here; an `async *` one serves a stream pulled by `mod.servePull`.
 */

import type { ModServeMessage, ModServePullMessage } from './modWire'
import { isAsyncGeneratorFunction } from './workerInvocation'
import { deepFreeze, errorMessage } from './workerPortValues'

export type WorkerServeDeps = {
  /** The loaded plugin's name, read at each use (it changes on `mod.load`). */
  readonly plugin: string
  post: (message: Record<string, unknown>) => void
  provided: Map<string, Record<string, (...args: unknown[]) => unknown>>
  servedStreams: Map<
    string,
    { generator: AsyncIterator<unknown, unknown>; controller: AbortController; pulling?: string }
  >
  scriptTables: Map<string, Record<string, (...args: unknown[]) => unknown>>
  appStateTable: Record<string, (...args: unknown[]) => unknown>
}

export type WorkerServe = ReturnType<typeof createWorkerServe>

export function createWorkerServe(deps: WorkerServeDeps) {
  const { post, provided, servedStreams, scriptTables, appStateTable } = deps

  /** `mod.serve`: a method of a noun this module provides, run here. */
  const serve = async (msg: ModServeMessage): Promise<void> => {
    const fns = provided.get(msg.noun) ?? scriptTables.get(msg.noun) ?? (msg.noun === 'app' ? appStateTable : undefined)
    const fn = fns?.[msg.method]
    if (!fns || !fn) {
      post({
        type: 'mod.served',
        serveId: msg.serveId,
        ok: false,
        error: {
          name: 'NotSupportedError',
          message: fns
            ? `$.${msg.noun}.${msg.method} is not a method ${deps.plugin} provides (it provides: ${Object.keys(fns)
                .map(method => `${msg.noun}.${method}`)
                .join(', ')})`
            : `$.${msg.noun} is not a noun ${deps.plugin} provides`,
        },
      })
      return
    }
    try {
      const value = await fn(...(msg.args ?? []).map(arg => deepFreeze(arg)))
      try {
        post({ type: 'mod.served', serveId: msg.serveId, ok: true, value })
      } catch (error) {
        post({
          type: 'mod.served',
          serveId: msg.serveId,
          ok: false,
          error: { name: 'TypeError', message: `$.${msg.noun}.${msg.method}: the result is not plain data (${errorMessage(error)})` },
        })
      }
    } catch (error) {
      post({
        type: 'mod.served',
        serveId: msg.serveId,
        ok: false,
        error: { name: error instanceof Error && error.name ? error.name : 'Error', message: errorMessage(error) },
      })
    }
  }

  /**
   * `mod.servePull`: the next step of one of this module's `async *` noun
   * methods, answered as `mod.served` with `{ done, value }`. The first pull
   * opens it: a method with a second parameter that has no default is
   * handed `{ signal }`, which aborts when the stream is closed.
   */
  const serveStreamPull = async (msg: ModServePullMessage): Promise<void> => {
    const fail = (name: string, message: string): void =>
      post({ type: 'mod.served', serveId: msg.serveId, ok: false, error: { name, message } })
    let open = servedStreams.get(msg.streamId)
    if (!open) {
      if (msg.open === undefined) {
        fail('InvalidStateError', 'the stream is closed')
        return
      }
      const { noun, method, args } = msg.open
      const fn = provided.get(noun)?.[method]
      if (!fn || !isAsyncGeneratorFunction(fn)) {
        fail('NotSupportedError', `$.${noun}.${method} is not a streaming method ${deps.plugin} provides`)
        return
      }
      const controller = new AbortController()
      const e = args.length > 0 ? deepFreeze(args[0]) : {}
      try {
        const generator = (fn.length >= 2 ? fn(e, Object.freeze({ signal: controller.signal })) : fn(e)) as AsyncIterator<unknown, unknown>
        open = { generator, controller }
      } catch (error) {
        fail(error instanceof Error && error.name ? error.name : 'Error', errorMessage(error))
        return
      }
      servedStreams.set(msg.streamId, open)
    }
    const current = open
    current.pulling = msg.serveId
    try {
      const step = await current.generator.next()
      if (servedStreams.get(msg.streamId) !== current) return
      current.pulling = undefined
      if (step.done === true) servedStreams.delete(msg.streamId)
      try {
        post({ type: 'mod.served', serveId: msg.serveId, ok: true, value: { done: step.done === true, value: step.value } })
      } catch (error) {
        closeServedStream(msg.streamId)
        fail('TypeError', `what the stream gave is not plain data (${errorMessage(error)})`)
      }
    } catch (error) {
      servedStreams.delete(msg.streamId)
      current.controller.abort()
      fail(error instanceof Error && error.name ? error.name : 'Error', errorMessage(error))
    }
  }

  /** `mod.serveClose`: the reader left early, ran out of time, or the call was
   *  abandoned — the method's signal fires and its generator returns. */
  const closeServedStream = (streamId: string): void => {
    const open = servedStreams.get(streamId)
    if (!open) return
    servedStreams.delete(streamId)
    open.controller.abort()
    // A pull in flight ends with the stream rather than waiting out its bound.
    if (open.pulling !== undefined) {
      try {
        post({ type: 'mod.served', serveId: open.pulling, ok: true, value: { done: true, value: undefined } })
      } catch {
        /* port gone */
      }
    }
    void Promise.resolve()
      .then(() => open.generator.return?.(undefined))
      .catch(() => undefined)
  }

  return { serve, serveStreamPull, closeServedStream }
}
