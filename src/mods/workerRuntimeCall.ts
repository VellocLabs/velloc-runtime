/**
 * `$` calls from the mod worker to the runtime (F-25): each is a `mod.call` on the
 * port, settled by `mod.callResult`; a streaming one is read by `mod.callStep`.
 */

import { beginWait, endWait, type Invocation, type Pending } from './workerInvocation'
import { deepFreeze, errorMessage } from './workerPortValues'

export type WorkerRuntimeCallDeps = {
  /** The loaded plugin's name, read at each use (it changes on `mod.load`). */
  readonly plugin: string
  /** The next number of the one id sequence `$` calls, script runs and `next` share. */
  nextSeq: () => number
  post: (message: Record<string, unknown>) => void
  pendingCalls: Map<string, Pending>
  pendingCallSteps: Map<
    string,
    { resolve: (step: { done: boolean; value: unknown }) => void; reject: (error: Error) => void }
  >
}

export type WorkerRuntimeCall = ReturnType<typeof createWorkerRuntimeCall>

export function createWorkerRuntimeCall(deps: WorkerRuntimeCallDeps) {
  const { post, pendingCalls, pendingCallSteps } = deps

  const abortError = (message: string): Error => {
    const error = new Error(message)
    error.name = 'AbortError'
    return error
  }

  /** A `$` call that failed, logged to this worker's console under the plugin's
   *  name whether or not the module catches it; an abandoned wait is not a failure (F-25). */
  const logCallFailure = (noun: string, method: string, error: Error): void => {
    if (error.name === 'AbortError') return
    console.warn(`[mod ${deps.plugin || '?'}] $.${noun}.${method} failed: ${error.name}: ${error.message}`, error)
  }

  const callRuntime = (
    invocation: Invocation | undefined,
    noun: string,
    method: string,
    args: unknown[],
    /** Stops waiting: the runtime is told (`mod.cancelCall`) and the call
     *  rejects here at once with an AbortError. */
    cancel?: AbortSignal,
  ): Promise<unknown> => {
    const callId = `c${deps.nextSeq()}`
    // A `$.clock` wait is the one `$` call that counts against the budget.
    const pauses = invocation !== undefined && noun !== 'clock'
    return new Promise<unknown>((resolve, reject) => {
      const onCancel = (): void => {
        if (!pendingCalls.has(callId)) return
        pendingCalls.delete(callId)
        if (pauses) endWait(invocation)
        try {
          post({ type: 'mod.cancelCall', callId })
        } catch {
          /* port gone */
        }
        reject(abortError(`$.${noun}.${method}: the wait was abandoned`))
      }
      pendingCalls.set(callId, {
        resolve: value => {
          cancel?.removeEventListener('abort', onCancel)
          if (pauses) endWait(invocation)
          resolve(value)
        },
        reject: error => {
          cancel?.removeEventListener('abort', onCancel)
          if (pauses) endWait(invocation)
          logCallFailure(noun, method, error)
          reject(error)
        },
      })
      if (cancel?.aborted) {
        onCancel()
        return
      }
      cancel?.addEventListener('abort', onCancel, { once: true })
      try {
        post({
          type: 'mod.call',
          callId,
          ...(invocation ? { invocationId: invocation.id } : {}),
          noun,
          method,
          args,
        })
        if (pauses) beginWait(invocation)
      } catch (error) {
        // An argument that cannot cross the port (a function, say).
        pendingCalls.delete(callId)
        const refused = new TypeError(`$.${noun}.${method}: an argument is not plain data (${errorMessage(error)})`)
        logCallFailure(noun, method, refused)
        reject(refused)
      }
    })
  }

  /**
   * A streaming `$` call (`$.process.spawn`): lazy until the first read; closed only by
   * leaving it, the calling hook's `next.signal` aborting, or `own.signal` (the
   * plugin's own) aborting — then a read in flight ends the loop (`end`) or
   * rejects with an AbortError (`throw`). A read waits outside the hook's clock.
   */
  const callRuntimeStream = (
    invocation: Invocation | undefined,
    noun: string,
    method: string,
    args: unknown[],
    own?: { signal: AbortSignal; onAbort: 'end' | 'throw' },
  ): unknown => {
    let settleResult!: { resolve: (value: unknown) => void; reject: (error: unknown) => void }
    const result = new Promise<unknown>((resolve, reject) => {
      settleResult = { resolve, reject }
    })
    result.catch(() => undefined)
    const callId = `c${deps.nextSeq()}`
    let state: 'idle' | 'open' | 'done' | 'closed' = 'idle'
    let reading: Promise<unknown> = Promise.resolve()
    const signal = invocation?.controller.signal
    const onAbort = (): void => close(abortError(`$.${noun}.${method}: the hook's dispatch was abandoned`))
    const onOwnAbort = (): void =>
      close(own?.onAbort === 'throw' ? abortError(`$.${noun}.${method}: aborted`) : undefined)
    own?.signal.addEventListener('abort', onOwnAbort, { once: true })
    const finish = (): void => {
      own?.signal.removeEventListener('abort', onOwnAbort)
      signal?.removeEventListener('abort', onAbort)
    }
    /** Settles the read in flight without a step from the runtime. */
    let endRead: ((error?: Error) => void) | undefined
    const read = (): Promise<IteratorResult<unknown, unknown>> => {
      if (state === 'done' || state === 'closed') return Promise.resolve({ done: true, value: undefined })
      if (state === 'idle') {
        if (own?.signal.aborted) {
          onOwnAbort()
          return own.onAbort === 'throw' ? Promise.reject(abortError(`$.${noun}.${method}: aborted`)) : Promise.resolve({ done: true, value: undefined })
        }
        if (signal?.aborted) {
          state = 'closed'
          const error = abortError(`$.${noun}.${method}: the hook's dispatch was abandoned`)
          settleResult.reject(error)
          return Promise.reject(error)
        }
        try {
          post({
            type: 'mod.callStream',
            callId,
            ...(invocation ? { invocationId: invocation.id } : {}),
            noun,
            method,
            args,
          })
        } catch (error) {
          state = 'done'
          const refused = new TypeError(`$.${noun}.${method}: an argument is not plain data (${errorMessage(error)})`)
          logCallFailure(noun, method, refused)
          settleResult.reject(refused)
          return Promise.reject(refused)
        }
        state = 'open'
        signal?.addEventListener('abort', onAbort, { once: true })
      }
      return new Promise<IteratorResult<unknown, unknown>>((resolve, reject) => {
        endRead = error => (error ? reject(error) : resolve({ done: true, value: undefined }))
        pendingCallSteps.set(callId, {
          resolve: step => {
            if (invocation) endWait(invocation)
            if (step.done) {
              state = 'done'
              finish()
              settleResult.resolve(step.value)
              resolve({ done: true, value: step.value })
            } else {
              resolve({ done: false, value: deepFreeze(step.value) })
            }
          },
          reject: error => {
            if (invocation) endWait(invocation)
            state = 'done'
            finish()
            logCallFailure(noun, method, error)
            settleResult.reject(error)
            reject(error)
          },
        })
        if (invocation) beginWait(invocation)
        try {
          post({ type: 'mod.callPull', callId })
        } catch (error) {
          pendingCallSteps.get(callId)?.reject(new Error(errorMessage(error)))
          pendingCallSteps.delete(callId)
        }
      })
    }
    const close = (error?: Error): void => {
      if (state === 'done' || state === 'closed') return
      const opened = state === 'open'
      state = 'closed'
      finish()
      settleResult.reject(error ?? new Error('the stream was closed before its end'))
      // A read in flight ends with the stream: done when the hook closed it,
      // rejected when its dispatch was abandoned.
      const pending = pendingCallSteps.get(callId)
      if (pending) {
        pendingCallSteps.delete(callId)
        if (invocation) endWait(invocation)
        endRead?.(error)
      }
      if (!opened) return
      try {
        post({ type: 'mod.cancelCall', callId })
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

  return { abortError, callRuntime, callRuntimeStream }
}
