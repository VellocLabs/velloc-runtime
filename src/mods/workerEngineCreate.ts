/**
 * The mod worker's `engine.create` and `provider.login` hook runs (F-25).
 */

import type { ModInvokeMessage } from './modWire'
import { isEngineTable, type EngineTable } from './modEngineTable'
import { makeInteractHandle } from './provider/nouns/workerProviderNoun'
import { isAsyncGeneratorFunction, type HookFunction, type Invocation } from './workerInvocation'
import { deepFreeze, errorMessage } from './workerPortValues'
import type { WorkerDollar } from './workerDollar'
import type { WorkerNext } from './workerNext'
import type { WorkerRuntimeCall } from './workerRuntimeCall'

export type WorkerEngineCreateDeps = {
  /** The loaded plugin's name, read at each use (it changes on `mod.load`). */
  readonly plugin: string
  provided: Map<string, Record<string, (...args: unknown[]) => unknown>>
  callRuntime: WorkerRuntimeCall['callRuntime']
  makeNounTables: WorkerDollar['makeNounTables']
  makeDollar: WorkerDollar['makeDollar']
  makeNext: WorkerNext['makeNext']
}

export type WorkerEngineCreate = ReturnType<typeof createWorkerEngineCreate>

export function createWorkerEngineCreate(deps: WorkerEngineCreateDeps) {
  const { provided, callRuntime, makeNounTables, makeDollar, makeNext } = deps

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
      ...(last === undefined ? { withheldAll: deps.plugin } : {}),
    }
    const added = new Map<string, Record<string, (...args: unknown[]) => unknown>>()
    for (const [noun, value] of Object.entries(returned)) {
      if (builtTables.has(noun)) {
        if (value !== builtTables.get(noun)) {
          throw new Error(
            `${deps.plugin}'s engine.create step replaced $.${noun}, which ${last?.owners[noun] ?? 'the engine'} ` +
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
        throw new TypeError(`$.${noun}, as ${deps.plugin}'s engine.create step returned it, is not an object of methods`)
      }
      const fns: Record<string, (...args: unknown[]) => unknown> = {}
      for (const [method, member] of Object.entries(value as Record<string, unknown>)) {
        if (typeof member === 'function') fns[method] = member as (...args: unknown[]) => unknown
      }
      const methods = Object.keys(fns)
      if (methods.length === 0) {
        throw new TypeError(`$.${noun}, as ${deps.plugin}'s engine.create step returned it, holds no method`)
      }
      added.set(noun, fns)
      table.nouns[noun] = methods
      table.owners[noun] = deps.plugin
      const streaming = methods.filter(method => isAsyncGeneratorFunction(fns[method]))
      if (streaming.length > 0) (table.streams ??= {})[noun] = streaming
    }
    for (const noun of builtTables.keys()) {
      if (!(noun in returned)) table.withheld[noun] = deps.plugin
    }
    // The step stood: its nouns are what this module provides from now on
    // (the runtime's table decides which of them are served).
    for (const [noun, fns] of added) provided.set(noun, fns)
    return table
  }

  return { runProviderLogin, runEngineCreate }
}
