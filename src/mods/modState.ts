/**
 * `$.state`: versioned named values per slot, keyed `(plugin, key, id?)`;
 * `ifVersion` is compare-and-set. Any plugin reads, only the owner writes (checked in
 * modNouns.ts). Held in memory for the slot's life; a value written with
 * `lasts: "transcript"` is also kept with the conversation (`modKeptState.ts`),
 * every other one is lost with the slot (F-25).
 */

import type { ModKeptSet, ModKeptValue } from './modKeptState'

export type ModStateAddress = {
  plugin: string
  key: string
  id?: string
}

export type ModStateRead = { value: unknown; version: number }

export type ModStateSetResult = { isSet: true; version: number } | { isSet: false; version: number }

/** One held value, with its version; `kept` while it lasts with the
 *  conversation. */
export type ModStateEntry = ModStateAddress & { value: unknown; version: number; kept?: true }

/** Hears each write that lands. */
export type ModStateListener = (address: ModStateAddress) => void

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The value as `$.state.get` will read it back: JSON data. Throws a
 *  TypeError for what is not (`undefined`, a function, a cycle). */
export function toJsonData(value: unknown, what: string): unknown {
  if (value === undefined) throw new TypeError(`${what}: the value may not be undefined`)
  let text: string | undefined
  try {
    text = JSON.stringify(value)
  } catch (error) {
    throw new TypeError(`${what}: the value is not JSON data (${error instanceof Error ? error.message : String(error)})`)
  }
  if (text === undefined) throw new TypeError(`${what}: the value is not JSON data (a function or a symbol)`)
  return JSON.parse(text)
}

export function isModStateAddress(value: unknown): value is ModStateAddress {
  return (
    isRecord(value) &&
    typeof value.plugin === 'string' &&
    value.plugin !== '' &&
    typeof value.key === 'string' &&
    value.key !== '' &&
    (value.id === undefined || typeof value.id === 'string')
  )
}

function keyOf(address: ModStateAddress): string {
  return `${address.plugin}\u0000${address.key}\u0000${address.id ?? ''}`
}

export class ModStateStore {
  private readonly values = new Map<string, ModStateEntry>()
  private readonly listeners = new Set<ModStateListener>()
  /** Each plugin's kept set as it last joined the conversation, as JSON. */
  private readonly joined = new Map<string, string>()

  /** Hear each write that lands — a slot's runtime watches the store it is
   *  handed, and stops when it goes. Returns the undo. */
  watch(listener: ModStateListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  get(address: ModStateAddress): ModStateRead {
    const held = this.values.get(keyOf(address))
    return held ? { value: held.value, version: held.version } : { value: undefined, version: 0 }
  }

  /** What stands at `address`, for `e.previous`. */
  previous(address: ModStateAddress): unknown {
    return this.values.get(keyOf(address))?.value
  }

  /** Write `value` (already JSON data). `ifVersion` set and not the current
   *  version: nothing changes, `isSet` false. `kept`: the value lasts with the
   *  conversation; a write without it stops that. */
  set(address: ModStateAddress, value: unknown, ifVersion?: number, kept = false): ModStateSetResult {
    const key = keyOf(address)
    const current = this.values.get(key)?.version ?? 0
    if (ifVersion !== undefined && ifVersion !== current) return { isSet: false, version: current }
    const version = current + 1
    this.values.set(key, {
      plugin: address.plugin,
      key: address.key,
      ...(address.id !== undefined ? { id: address.id } : {}),
      value,
      version,
      ...(kept ? { kept: true as const } : {}),
    })
    for (const listener of [...this.listeners]) listener(address)
    return { isSet: true, version }
  }

  /** The value at `address` reads `undefined` from now on, at a new version;
   *  nothing happens where none stands. */
  unset(address: ModStateAddress): void {
    const key = keyOf(address)
    const held = this.values.get(key)
    if (!held || held.value === undefined) return
    this.values.set(key, {
      plugin: held.plugin,
      key: held.key,
      ...(held.id !== undefined ? { id: held.id } : {}),
      value: undefined,
      version: held.version + 1,
    })
    for (const listener of [...this.listeners]) listener(address)
  }

  /** `plugin`'s kept values now, in address order. */
  keptOf(plugin: string): ModKeptValue[] {
    return [...this.values.values()]
      .filter(entry => entry.plugin === plugin && entry.kept === true && entry.value !== undefined)
      .sort((a, b) => keyOf(a).localeCompare(keyOf(b)))
      .map(entry => ({ key: entry.key, ...(entry.id !== undefined ? { id: entry.id } : {}), value: entry.value }))
  }

  /** The kept sets that changed since they last joined (a plugin whose last
   *  kept value went carries an empty set), each marked joined. */
  takeKeptChanges(): ModKeptSet[] {
    const plugins = new Set<string>(this.joined.keys())
    for (const entry of this.values.values()) if (entry.kept === true) plugins.add(entry.plugin)
    const changed: ModKeptSet[] = []
    for (const plugin of [...plugins].sort()) {
      const values = this.keptOf(plugin)
      const text = JSON.stringify(values)
      if ((this.joined.get(plugin) ?? '[]') === text) continue
      if (values.length === 0) this.joined.delete(plugin)
      else this.joined.set(plugin, text)
      changed.push({ plugin, values })
    }
    return changed
  }

  /** The conversation now holds `sets` (a clear: none): what joined is
   *  those, and no value is kept beyond them. */
  keptReset(sets: readonly ModKeptSet[]): void {
    this.joined.clear()
    for (const set of sets) if (set.values.length > 0) this.joined.set(set.plugin, JSON.stringify(set.values))
    for (const [key, entry] of this.values) {
      if (entry.kept !== true) continue
      const { kept: _kept, ...plain } = entry
      this.values.set(key, plain)
    }
  }

  /** Every held value, with its version. */
  entries(): ModStateEntry[] {
    return [...this.values.values()].filter(entry => entry.value !== undefined)
  }
}
