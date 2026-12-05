/**
 * The `state.set` events the engine raises itself (F-25): a kept value
 * coming back with the conversation, and a change of one of the engine's own
 * values, told to the mods that hook it by name.
 */

import type { ModDispatcher } from './ModDispatcher'
import { isOpResult, isRecord, type OpResult } from './modNounKit'
import { keptAddressOf, keptLimitProblem, type ModKeptSet } from './modKeptState'
import type { ModStateAddress, ModStateStore } from './modState'
import { toJsonData } from './modState'
import { ENGINE_STATE_PLUGIN, type EngineStateKey } from './modEngineState'
import { ROOT_DISPATCH_CONTEXT } from './modTypes'

/** A hook that holds a kept value's return longer than this holds nothing. */
export const KEPT_RETURN_BUDGET_MS = 2_000

export type KeptRestoreDeps = {
  dispatcher: ModDispatcher
  store: ModStateStore
  report: (line: string) => void
  /** Whether `plugin` has a module loaded in the slot now. */
  isLoaded: (plugin: string) => boolean
}

const acceptsSet = (value: unknown): boolean =>
  isRecord(value) && typeof value.isSet === 'boolean' && typeof value.version === 'number'

/**
 * Bring `sets` back: each value of a loaded plugin as a `state.set` the
 * engine raises, at a new version. A hook may rewrite the value, leave
 * `lasts` out (it lands, no longer kept) or deny it (it reads `undefined`).
 * A write the plugin made meanwhile wins. The conversation is taken to hold
 * `sets` from now on.
 */
export async function restoreKeptSets(deps: KeptRestoreDeps, sets: readonly ModKeptSet[]): Promise<void> {
  const { dispatcher, store, report } = deps
  // A plugin with no module loaded is not brought back, and what it kept
  // stays in the rows untouched: joining nothing for it keeps its set from
  // being reported empty at the next turn's end.
  const loaded = sets.filter(set => deps.isLoaded(set.plugin))
  store.keptReset(loaded)
  for (const set of loaded) {
    for (const kept of set.values) {
      const address = keptAddressOf(set.plugin, kept)
      const standing = store.get(address).version
      const previous = store.previous(address)
      const e = {
        ...address,
        value: kept.value,
        ...(previous !== undefined ? { previous } : {}),
        lasts: 'transcript' as const,
      }
      try {
        const settled = (await dispatcher.dispatch(
          'state.set',
          e,
          (arrived): OpResult => {
            const value = toJsonData(isRecord(arrived) ? arrived.value : undefined, 'state.set')
            const lasts = isRecord(arrived) && arrived.lasts === 'transcript'
            const problem = keptLimitProblem(JSON.stringify(value).length, [])
            if (problem !== null) return { value: store.set(address, value, standing, false) }
            return { value: store.set(address, value, standing, lasts) }
          },
          {
            context: ROOT_DISPATCH_CONTEXT,
            budgetMs: KEPT_RETURN_BUDGET_MS,
            accepts: result => isOpResult(result, acceptsSet),
          },
        )) as OpResult
        if (typeof settled.deny === 'string' && store.get(address).version === standing) store.unset(address)
      } catch (error) {
        report(`${set.plugin}: a kept value (${address.key}) did not come back: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}

export type EngineTellDeps = {
  dispatcher: ModDispatcher
  /** The plugin's seat keys, its hooks' groups. */
  seatsOf: (plugin: string) => readonly string[]
  /** Whether `plugin` may read `address`: its `state.get`, raised as it. */
  mayRead: (plugin: string, address: ModStateAddress) => Promise<boolean>
  report: (line: string) => void
}

/** Whether a `state.set` hook's matcher names the engine's `key` by literals. */
export function namesEngineKey(matcher: unknown, key: string): boolean {
  return isRecord(matcher) && matcher.plugin === ENGINE_STATE_PLUGIN && matcher.key === key
}

/**
 * Tells each plugin whose `state.set` hook names `{ plugin: "engine", key }`
 * by literals that the value changed: one dispatch per plugin, its own hooks
 * alone, `previous` what that plugin was last told. A plugin refused the
 * `state.get` is not told. Nothing a hook answers changes the value.
 */
export class EngineStateTeller {
  private readonly told = new Map<string, unknown>()
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: EngineTellDeps) {}

  /** The value under `key` moved to `value` at `version`; told in order. */
  changed(key: EngineStateKey, value: unknown, version: number): Promise<void> {
    const run = this.queue.then(() => this.tell(key, value, version))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async tell(key: EngineStateKey, value: unknown, version: number): Promise<void> {
    const { dispatcher } = this.deps
    const plugins = [
      ...new Set(
        dispatcher
          .matchersFor('state.set')
          .filter(link => namesEngineKey(link.matcher, key))
          .map(link => link.plugin),
      ),
    ]
    const address = { plugin: ENGINE_STATE_PLUGIN, key }
    for (const plugin of plugins) {
      const toldKey = `${plugin}\u0000${key}`
      try {
        if (!(await this.deps.mayRead(plugin, address))) {
          this.told.delete(toldKey)
          continue
        }
        const previous = this.told.get(toldKey)
        this.told.set(toldKey, value)
        await dispatcher.dispatch(
          'state.set',
          { ...address, value, ...(previous !== undefined ? { previous } : {}) },
          (): OpResult => ({ value: { isSet: true, version } }),
          {
            context: ROOT_DISPATCH_CONTEXT,
            onlyGroup: this.deps.seatsOf(plugin),
            admits: link => link.plugin === plugin && namesEngineKey(link.matcher, key),
            accepts: () => true,
          },
        )
      } catch (error) {
        this.deps.report(`${plugin}: state.set for engine.${key} failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}
