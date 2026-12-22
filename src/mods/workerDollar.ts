/**
 * `$` in the mod worker (F-25): the per-invocation proxy and the nouns built here
 * (timers, model and process streams, registrars, script runs); every other
 * method crosses as a call.
 */

import { AGENT_CALL_CUT } from './modAgents'
import { scriptNounKey } from './modWire'
import { REGISTRATION_DISPOSE_METHOD } from './modRegistrations'
import { makeProviderNoun } from './provider/nouns/workerProviderNoun'
import type { WorkerAppState } from './app/workerAppNoun'
import type { WorkerWasm } from './workerWasm'
import type { Invocation } from './workerInvocation'
import { errorMessage } from './workerPortValues'
import type { WorkerRuntimeCall } from './workerRuntimeCall'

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

export type WorkerDollarDeps = {
  /** The loaded plugin's name, read at each use (it changes on `mod.load`). */
  readonly plugin: string
  /** `$.plugin`, read at each use (it changes on `mod.load`). */
  readonly pluginValues: Readonly<{ name: string; root: string; locale: string }>
  /** The plugin nouns' streaming methods, read at each use (`mod.nounStreams` replaces it). */
  readonly nounStreams: ReadonlyMap<string, ReadonlySet<string>>
  /** The next number of the one id sequence `$` calls, script runs and `next` share. */
  nextSeq: () => number
  post: (message: Record<string, unknown>) => void
  wasm: WorkerWasm
  scriptTables: Map<string, Record<string, (...args: unknown[]) => unknown>>
  appState: WorkerAppState
  callRuntime: WorkerRuntimeCall['callRuntime']
  callRuntimeStream: WorkerRuntimeCall['callRuntimeStream']
  makeUi: (invocation: Invocation | undefined) => unknown
}

export type WorkerDollar = ReturnType<typeof createWorkerDollar>

export function createWorkerDollar(deps: WorkerDollarDeps) {
  const { post, wasm, scriptTables, appState, callRuntime, callRuntimeStream, makeUi } = deps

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
        const token = `r${deps.nextSeq()}`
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
            ? deps.pluginValues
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
                        deps.nounStreams.get(noun)?.has(method) === true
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

  return { reportOutsideHook, registering, makeNounTables, makeDollar }
}
