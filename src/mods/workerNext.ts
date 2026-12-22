/**
 * `next` in the mod worker (F-25): what a hook calls to pass the event on, and the
 * stream a streaming hook reads from the hooks beneath it.
 */

import { selectsEvent } from './eventPattern'
import type { HookFailure, Origin, TargetTier } from './modTypes'
import type { ModInvokeMessage } from './modWire'
import { beginWait, budgetOf, endWait, type Invocation, type Pending } from './workerInvocation'
import { deepFreeze, errorMessage } from './workerPortValues'

export type WorkerNextDeps = {
  /** The loaded plugin's name, read at each use (it changes on `mod.load`). */
  readonly plugin: string
  /** The next number of the one id sequence `$` calls, script runs and `next` share. */
  nextSeq: () => number
  post: (message: Record<string, unknown>) => void
  pendingNext: Map<string, Pending & { invocation: Invocation }>
  pendingSteps: Map<
    string,
    { invocation: Invocation; resolve: (step: { done: boolean; value: unknown }) => void; reject: (error: Error) => void }
  >
}

export type WorkerNext = ReturnType<typeof createWorkerNext>

export function createWorkerNext(deps: WorkerNextDeps) {
  const { post, pendingNext, pendingSteps } = deps

  // ── `next` ──

  const makeNext = (invocation: Invocation, msg: ModInvokeMessage): unknown => {
    const call = (e: unknown, tier: TargetTier | undefined): Promise<unknown> => {
      if (e === undefined) {
        return Promise.reject(
          new Error(
            `next() was called with no argument by ${deps.plugin}'s hook on ${msg.event}`,
          ),
        )
      }
      const nextId = `n${deps.nextSeq()}`
      return new Promise<unknown>((resolve, reject) => {
        pendingNext.set(nextId, {
          invocation,
          resolve: value => {
            endWait(invocation)
            resolve(value)
          },
          reject: error => {
            endWait(invocation)
            reject(error)
          },
        })
        try {
          post({
            type: 'mod.next',
            invocationId: invocation.id,
            nextId,
            e,
            ...(tier !== undefined ? { tier } : {}),
          })
          beginWait(invocation)
        } catch (error) {
          pendingNext.delete(nextId)
          reject(
            new TypeError(`next(e): e is not plain data (${errorMessage(error)})`),
          )
        }
      })
    }
    return decorateNext(call, invocation, msg)
  }

  /** `next` with what it carries besides being called: `to`, `signal`, `is`,
   *  `event`, `origin`, `trace`, `budget`, and in a `.catch` handler `error`
   *  and `called`. The same on a plain hook's `next` and a streaming one's. */
  const decorateNext = <T>(
    call: (e: unknown, tier: TargetTier | undefined) => T,
    invocation: Invocation,
    msg: ModInvokeMessage,
  ): unknown => {
    const next = (e: unknown): T => call(e, undefined)
    Object.defineProperties(next, {
      to: { value: (e: unknown, tier: TargetTier) => call(e, tier), enumerable: true },
      signal: { value: invocation.controller.signal, enumerable: true },
      is: {
        value: (pattern: string) => selectsEvent(pattern, msg.event),
        enumerable: true,
      },
      event: { value: msg.event, enumerable: true },
      origin: { value: Object.freeze({ ...msg.origin }) as Origin, enumerable: true },
      trace: { get: () => invocation.trace, enumerable: true },
      budget: { get: () => budgetOf(invocation), enumerable: true },
      ...(msg.catch
        ? {
            error: {
              value: Object.freeze({ ...msg.catch.error }) as HookFailure,
              enumerable: true,
            },
            called: { value: msg.catch.called, enumerable: true },
          }
        : {}),
    })
    return Object.freeze(next)
  }

  /**
   * A streaming hook's `next`: each call opens a fresh lazy stream of everything
   * beneath; `.result` settles once read to the end. Leaving early closes beneath.
   */
  const makeStreamNext = (invocation: Invocation, msg: ModInvokeMessage): unknown => {
    const open = (e: unknown, tier: TargetTier | undefined): unknown => {
      let settleResult!: { resolve: (value: unknown) => void; reject: (error: unknown) => void }
      const result = new Promise<unknown>((resolve, reject) => {
        settleResult = { resolve, reject }
      })
      result.catch(() => undefined)
      /** Set: the stream could not open — its first read throws this. */
      let refused: Error | undefined
      const nextId = `n${deps.nextSeq()}`
      if (e === undefined) {
        refused = new Error(`next() was called with no argument by ${deps.plugin}'s hook on ${msg.event}`)
      } else {
        try {
          post({
            type: 'mod.next',
            invocationId: invocation.id,
            nextId,
            e,
            ...(tier !== undefined ? { tier } : {}),
          })
        } catch (error) {
          refused = new TypeError(`next(e): e is not plain data (${errorMessage(error)})`)
        }
      }
      let state: 'open' | 'done' | 'closed' = 'open'
      let reading: Promise<unknown> = Promise.resolve()
      const read = (): Promise<IteratorResult<unknown, unknown>> => {
        if (state !== 'open') return Promise.resolve({ done: true, value: undefined })
        if (refused) {
          const error = refused
          state = 'done'
          settleResult.reject(error)
          return Promise.reject(error)
        }
        return new Promise<IteratorResult<unknown, unknown>>((resolve, reject) => {
          pendingSteps.set(nextId, {
            invocation,
            resolve: step => {
              endWait(invocation)
              if (step.done) {
                state = 'done'
                settleResult.resolve(step.value)
                resolve({ done: true, value: step.value })
              } else {
                resolve({ done: false, value: deepFreeze(step.value) })
              }
            },
            reject: error => {
              endWait(invocation)
              state = 'done'
              settleResult.reject(error)
              reject(error)
            },
          })
          beginWait(invocation)
          try {
            post({ type: 'mod.streamPull', invocationId: invocation.id, nextId })
          } catch (error) {
            pendingSteps.get(nextId)?.reject(new Error(errorMessage(error)))
            pendingSteps.delete(nextId)
          }
        })
      }
      const close = (): void => {
        if (state !== 'open') return
        state = 'closed'
        settleResult.reject(new Error('the stream was closed before its end'))
        if (refused) return
        try {
          post({ type: 'mod.streamClose', invocationId: invocation.id, nextId })
        } catch {
          /* port gone */
        }
      }
      const stream = {
        next: (): Promise<IteratorResult<unknown, unknown>> => {
          // One read at a time: a second waits for the first.
          const run = reading.then(read)
          reading = run.catch(() => undefined)
          return run
        },
        return: async (value?: unknown): Promise<IteratorResult<unknown, unknown>> => {
          close()
          return { done: true, value }
        },
        throw: async (error?: unknown): Promise<IteratorResult<unknown, unknown>> => {
          close()
          throw error
        },
        [Symbol.asyncIterator]() {
          return stream
        },
        result,
      }
      return Object.freeze(stream)
    }
    return decorateNext(open, invocation, msg)
  }

  return { makeNext, makeStreamNext }
}
