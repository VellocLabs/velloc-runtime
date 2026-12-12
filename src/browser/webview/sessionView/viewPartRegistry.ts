/**
 * Contract: the named parts of a session's view (F-43). Each UI whose state should come back after
 * a session switch, a reopened window or a restart registers one part: a name and `load`, which
 * turns a stored value into the part's value, or undefined when it is not usable.
 *
 * Security: stored values are untrusted. A registered part's value is whatever its `load` returns.
 * A part whose module has not registered yet keeps its stored value as it is, within
 * `VIEW_PART_MAX_CHARS` of JSON, so it is still there when that module loads.
 */

export type ViewPartLoad<T> = (raw: unknown) => T | undefined

/** A part name: a letter, then letters, digits, dots and dashes. */
const VIEW_PART_NAME = /^[a-z][a-zA-Z0-9.-]{0,39}$/

/** The most JSON characters kept for a part no module has registered. */
export const VIEW_PART_MAX_CHARS = 8192

/** Names every object inherits; a part with one would read an inherited member, not a value. */
const INHERITED_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype))

/** The most unregistered parts kept in one session's view. */
export const VIEW_PART_MAX_UNREGISTERED = 16

const loaders = new Map<string, ViewPartLoad<unknown>>()

export function isViewPartName(name: unknown): name is string {
  return typeof name === 'string' && name !== 'usedAt' && !INHERITED_NAMES.has(name) && VIEW_PART_NAME.test(name)
}

/** Register a part's loader; a second registration of the same name replaces the first. */
export function registerViewPart<T>(name: string, load: ViewPartLoad<T>): void {
  if (!isViewPartName(name)) throw new Error(`invalid view part name: ${name}`)
  loaders.set(name, load as ViewPartLoad<unknown>)
}

export function isRegisteredViewPart(name: string): boolean {
  return loaders.has(name)
}

/**
 * A stored part's value: through its loader when registered, else kept as stored when it is plain
 * JSON within the size bound. Undefined when it is not usable.
 */
export function loadViewPart(name: string, raw: unknown): unknown {
  if (raw === undefined || raw === null) return undefined
  const load = loaders.get(name)
  if (load) {
    try {
      return load(raw)
    } catch {
      return undefined
    }
  }
  let json: string | undefined
  try {
    json = JSON.stringify(raw)
  } catch {
    return undefined
  }
  return json !== undefined && json.length <= VIEW_PART_MAX_CHARS ? raw : undefined
}
