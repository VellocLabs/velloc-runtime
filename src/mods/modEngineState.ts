/**
 * The engine's own facts as read-only `$.state` values under
 * `{ plugin: "engine", key }` (F-25): each key's value as the host reports
 * it, a version that moves when it changes, and who hears the change.
 */

/** The keys the engine publishes. */
export const ENGINE_STATE_KEYS = ['mode', 'rules', 'servers', 'focus', 'plugins', 'cellPixels'] as const

export type EngineStateKey = (typeof ENGINE_STATE_KEYS)[number]

/** The plugin name the engine's values sit under. */
export const ENGINE_STATE_PLUGIN = 'engine'

/** A permission rule in force, and where it came from. */
export type EngineRule = { behavior: 'allow' | 'deny' | 'ask'; rule: string; source: string }

/** The values, as the declaration shapes them; `undefined` where the host
 *  serves none. */
export type ModEngineStateValues = {
  mode: string | undefined
  rules: { rules: EngineRule[]; directories: Array<{ path: string; source: string }> } | undefined
  servers:
    | Array<{ name: string; scope: string; state: 'connected' | 'pending' | 'failed' | 'needs-auth' | 'disabled' }>
    | undefined
  focus: 'focused' | 'blurred' | 'unknown' | undefined
  plugins: Array<{ name: string; scope: string; state: 'enabled' | 'disabled' | 'failed' }> | undefined
  /** A terminal cell's size in pixels; the page is no terminal, so never one here. */
  cellPixels: { width: number; height: number } | undefined
}

/** What the session's host reports: each value now, and a listener told
 *  when any may have changed. */
export type ModEngineStateHost = {
  read(key: EngineStateKey): unknown
  watch(listener: () => void): () => void
}

export function isEngineStateKey(key: string): key is EngineStateKey {
  return (ENGINE_STATE_KEYS as readonly string[]).includes(key)
}

/**
 * The engine's values as the slot reads them: a JSON copy of each with a
 * version, moved only when the value changed. `changed` hears each key
 * whose value moved, once the new value stands.
 */
export class ModEngineState {
  private readonly held = new Map<EngineStateKey, { text: string; value: unknown; version: number }>()
  private readonly unwatch: () => void

  constructor(
    private readonly host: ModEngineStateHost,
    private readonly changed: (key: EngineStateKey) => void,
  ) {
    for (const key of ENGINE_STATE_KEYS) this.held.set(key, { ...this.readNow(key), version: 0 })
    this.unwatch = host.watch(() => this.refresh())
  }

  /** The value under `key` and the version it stands at. */
  get(key: EngineStateKey): { value: unknown; version: number } {
    const held = this.held.get(key)!
    // The held value is JSON data that never changes under a version: the
    // caller's own copy goes over the worker boundary.
    return { value: held.value, version: held.version }
  }

  /** Read every value again; each that moved gets a new version and is told. */
  refresh(): void {
    for (const key of ENGINE_STATE_KEYS) {
      const held = this.held.get(key)!
      const now = this.readNow(key)
      if (now.text === held.text) continue
      this.held.set(key, { ...now, version: held.version + 1 })
      this.changed(key)
    }
  }

  dispose(): void {
    this.unwatch()
  }

  private readNow(key: EngineStateKey): { text: string; value: unknown } {
    let value: unknown
    try {
      value = this.host.read(key)
    } catch {
      value = undefined
    }
    if (value === undefined) return { text: 'undefined', value: undefined }
    try {
      const text = JSON.stringify(value)
      return text === undefined ? { text: 'undefined', value: undefined } : { text, value: JSON.parse(text) }
    } catch {
      return { text: 'undefined', value: undefined }
    }
  }
}
