/**
 * Security: the worker side of one hooks module. `$` is a proxy whose every call is a
 * `mod.call` to the runtime; the module has no other way out. `e` is a FROZEN copy
 * (a rewrite is a copy passed to `next`). Each invocation gets its own `$` so calls
 * are attributed to their hook frame.
 */

import { isValidPattern } from './eventPattern'
import type { HookRegistration } from './modTypes'
import type { ModInvokeMessage, ModLoadMessage, ModPeer, ModToWorker } from './modWire'
import { MAX_HANDED_DEPTH, nestsDeeperThan } from './modWire'
import { MOD_DEFAULT_LOCALE, normalizeModLocale } from './modLocale'
import { createWorkerUiNoun } from './workerUiNoun'
import { APP_STATE_TEXT_METHOD, makeWorkerAppState } from './app/workerAppNoun'
import { MOD_MODULE_SOURCE_URL, moduleFramesOf, type ModFrame } from './modLineMap'
import { createWorkerWasm, type WorkerWasm } from './workerWasm'
import {
  beginWait,
  endWait,
  isAsyncGeneratorFunction,
  type HookFunction,
  type Invocation,
  type Pending,
} from './workerInvocation'
import { deepFreeze, errorMessage, toError } from './workerPortValues'
import { createWorkerRuntimeCall } from './workerRuntimeCall'
import { createWorkerDollar } from './workerDollar'
import { createWorkerNext } from './workerNext'
import { createWorkerEngineCreate } from './workerEngineCreate'
import { createWorkerServe } from './workerServe'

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

type Registered = {
  hookId: string
  pattern: string
  matcher?: unknown
  hook: HookFunction
  catchHandler?: HookFunction
  /** The hook is an `async function*` — the form a streaming event takes. */
  streams: boolean
}

function isAsyncIterator(value: unknown): value is AsyncGenerator<unknown, unknown, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { next?: unknown }).next === 'function' &&
    typeof (value as { return?: unknown }).return === 'function'
  )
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

  const { abortError, callRuntime, callRuntimeStream } = createWorkerRuntimeCall({
    get plugin() {
      return plugin
    },
    nextSeq: () => ++seq,
    post,
    pendingCalls,
    pendingCallSteps,
  })

  const { dropHandles, makeUi, settleHandles, runHandle } = createWorkerUiNoun({
    get plugin() {
      return plugin
    },
    callRuntime,
    post,
    deepFreeze,
    errorMessage,
  })

  const { reportOutsideHook, registering, makeNounTables, makeDollar } = createWorkerDollar({
    get plugin() {
      return plugin
    },
    get pluginValues() {
      return pluginValues
    },
    get nounStreams() {
      return nounStreams
    },
    nextSeq: () => ++seq,
    post,
    wasm,
    scriptTables,
    appState,
    callRuntime,
    callRuntimeStream,
    makeUi,
  })

  const { makeNext, makeStreamNext } = createWorkerNext({
    get plugin() {
      return plugin
    },
    nextSeq: () => ++seq,
    post,
    pendingNext,
    pendingSteps,
  })

  const { runProviderLogin, runEngineCreate } = createWorkerEngineCreate({
    get plugin() {
      return plugin
    },
    provided,
    callRuntime,
    makeNounTables,
    makeDollar,
    makeNext,
  })

  const { serve, serveStreamPull, closeServedStream } = createWorkerServe({
    get plugin() {
      return plugin
    },
    post,
    provided,
    servedStreams,
    scriptTables,
    appStateTable,
  })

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
