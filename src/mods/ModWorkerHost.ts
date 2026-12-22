/**
 * Security: the worker side of one hooks module. `$` is a proxy whose every call is a
 * `mod.call` to the runtime; the module has no other way out. `e` is a FROZEN copy
 * (a rewrite is a copy passed to `next`). Each invocation gets its own `$` so calls
 * are attributed to their hook frame.
 */

import { isValidPattern, selectsEvent } from './eventPattern'
import { AGENT_CALL_CUT } from './modAgents'
import type {
  HookFailure,
  HookRegistration,
  NextBudget,
  Origin,
  TargetTier,
  TraceEntry,
} from './modTypes'
import type {
  ModInvokeMessage,
  ModLoadMessage,
  ModPeer,
  ModRunHandleMessage,
  ModServeMessage,
  ModServePullMessage,
  ModToWorker,
  WireError,
} from './modWire'
import { MAX_HANDED_DEPTH, nestsDeeperThan, scriptNounKey } from './modWire'
import { isEngineTable, type EngineTable } from './modEngineTable'
import { MOD_DEFAULT_LOCALE, normalizeModLocale } from './modLocale'
import { REGISTRATION_DISPOSE_METHOD } from './modRegistrations'
import { createWorkerUiNoun } from './workerUiNoun'
import { makeInteractHandle, makeProviderNoun } from './provider/nouns/workerProviderNoun'
import { APP_STATE_TEXT_METHOD, makeWorkerAppState } from './app/workerAppNoun'
import { MOD_MODULE_SOURCE_URL, moduleFramesOf, type ModFrame } from './modLineMap'
import { createWorkerWasm, type WorkerWasm } from './workerWasm'

/** What a hooks module exports — `register`, and nothing the loader reads
 *  besides. Its return is dropped, a promise awaited. */
export type HooksModule = {
  register: (on: (...args: unknown[]) => unknown, options: unknown) => unknown
}

export type ModWorkerHostOptions = {
  /** Turn the module's text into the module. Defaults to importing it as a
   *  `data:` module — the only kind of import the worker's CSP allows. */
  loadModule?: (source: string) => Promise<HooksModule>
  /** The worker's WebAssembly (`workerWasm.ts`): the worker entry passes the
   *  API it took off the global. Absent: no module can be given WebAssembly
   *  (a load that asks for it fails), and the global is not touched. */
  wasm?: WorkerWasm
}

type HookFunction = (dollar: unknown, e: unknown, next: unknown) => unknown

type Registered = {
  hookId: string
  pattern: string
  matcher?: unknown
  hook: HookFunction
  catchHandler?: HookFunction
  /** The hook is an `async function*` — the form a streaming event takes. */
  streams: boolean
}

/** Whether `fn` is an `async function*`: the one form that loads on a
 *  streaming event. Read off the function itself — a generator's call does
 *  not run its body, so nothing else tells before it is pulled. */
export function isAsyncGeneratorFunction(fn: unknown): boolean {
  return typeof fn === 'function' && Object.prototype.toString.call(fn) === '[object AsyncGeneratorFunction]'
}

function isAsyncIterator(value: unknown): value is AsyncGenerator<unknown, unknown, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { next?: unknown }).next === 'function' &&
    typeof (value as { return?: unknown }).return === 'function'
  )
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

/** `stream` read as it is, its `result` replaced. */
function withResult(
  stream: AsyncIterator<unknown, unknown>,
  result: Promise<unknown>,
): AsyncIterableIterator<unknown> & { result: Promise<unknown> } {
  const wrapped = {
    next: () => stream.next(),
    return: (value?: unknown) => stream.return!(value),
    throw: (error?: unknown) => stream.throw!(error),
    result,
    [Symbol.asyncIterator]: () => wrapped,
  }
  return Object.freeze(wrapped) as AsyncIterableIterator<unknown> & { result: Promise<unknown> }
}

type Invocation = {
  id: string
  controller: AbortController
  /** The error object the latest rejected `next` threw into the hook. */
  lastRejection?: Error
  trace: readonly TraceEntry[]
  /** Mirror of the runtime's own-time clock, for `next.budget`. */
  budgetMs: number
  started: number
  waited: number
  waitDepth: number
  waitBegan: number
  /** A streaming hook's generator, once created; and how its budget is
   *  counted (`pull`: anew at each pull). */
  gen?: AsyncGenerator<unknown, unknown, unknown>
  budgetPer?: 'stream' | 'pull'
}

function moduleDataUrl(source: string): string {
  const bytes = new TextEncoder().encode(`${source}\n//# sourceURL=${MOD_MODULE_SOURCE_URL}`)
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return `data:text/javascript;base64,${btoa(binary)}`
}

/** The error's positions in the module, for the wire; nothing when none. */
function framesField(error: unknown): { frames?: ModFrame[] } {
  const frames = moduleFramesOf(error instanceof Error ? error.stack : undefined)
  return frames.length > 0 ? { frames } : {}
}

const importDataModule = (source: string): Promise<HooksModule> =>
  import(/* @vite-ignore */ moduleDataUrl(source)) as Promise<HooksModule>

/** Freeze plain data to every depth, in place. The value is this worker's own
 *  copy (it came through the port), so freezing it shares nothing. */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null && !Array.isArray(value)) return value
  for (const key of Object.keys(value as object)) {
    deepFreeze((value as Record<string, unknown>)[key])
  }
  return Object.freeze(value)
}

function toError(wire: WireError | undefined, fallback: string): Error {
  const error = new Error(wire?.message ?? fallback)
  error.name = wire?.name ?? 'Error'
  return error
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The JSX globals `h` and `Fragment`, defined before any module loads; they build
 * plain `{ type, props, children }` data. A string tag is refused by the surface.
 */
export function installJsxGlobals(scope: object = globalThis): void {
  const target = scope as Record<string, unknown>
  if (typeof target.h !== 'function') {
    target.h = (tag: unknown, props: unknown, ...children: unknown[]) => {
      const kids = children
        .flat(Infinity)
        .filter(child => child !== null && child !== undefined && child !== false)
      // A component: called with its props and children, as JSX's classic
      // runtime does; a string tag: the element as data.
      if (typeof tag === 'function') {
        return (tag as (props: Record<string, unknown>) => unknown)({
          ...((props as Record<string, unknown> | null | undefined) ?? {}),
          children: kids,
        })
      }
      return { type: tag, props: props ?? null, children: kids }
    }
  }
  if (typeof target.Fragment !== 'function') {
    // "`<>...</>`: a column Box around the children."
    target.Fragment = (props: { children?: unknown[] } | null | undefined) => ({
      type: 'Box',
      props: { flexDirection: 'column' },
      children: props?.children ?? [],
    })
  }
}

export function installModWorkerHost(
  peer: ModPeer,
  options: ModWorkerHostOptions = {},
): void {
  installJsxGlobals()
  const loadModule = options.loadModule ?? importDataModule
  const wasm = options.wasm ?? createWorkerWasm(undefined, globalThis)
  let generation = -1
  let plugin = ''
  /** `$.plugin`: `{ name, root, locale }`, frozen, from `mod.load`. */
  let pluginValues: Readonly<{ name: string; root: string; locale: string }> = Object.freeze({
    name: '',
    root: '',
    locale: MOD_DEFAULT_LOCALE,
  })
  const hooks = new Map<string, Registered>()
  /** The module's `session.start` hooks running now: while one runs, `on`
   *  takes more hooks. */
  let startsRunning = 0
  /** The nouns this module's `engine.create` step added to `$`: each
   *  method a function of the plugin's own, run here on `mod.serve`. */
  const provided = new Map<string, Record<string, (...args: unknown[]) => unknown>>()
  /** The plugin nouns' streaming methods, by noun, as the runtime last told
   *  (`mod.nounStreams`): a call of one is read as a stream. */
  let nounStreams = new Map<string, ReadonlySet<string>>()
  /** The streams this module's own `async *` noun methods serve, by the id
   *  the runtime opened each under. */
  const servedStreams = new Map<
    string,
    { generator: AsyncIterator<unknown, unknown>; controller: AbortController; pulling?: string }
  >()
  /** The noun tables of the `$.script.run` calls in flight, by the run-scoped
   *  noun each is served under (`scriptNounKey`); dropped when the call settles. */
  const scriptTables = new Map<string, Record<string, (...args: unknown[]) => unknown>>()
  /** The state an app's script holds (F-40), shared by every hook's `$.app`; the runtime asks for its text. */
  const appState = makeWorkerAppState()
  const appStateTable: Record<string, (...args: unknown[]) => unknown> = { [APP_STATE_TEXT_METHOD]: () => appState.text() }
  const invocations = new Map<string, Invocation>()
  const pendingNext = new Map<string, Pending & { invocation: Invocation }>()
  /** A streaming hook's read of a stream beneath, waiting for its
   *  `mod.streamStep`, by the `nextId` that opened the stream. */
  const pendingSteps = new Map<
    string,
    { invocation: Invocation; resolve: (step: { done: boolean; value: unknown }) => void; reject: (error: Error) => void }
  >()
  const pendingCalls = new Map<string, Pending>()
  /** A read of a `$` call that streams (`$.process.spawn`), waiting for its
   *  `mod.callStep`, by the call's id. */
  const pendingCallSteps = new Map<
    string,
    { resolve: (step: { done: boolean; value: unknown }) => void; reject: (error: Error) => void }
  >()
  let seq = 0

  /** Throws what a failed clone throws, so each sender reports it the same
   *  way; when a value the frame hands over nests past `MAX_HANDED_DEPTH`, the
   *  error names that limit. Measured only once the clone has failed. */
  const post = (message: Record<string, unknown>): void => {
    try {
      peer.postMessage({ ...message, generation })
    } catch (error) {
      for (const [key, value] of Object.entries(message)) {
        const values = key === 'args' && Array.isArray(value) ? value : [value]
        if (values.some(item => nestsDeeperThan(item, MAX_HANDED_DEPTH))) {
          throw new RangeError(`it nests deeper than ${MAX_HANDED_DEPTH.toLocaleString('en-US')} levels`)
        }
      }
      throw error
    }
  }

  // ── the own-time mirror behind `next.budget` ──

  const beginWait = (invocation: Invocation): void => {
    if (invocation.waitDepth === 0) invocation.waitBegan = performance.now()
    invocation.waitDepth += 1
  }
  const endWait = (invocation: Invocation): void => {
    if (invocation.waitDepth === 0) return
    invocation.waitDepth -= 1
    if (invocation.waitDepth === 0) {
      invocation.waited += performance.now() - invocation.waitBegan
    }
  }
  const budgetOf = (invocation: Invocation): NextBudget => {
    const now = performance.now()
    const waiting = invocation.waitDepth > 0 ? now - invocation.waitBegan : 0
    const own = now - invocation.started - invocation.waited - waiting
    return Object.freeze({
      ms: invocation.budgetMs,
      remainingMs: Math.max(0, invocation.budgetMs - own),
    })
  }

  // ── `$` ──

  const abortError = (message: string): Error => {
    const error = new Error(message)
    error.name = 'AbortError'
    return error
  }

  /** A `$` call that failed, logged to this worker's console under the plugin's
   *  name whether or not the module catches it; an abandoned wait is not a failure (F-25). */
  const logCallFailure = (noun: string, method: string, error: Error): void => {
    if (error.name === 'AbortError') return
    console.warn(`[mod ${plugin || '?'}] $.${noun}.${method} failed: ${error.name}: ${error.message}`, error)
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
    const callId = `c${++seq}`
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

  // `$.clock` timers: the callback stays in this worker; a hook above may refuse the
  // dispatch, and a restarted worker takes every timer with it.

  const reportOutsideHook = (line: string): void => {
    try {
      post({ type: 'mod.report', message: line })
    } catch {
      /* port gone */
    }
  }

  const runTimerCallback = (which: 'after' | 'every', fn: () => void): void => {
    try {
      const result = fn() as unknown
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        void (result as Promise<unknown>).then(undefined, error => {
          reportOutsideHook(`a $.clock.${which} callback failed: ${errorMessage(error)}`)
        })
      }
    } catch (error) {
      reportOutsideHook(`a $.clock.${which} callback failed: ${errorMessage(error)}`)
    }
  }

  const timerCall =
    (which: 'after' | 'every') =>
    (ms: unknown, fn: unknown): { cancel: () => void } => {
      if (typeof fn !== 'function') {
        throw new TypeError(`$.clock.${which}(ms, fn): fn is not a function`)
      }
      const least = which === 'every' ? 1 : 0
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < least) {
        throw new TypeError(
          `$.clock.${which}(ms, fn): ms must be a number of at least ${least}`,
        )
      }
      const controller = new AbortController()
      const once = (): Promise<void> =>
        callRuntime(undefined, 'clock', which, [{ ms }], controller.signal).then(
          () => undefined,
        )
      const run = async (): Promise<void> => {
        for (;;) {
          try {
            await once()
          } catch {
            // Cancelled, refused by a hook above, or the runtime went away:
            // the timer is over, and so is the interval.
            return
          }
          if (controller.signal.aborted) return
          runTimerCallback(which, fn as () => void)
          if (which === 'after') return
        }
      }
      void run()
      return Object.freeze({ cancel: () => controller.abort() })
    }

  /** `$.clock`: `now` and `sleep` cross as calls; `sleep`'s `signal` (which
   *  cannot cross) is honoured here; `after` / `every` keep their callback. */
  const makeClock = (invocation: Invocation | undefined): unknown => {
    const clock = {
      now: () => callRuntime(invocation, 'clock', 'now', []),
      sleep: (ms: unknown, options?: unknown): Promise<unknown> => {
        const signal =
          options && typeof options === 'object'
            ? (options as { signal?: unknown }).signal
            : undefined
        const cancel =
          signal instanceof AbortSignal
            ? signal
            : undefined
        return callRuntime(invocation, 'clock', 'sleep', [{ ms }], cancel)
      },
      after: timerCall('after'),
      every: timerCall('every'),
    }
    return new Proxy(Object.freeze(clock), {
      get: (target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined
        if (Object.prototype.hasOwnProperty.call(target, method)) {
          return target[method as keyof typeof target]
        }
        return (...args: unknown[]) => callRuntime(invocation, 'clock', method, args)
      },
    })
  }

  /** `$.model`: the `options.signal` of `complete`, `stream` and `fork` "does
   *  not cross, it aborts the call" — honoured here as `sleep`'s is;
   *  `classify` crosses as a call, cut by the dispatch alone. */
  const makeModel = (invocation: Invocation | undefined): unknown => {
    // "If `options.signal` aborts, the call resolves `aborted`": the wait
    // abandoned by the plugin's own signal — or a signal already aborted,
    // which sends no request — is that answer, not a throw.
    const abortable = (method: 'complete' | 'fork', request: unknown, options: unknown): Promise<unknown> => {
      const signal =
        options && typeof options === 'object' ? (options as { signal?: unknown }).signal : undefined
      const own = signal instanceof AbortSignal ? signal : undefined
      const aborted = { isAnswered: false, reason: 'aborted', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
      if (own?.aborted) return Promise.resolve(aborted)
      return callRuntime(invocation, 'model', method, [request], own).catch(error => {
        if (own?.aborted) return aborted
        throw error
      })
    }
    const model = {
      complete: (request: unknown, options?: unknown): Promise<unknown> => abortable('complete', request, options),
      fork: (request: unknown, options?: unknown): Promise<unknown> => abortable('fork', request, options),
      // The plugin's own signal ends the loop, and `result` then answers
      // `aborted` as `complete` does.
      stream: (request: unknown, options?: unknown): unknown => {
        const signal =
          options && typeof options === 'object' ? (options as { signal?: unknown }).signal : undefined
        const own = signal instanceof AbortSignal ? signal : undefined
        const inner = callRuntimeStream(
          invocation,
          'model',
          'stream',
          [request],
          own ? { signal: own, onAbort: 'end' } : undefined,
        ) as AsyncIterator<unknown, unknown> & { result: Promise<unknown> }
        const aborted = { isAnswered: false, reason: 'aborted', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
        const result = inner.result.catch(error => {
          if (own?.aborted) return aborted
          throw error
        })
        result.catch(() => undefined)
        return withResult(inner, result)
      },
    }
    return new Proxy(Object.freeze(model), {
      get: (target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined
        if (Object.prototype.hasOwnProperty.call(target, method)) {
          return target[method as keyof typeof target]
        }
        return (...args: unknown[]) => callRuntime(invocation, 'model', method, args)
      },
    })
  }

  /** `$.audio`: `play`'s `options.signal` does not cross — it stops the
   *  clip, and the call then resolves; a loop needs one to end it. */
  const makeAudio = (invocation: Invocation | undefined): unknown => {
    const audio = {
      play: (clip: unknown, options?: unknown): Promise<unknown> => {
        const given = options && typeof options === 'object' ? (options as Record<string, unknown>) : undefined
        const own = given?.signal instanceof AbortSignal ? given.signal : undefined
        if (given?.shouldLoop === true && !own) {
          return Promise.reject(new TypeError('$.audio.play: a looped clip needs the signal that ends it'))
        }
        if (own?.aborted) return Promise.resolve(undefined)
        const crossing = given ? { shouldLoop: given.shouldLoop, gain: given.gain } : undefined
        return callRuntime(invocation, 'audio', 'play', crossing ? [clip, crossing] : [clip], own).then(
          () => undefined,
          error => {
            if (own?.aborted) return undefined
            throw error
          },
        )
      },
      speak: (text: unknown, options?: unknown): Promise<unknown> =>
        callRuntime(invocation, 'audio', 'speak', options === undefined ? [text] : [text, options]),
    }
    return new Proxy(Object.freeze(audio), {
      get: (target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined
        if (Object.prototype.hasOwnProperty.call(target, method)) {
          return target[method as keyof typeof target]
        }
        return (...args: unknown[]) => callRuntime(invocation, 'audio', method, args)
      },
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
    const callId = `c${++seq}`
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

  /** `$.http`: `stream(url, init, { as, signal })` is a stream; the signal
   *  does not cross — it closes the stream here. The rest are calls. */
  const makeHttp = (invocation: Invocation | undefined): unknown =>
    new Proxy(Object.freeze({}), {
      get: (_target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined
        if (method === 'stream') {
          return (url: unknown, init?: unknown, options?: unknown): unknown => {
            const given = options && typeof options === 'object' ? (options as Record<string, unknown>) : undefined
            const own = given?.signal instanceof AbortSignal ? given.signal : undefined
            const args = [url, init, ...(given?.as !== undefined ? [{ as: given.as }] : [])]
            return callRuntimeStream(invocation, 'http', 'stream', args, own ? { signal: own, onAbort: 'throw' } : undefined)
          }
        }
        return (...args: unknown[]) => callRuntime(invocation, 'http', method, args)
      },
    })

  /** `$.process`: `spawn` is a stream (`callRuntimeStream`); the rest are
   *  calls. */
  const makeProcess = (invocation: Invocation | undefined): unknown =>
    new Proxy(Object.freeze({}), {
      get: (_target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined
        if (method === 'spawn') {
          return (...args: unknown[]) => callRuntimeStream(invocation, 'process', 'spawn', args)
        }
        return (...args: unknown[]) => callRuntime(invocation, 'process', method, args)
      },
    })

  /**
   * `register` of `$.command`, `$.tool` and `$.agent`: the runtime's answer
   * with `dispose()` beside the name. `dispose` is not enumerable, so a spread
   * of the answer does not copy it. Its wait stops the clock of the hook that
   * registered, while that hook still runs.
   */
  const registering =
    (invocation: Invocation | undefined, noun: 'command' | 'tool' | 'agent') =>
    (...args: unknown[]): Promise<unknown> =>
      callRuntime(invocation, noun, 'register', args).then(answer => {
        const { registration, ...named } = (answer && typeof answer === 'object' ? answer : {}) as Record<string, unknown>
        const dispose = (): Promise<void> =>
          callRuntime(invocation, noun, REGISTRATION_DISPOSE_METHOD, [registration]).then(() => undefined)
        return Object.freeze(Object.defineProperty(named, 'dispose', { value: dispose }))
      })

  /** `$.command` and `$.tool`: `register` answers with `dispose`; the rest are plain calls. */
  const makeRegistrar = (invocation: Invocation | undefined, noun: 'command' | 'tool'): unknown => {
    const register = registering(invocation, noun)
    return new Proxy(Object.freeze({}), {
      get: (_target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined
        if (method === 'register') return register
        return (...args: unknown[]) => callRuntime(invocation, noun, method, args)
      },
    })
  }
  /** `$.session`: `waitUntil(work, options)` keeps `work` here (a promise
   *  cannot cross) and answers nothing; a refusal is reported, never thrown
   *  (a non-promise `work` throws a TypeError here). Every other method is a
   *  plain call. */
  const makeSession = (invocation: Invocation | undefined): unknown =>
    new Proxy(Object.freeze({}), {
      get: (_target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined
        if (method === 'waitUntil') {
          return (work: unknown, options?: unknown): void => {
            if (work === null || typeof (work as { then?: unknown } | undefined)?.then !== 'function') {
              throw new TypeError('$.session.waitUntil(work, options): work must be a promise')
            }
            void Promise.resolve(work).catch(() => undefined)
            void callRuntime(invocation, 'session', 'waitUntil', options === undefined ? [] : [options]).catch(() => undefined)
          }
        }
        return (...args: unknown[]) => callRuntime(invocation, 'session', method, args)
      },
    })

  /** `$.agent`: `wait(agentId, { signal })` keeps `signal` here: it
   *  abandons the wait, never the subagent; `call(args, { signal })` cuts
   *  the call; `register` answers with `dispose`. Every other method is a
   *  plain call. */
  const makeAgent = (invocation: Invocation | undefined): unknown => {
    const agent = {
      register: registering(invocation, 'agent'),
      wait: (agentId: unknown, options?: unknown): Promise<unknown> => {
        const signal = options && typeof options === 'object' ? (options as { signal?: unknown }).signal : undefined
        const own = signal instanceof AbortSignal ? signal : undefined
        return callRuntime(invocation, 'agent', 'wait', [agentId], own)
      },
      // `call(args, { signal })`: the signal cuts the call, which then
      // resolves `{ deny }` as a refusal does.
      call: (args: unknown, options?: unknown): Promise<unknown> => {
        const signal = options && typeof options === 'object' ? (options as { signal?: unknown }).signal : undefined
        const own = signal instanceof AbortSignal ? signal : undefined
        if (own?.aborted) return Promise.resolve({ deny: AGENT_CALL_CUT })
        return callRuntime(invocation, 'agent', 'call', [args], own).catch(error => {
          if (own?.aborted) return { deny: AGENT_CALL_CUT }
          throw error
        })
      },
    }
    return new Proxy(Object.freeze(agent), {
      get: (target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined
        if (Object.prototype.hasOwnProperty.call(target, method)) {
          return target[method as keyof typeof target]
        }
        return (...args: unknown[]) => callRuntime(invocation, 'agent', method, args)
      },
    })
  }

  /** `$.script.run`: the noun tables' functions stay here, under a run-scoped
   *  noun; the call carries their names and the run's token. `signal` does not
   *  cross — it abandons the call, which stops the script. */
  const makeScript = (invocation: Invocation | undefined): unknown => {
    const script = {
      run: (options: unknown): Promise<unknown> => {
        if (!options || typeof options !== 'object') {
          return Promise.reject(new TypeError('$.script.run takes { code, nouns, inputs?, prelude?, deterministic?, timeoutMs?, signal? }'))
        }
        const { nouns, signal, ...rest } = options as Record<string, unknown>
        if (!nouns || typeof nouns !== 'object') {
          return Promise.reject(new TypeError('$.script.run: nouns must be an object of noun tables'))
        }
        const token = `r${++seq}`
        const keys: string[] = []
        const names: Record<string, string[]> = {}
        for (const [noun, table] of Object.entries(nouns as Record<string, unknown>)) {
          const fns: Record<string, (...args: unknown[]) => unknown> = {}
          if (table && typeof table === 'object') {
            for (const [method, fn] of Object.entries(table)) {
              if (typeof fn === 'function') fns[method] = fn as (...args: unknown[]) => unknown
            }
          }
          if (Object.keys(fns).length === 0) {
            for (const key of keys) scriptTables.delete(key)
            return Promise.reject(new TypeError(`$.script.run: nouns.${noun} holds no method`))
          }
          const key = scriptNounKey(token, noun)
          scriptTables.set(key, fns)
          keys.push(key)
          names[noun] = Object.keys(fns)
        }
        const own = signal instanceof AbortSignal ? signal : undefined
        return callRuntime(invocation, 'script', 'run', [{ ...rest, nouns: names, token }], own).finally(() => {
          for (const key of keys) scriptTables.delete(key)
        })
      },
    }
    return new Proxy(Object.freeze(script), {
      get: (target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined
        if (Object.prototype.hasOwnProperty.call(target, method)) {
          return target[method as keyof typeof target]
        }
        return (...args: unknown[]) => callRuntime(invocation, 'script', method, args)
      },
    })
  }

  /** The tables behind `$`, one per noun, made once per `$`. */
  const makeNounTables = (invocation: Invocation | undefined): ((noun: string) => unknown) => {
    const nouns = new Map<string, unknown>()
    const nounOf = (noun: string): unknown => {
      let table = nouns.get(noun)
      // `$.provider` (a provider module's): objects with functions are
      // assembled here from flat calls — see `workerProviderNoun`.
      if (!table && noun === 'provider') {
        table = makeProviderNoun((method, args) => callRuntime(invocation, 'provider', method, args))
        nouns.set(noun, table)
      }
      if (!table) {
        table =
          // `$.plugin.name` / `$.plugin.root` are VALUES, not calls: "from
          // plugin.json", fixed at load.
          noun === 'plugin'
            ? pluginValues
            : noun === 'clock'
              ? makeClock(invocation)
              : noun === 'ui'
                ? makeUi(invocation)
                : noun === 'model'
                  ? makeModel(invocation)
                  : noun === 'audio'
                    ? makeAudio(invocation)
                  : noun === 'process'
                    ? makeProcess(invocation)
                  : noun === 'session'
                    ? makeSession(invocation)
                  : noun === 'http'
                    ? makeHttp(invocation)
                  : noun === 'script'
                    ? makeScript(invocation)
                  : noun === 'agent'
                    ? makeAgent(invocation)
                  : noun === 'command' || noun === 'tool'
                    ? makeRegistrar(invocation, noun)
                  : noun === 'wasm'
                    ? Object.freeze({
                        compile: (source: unknown) => wasm.compile(source, args => callRuntime(invocation, 'wasm', 'compile', args)),
                      })
                  : noun === 'app'
                    ? appState.noun((method, args) => callRuntime(invocation, 'app', method, args))
                    : new Proxy(Object.freeze({}), {
                  get: (_target, method) =>
                    // `then`: so that `await $.fs` does not treat the noun as a promise.
                    typeof method !== 'string' || method === 'then'
                      ? undefined
                      : // A plugin noun's `async *` method is read as a stream.
                        nounStreams.get(noun)?.has(method) === true
                        ? (...args: unknown[]) => callRuntimeStream(invocation, noun, method, args)
                        : (...args: unknown[]) => callRuntime(invocation, noun, method, args),
                })
        nouns.set(noun, table)
      }
      return table
    }
    return nounOf
  }

  const makeDollar = (invocation: Invocation | undefined): unknown => {
    const nounOf = makeNounTables(invocation)
    return new Proxy(Object.freeze({}), {
      get: (_target, noun) =>
        typeof noun !== 'string' || noun === 'then' ? undefined : nounOf(noun),
    })
  }

  // `engine.create`: `$` is folded hook by hook as a descriptor. A returned property
  // that is one of `built`'s tables is kept, a missing one withheld, a new one is this
  // plugin's noun; replacing another plugin's noun fails the step.

  /**
   * `provider.login`: the hook gets `e.interact` (the handle that drives the
   * sign-in dialog), and when it throws, the runtime is told why - the words
   * are the vendor's and the dialog shows them. The failure itself goes on.
   */
  const runProviderLogin = async (
    invocation: Invocation,
    msg: ModInvokeMessage,
    fn: HookFunction,
  ): Promise<unknown> => {
    const e = deepFreeze(msg.e) as Record<string, unknown>
    const call = (method: string, args: unknown[]): Promise<unknown> =>
      callRuntime(invocation, 'provider', method, args)
    const loginId = e.loginId
    try {
      return await fn(
        makeDollar(invocation),
        Object.freeze({ ...e, interact: makeInteractHandle(call, loginId) }),
        makeNext(invocation, msg),
      )
    } catch (error) {
      await call('interactFail', [loginId, errorMessage(error)]).catch(() => undefined)
      throw error
    }
  }

  const runEngineCreate = async (
    invocation: Invocation,
    msg: ModInvokeMessage,
    fn: HookFunction,
  ): Promise<unknown> => {
    const nounOf = makeNounTables(invocation)
    const rawNext = makeNext(invocation, msg) as ((e: unknown) => Promise<unknown>) & Record<string, unknown>
    /** The tables `built` holds, by noun, across every `next` call. */
    const builtTables = new Map<string, unknown>()
    let last: EngineTable | undefined
    const build = (table: EngineTable): Readonly<Record<string, unknown>> => {
      last = table
      const out: Record<string, unknown> = {}
      for (const noun of Object.keys(table.nouns)) {
        let value = builtTables.get(noun)
        if (value === undefined) {
          value = nounOf(noun)
          builtTables.set(noun, value)
        }
        out[noun] = value
      }
      return Object.freeze(out)
    }
    const next = (e: unknown): Promise<unknown> =>
      rawNext(e).then(result => {
        if (!isEngineTable(result)) {
          throw new TypeError('next(e) at engine.create did not resolve to the table $ is built from')
        }
        return build(result)
      })
    // Descriptors, not values: `trace` and `budget` are getters that stay live.
    for (const key of Object.keys(rawNext)) {
      Object.defineProperty(next, key, Object.getOwnPropertyDescriptor(rawNext, key)!)
    }
    // "What an `engine.create` hook receives as `$`: nothing."
    const result = await fn(Object.freeze({}), deepFreeze(msg.e), Object.freeze(next))
    if (result === null || typeof result !== 'object' || Array.isArray(result)) {
      throw new TypeError(
        'an engine.create step returns $ as built so far (what next(e) resolved to) with this plugin\'s nouns added',
      )
    }
    const returned = result as Record<string, unknown>
    const table: EngineTable = {
      nouns: {},
      owners: {},
      withheld: { ...(last?.withheld ?? {}) },
      ...(last === undefined ? { withheldAll: plugin } : {}),
    }
    const added = new Map<string, Record<string, (...args: unknown[]) => unknown>>()
    for (const [noun, value] of Object.entries(returned)) {
      if (builtTables.has(noun)) {
        if (value !== builtTables.get(noun)) {
          throw new Error(
            `${plugin}'s engine.create step replaced $.${noun}, which ${last?.owners[noun] ?? 'the engine'} ` +
              'added: a step may add nouns and withhold nouns, not replace one',
          )
        }
        table.nouns[noun] = last!.nouns[noun]!
        table.owners[noun] = last!.owners[noun]!
        const kept = last!.streams?.[noun]
        if (kept) (table.streams ??= {})[noun] = kept
        continue
      }
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(`$.${noun}, as ${plugin}'s engine.create step returned it, is not an object of methods`)
      }
      const fns: Record<string, (...args: unknown[]) => unknown> = {}
      for (const [method, member] of Object.entries(value as Record<string, unknown>)) {
        if (typeof member === 'function') fns[method] = member as (...args: unknown[]) => unknown
      }
      const methods = Object.keys(fns)
      if (methods.length === 0) {
        throw new TypeError(`$.${noun}, as ${plugin}'s engine.create step returned it, holds no method`)
      }
      added.set(noun, fns)
      table.nouns[noun] = methods
      table.owners[noun] = plugin
      const streaming = methods.filter(method => isAsyncGeneratorFunction(fns[method]))
      if (streaming.length > 0) (table.streams ??= {})[noun] = streaming
    }
    for (const noun of builtTables.keys()) {
      if (!(noun in returned)) table.withheld[noun] = plugin
    }
    // The step stood: its nouns are what this module provides from now on
    // (the runtime's table decides which of them are served).
    for (const [noun, fns] of added) provided.set(noun, fns)
    return table
  }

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
            ? `$.${msg.noun}.${msg.method} is not a method ${plugin} provides (it provides: ${Object.keys(fns)
                .map(method => `${msg.noun}.${method}`)
                .join(', ')})`
            : `$.${msg.noun} is not a noun ${plugin} provides`,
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
        fail('NotSupportedError', `$.${noun}.${method} is not a streaming method ${plugin} provides`)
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

  const { dropHandles, makeUi, settleHandles, runHandle } = createWorkerUiNoun({
    get plugin() {
      return plugin
    },
    callRuntime,
    post,
    deepFreeze,
    errorMessage,
  })

  // ── `next` ──

  const makeNext = (invocation: Invocation, msg: ModInvokeMessage): unknown => {
    const call = (e: unknown, tier: TargetTier | undefined): Promise<unknown> => {
      if (e === undefined) {
        return Promise.reject(
          new Error(
            `next() was called with no argument by ${plugin}'s hook on ${msg.event}`,
          ),
        )
      }
      const nextId = `n${++seq}`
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
      const nextId = `n${++seq}`
      if (e === undefined) {
        refused = new Error(`next() was called with no argument by ${plugin}'s hook on ${msg.event}`)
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

  // ── load ──

  const load = async (msg: ModLoadMessage): Promise<void> => {
    generation = msg.generation
    plugin = msg.plugin
    provided.clear()
    pluginValues = Object.freeze({
      name: msg.plugin,
      root: msg.root ?? '',
      locale: normalizeModLocale(msg.locale),
    })
    let registering = true
    const registered: Registered[] = []
    /** The registrations the runtime has been told of: their `.catch` is closed. */
    const sent = new Set<Registered>()
    const wireOf = (entry: Registered): HookRegistration => ({
      hookId: entry.hookId,
      pattern: entry.pattern,
      ...(entry.matcher !== undefined ? { matcher: entry.matcher } : {}),
      hasCatch: entry.catchHandler !== undefined,
      ...(entry.streams ? { streams: true } : {}),
    })
    /** Hooks added while a `session.start` hook of the module runs, told to
     *  the runtime together once the statement that added them has run (so
     *  a chained `.catch` is counted). */
    let added: Registered[] = []
    const sendAdded = (): void => {
      const batch = added
      added = []
      for (const entry of batch) sent.add(entry)
      try {
        post({ type: 'mod.hooksAdded', hooks: batch.map(wireOf) })
      } catch (error) {
        // A matcher that is not plain data cannot cross the port.
        for (const entry of batch) hooks.delete(entry.hookId)
        reportOutsideHook(`hooks added at session.start were not registered: ${errorMessage(error)}`)
      }
    }
    const on = (...args: unknown[]): unknown => {
      const late = !registering
      if (late && startsRunning === 0) {
        throw new Error('on() was called after register() returned')
      }
      const [pattern, second, third] = args
      if (!isValidPattern(pattern)) {
        throw new TypeError(`on(): ${JSON.stringify(pattern)} is not an event pattern`)
      }
      if (late && pattern === 'engine.create') {
        throw new Error('on("engine.create") is registered in register(): the fold that builds $ has run')
      }
      const hasMatcher = args.length >= 3
      const matcher = hasMatcher ? second : undefined
      const hook = hasMatcher ? third : second
      if (typeof hook !== 'function') {
        throw new TypeError(`on("${pattern}"): the hook is not a function`)
      }
      if (
        hasMatcher &&
        (matcher === null ||
          typeof matcher !== 'object' ||
          Array.isArray(matcher) ||
          matcher instanceof RegExp)
      ) {
        throw new TypeError(
          `on("${pattern}"): the matcher is not an object (a partial of the event's argument)`,
        )
      }
      const entry: Registered = {
        hookId: `h${registered.length + 1}`,
        pattern,
        ...(hasMatcher ? { matcher } : {}),
        hook: hook as HookFunction,
        streams: isAsyncGeneratorFunction(hook),
      }
      registered.push(entry)
      if (late) {
        hooks.set(entry.hookId, entry)
        if (added.push(entry) === 1) queueMicrotask(sendAdded)
      }
      return Object.freeze({
        catch: (handler: unknown): void => {
          if (sent.has(entry) || (!registering && !added.includes(entry))) {
            throw new Error('.catch() was called too late: the hook is already registered')
          }
          if (pattern === 'engine.create') {
            throw new Error(
              'on("engine.create") takes no .catch: its hook has no budget and its failure is the load\'s',
            )
          }
          if (entry.catchHandler) {
            throw new Error(`on("${pattern}"): a registration takes one .catch`)
          }
          if (typeof handler !== 'function') {
            throw new TypeError(`on("${pattern}").catch: the handler is not a function`)
          }
          // "A `.catch` handler on a streaming hook is a generator too,
          // continuing the stream" — and only there.
          if (isAsyncGeneratorFunction(handler) !== entry.streams) {
            throw new TypeError(
              entry.streams
                ? `on("${pattern}").catch: the hook is an async generator, so its handler must be one too`
                : `on("${pattern}").catch: the handler is an async generator, but the hook is not`,
            )
          }
          entry.catchHandler = handler as HookFunction
        },
      })
    }
    try {
      // Before the module's first line: the restricted API is there only for
      // a module admitted with a `$.wasm.compile` call.
      if (msg.wasm === true) wasm.enable()
      const module = await loadModule(msg.source)
      if (!module || typeof module.register !== 'function') {
        throw new Error('the hooks module does not export register(on, options)')
      }
      await module.register(on, deepFreeze(msg.options))
      registering = false
      const wire: HookRegistration[] = registered.map(wireOf)
      // A matcher that is not plain data (a function inside it) cannot cross
      // the port: that throws here, and the module does not load.
      post({ type: 'mod.loaded', hooks: wire })
      for (const entry of registered) {
        hooks.set(entry.hookId, entry)
        sent.add(entry)
      }
    } catch (error) {
      registering = false
      hooks.clear()
      post({ type: 'mod.loadError', message: errorMessage(error), ...framesField(error) })
    }
  }

  // ── one run of one hook ──

  const invoke = async (msg: ModInvokeMessage): Promise<void> => {
    const entry = hooks.get(msg.hookId)
    const fn = msg.catch ? entry?.catchHandler : entry?.hook
    if (!fn) {
      post({
        type: 'mod.error',
        invocationId: msg.invocationId,
        name: 'Error',
        message: `no such hook: ${msg.hookId}`,
      })
      return
    }
    const invocation: Invocation = {
      id: msg.invocationId,
      controller: new AbortController(),
      trace: Object.freeze([]),
      budgetMs: msg.budgetMs,
      started: performance.now(),
      waited: 0,
      waitDepth: 0,
      waitBegan: 0,
    }
    if (msg.stream) {
      startStream(invocation, msg, fn)
      return
    }
    invocations.set(invocation.id, invocation)
    const isStart = msg.event === 'session.start'
    if (isStart) startsRunning += 1
    try {
      const result =
        msg.event === 'engine.create' && !msg.catch
          ? await runEngineCreate(invocation, msg, fn)
          : msg.event === 'provider.login' && !msg.catch
            ? await runProviderLogin(invocation, msg, fn)
            : await fn(makeDollar(invocation), deepFreeze(msg.e), makeNext(invocation, msg))
      settleHandles(invocation, msg.event, result)
      try {
        post({ type: 'mod.result', invocationId: invocation.id, result })
      } catch (error) {
        post({
          type: 'mod.error',
          invocationId: invocation.id,
          name: 'TypeError',
          message: `the hook's result is not plain data (${errorMessage(error)})`,
        })
      }
    } catch (error) {
      settleHandles(invocation, msg.event, undefined)
      post({
        type: 'mod.error',
        invocationId: invocation.id,
        name: error instanceof Error && error.name ? error.name : 'Error',
        message: errorMessage(error),
        ...framesField(error),
        ...(error !== undefined && error === invocation.lastRejection
          ? { passedNextRejection: true }
          : {}),
      })
    } finally {
      if (isStart) startsRunning -= 1
      invocations.delete(invocation.id)
    }
  }

  // ── one run of one streaming hook ──

  const streamError = (invocation: Invocation, error: unknown): void => {
    post({
      type: 'mod.error',
      invocationId: invocation.id,
      name: error instanceof Error && error.name ? error.name : 'Error',
      message: errorMessage(error),
      ...framesField(error),
      ...(error !== undefined && error === invocation.lastRejection ? { passedNextRejection: true } : {}),
    })
  }

  /** The run is over: forget it, and fail any read of beneath it still waits
   *  on, so a generator parked there can unwind. */
  const endStream = (invocation: Invocation): void => {
    invocations.delete(invocation.id)
    for (const [nextId, step] of pendingSteps) {
      if (step.invocation !== invocation) continue
      pendingSteps.delete(nextId)
      step.reject(abortError('the hook was stopped'))
    }
  }

  /** Create the generator; run none of it. It is suspended — not its own
   *  time — until the first `mod.pull`. */
  const startStream = (invocation: Invocation, msg: ModInvokeMessage, fn: HookFunction): void => {
    invocation.budgetPer = msg.stream!.budgetPer
    invocations.set(invocation.id, invocation)
    beginWait(invocation)
    let gen: unknown
    try {
      gen = fn(makeDollar(invocation), deepFreeze(msg.e), makeStreamNext(invocation, msg))
    } catch (error) {
      endStream(invocation)
      streamError(invocation, error)
      return
    }
    if (!isAsyncIterator(gen)) {
      endStream(invocation)
      streamError(invocation, new TypeError(`the hook on ${msg.event} is not an async generator`))
      return
    }
    invocation.gen = gen
  }

  /** Resume the generator to its next `yield` or its end. */
  const pullStream = async (invocationId: string): Promise<void> => {
    const invocation = invocations.get(invocationId)
    const gen = invocation?.gen
    if (!invocation || !gen) return
    endWait(invocation)
    if (invocation.budgetPer === 'pull') {
      // "Per piece, anew at each pull."
      invocation.started = performance.now()
      invocation.waited = 0
    }
    let step: IteratorResult<unknown, unknown>
    try {
      step = await gen.next()
    } catch (error) {
      if (!invocations.has(invocationId)) return
      endStream(invocation)
      streamError(invocation, error)
      return
    }
    if (!invocations.has(invocationId)) return
    if (step.done) {
      endStream(invocation)
      try {
        post({ type: 'mod.result', invocationId, result: step.value })
      } catch (error) {
        streamError(invocation, new TypeError(`the hook's result is not plain data (${errorMessage(error)})`))
      }
      return
    }
    try {
      post({ type: 'mod.chunk', invocationId, chunk: step.value })
    } catch (error) {
      endStream(invocation)
      void gen.return(undefined).catch(() => undefined)
      streamError(invocation, new TypeError(`a chunk the hook yielded is not plain data (${errorMessage(error)})`))
      return
    }
    // Suspended at its `yield`: not its own time.
    beginWait(invocation)
  }

  peer.onmessage = (event: MessageEvent) => {
    const msg = event.data as ModToWorker | null
    if (!msg) return
    if (msg.type === 'mod.load') {
      void load(msg)
      return
    }
    if (msg.generation !== generation) return
    switch (msg.type) {
      case 'mod.invoke':
        void invoke(msg)
        return
      case 'mod.nextResult': {
        const pending = pendingNext.get(msg.nextId)
        if (!pending) return
        pendingNext.delete(msg.nextId)
        pending.invocation.trace = deepFreeze(msg.trace ?? [])
        if (msg.ok) {
          pending.resolve(msg.result)
        } else {
          const error = toError(msg.error, 'next() rejected')
          pending.invocation.lastRejection = error
          pending.reject(error)
        }
        return
      }
      case 'mod.callResult': {
        const pending = pendingCalls.get(msg.callId)
        if (!pending) return
        pendingCalls.delete(msg.callId)
        if (msg.ok) pending.resolve(msg.value)
        else pending.reject(toError(msg.error, '$ call failed'))
        return
      }
      case 'mod.callStep': {
        const pending = pendingCallSteps.get(msg.callId)
        if (!pending) return
        pendingCallSteps.delete(msg.callId)
        if (msg.ok) pending.resolve({ done: msg.done === true, value: msg.value })
        else pending.reject(toError(msg.error, 'the stream rejected'))
        return
      }
      case 'mod.pull':
        void pullStream(msg.invocationId)
        return
      case 'mod.streamStep': {
        const pending = pendingSteps.get(msg.nextId)
        if (!pending) return
        pendingSteps.delete(msg.nextId)
        pending.invocation.trace = deepFreeze(msg.trace ?? [])
        if (msg.ok) {
          pending.resolve({ done: msg.done === true, value: msg.value })
        } else {
          const error = toError(msg.error, 'the stream beneath rejected')
          pending.invocation.lastRejection = error
          pending.reject(error)
        }
        return
      }
      case 'mod.abort': {
        const invocation = invocations.get(msg.invocationId)
        if (!invocation) return
        invocation.controller.abort()
        if (invocation.gen) {
          // The chain has gone on without it: the generator is returned (its
          // `finally` runs) once whatever it awaits lets go.
          const gen = invocation.gen
          endStream(invocation)
          void gen.return(undefined).catch(() => undefined)
        }
        return
      }
      case 'mod.runHandle':
        void runHandle(msg)
        return
      case 'mod.dropHandles':
        dropHandles(msg.handles)
        return
      case 'mod.serve':
        void serve(msg)
        return
      case 'mod.servePull':
        void serveStreamPull(msg)
        return
      case 'mod.serveClose':
        closeServedStream(msg.streamId)
        return
      case 'mod.nounStreams':
        nounStreams = new Map(Object.entries(msg.streams).map(([noun, methods]) => [noun, new Set(methods)]))
        return
    }
  }
  peer.start?.()
}
