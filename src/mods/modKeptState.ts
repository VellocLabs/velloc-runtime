/**
 * `$.state` values kept with the conversation (`lasts: "transcript"`, F-25):
 * the row they join the transcript as, read back on resume, fork and
 * rewind, and the limits a kept value is held to.
 *
 * Contract: a plugin's kept values join as one text-less notice row named
 * `state:kept`, `modData` the plugin's whole kept set at that point. The last
 * such row of a plugin in the active chain is what comes back.
 *
 * Security: the row is in the transcript file the model's own tools can read
 * and the person can edit; nothing read back is trusted beyond JSON data.
 */

import { isModStateAddress, type ModStateAddress } from './modState'

/** The row name of a kept set, as `session.append` hooks hear it. */
export const KEPT_ROW_NAME = 'state:kept'

/** At most this many characters of JSON a kept value. */
export const KEPT_VALUE_MAX_CHARS = 100_000
/** At most this many kept values a plugin. */
export const KEPT_VALUES_PER_PLUGIN = 256
/** At most this many characters of JSON a plugin's kept values together. */
export const KEPT_CHARS_PER_PLUGIN = 400_000

/** One kept value: its address under the plugin, and the value. */
export type ModKeptValue = { key: string; id?: string; value: unknown }

/** A plugin's whole kept set: what one `state:kept` row carries. */
export type ModKeptSet = { plugin: string; values: readonly ModKeptValue[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `data` as a kept set, or undefined when it is not one. */
export function keptSetOf(data: unknown): ModKeptSet | undefined {
  if (!isRecord(data) || typeof data.plugin !== 'string' || data.plugin === '' || !Array.isArray(data.values)) {
    return undefined
  }
  const values: ModKeptValue[] = []
  for (const entry of data.values) {
    if (!isRecord(entry) || !('value' in entry) || entry.value === undefined) continue
    const address = { plugin: data.plugin, key: entry.key, ...(entry.id !== undefined ? { id: entry.id } : {}) }
    if (!isModStateAddress(address)) continue
    values.push({ key: address.key, ...(address.id !== undefined ? { id: address.id } : {}), value: entry.value })
  }
  return { plugin: data.plugin, values }
}

/** The last kept set of each plugin among `rows`, in the order the plugins
 *  first appear. Rows that are not `state:kept` notices are passed over. */
export function keptSetsOf(rows: readonly unknown[]): ModKeptSet[] {
  const last = new Map<string, ModKeptSet>()
  for (const row of rows) {
    if (!isRecord(row) || row.type !== 'system' || row.modName !== KEPT_ROW_NAME) continue
    const set = keptSetOf(row.modData)
    if (set) last.set(set.plugin, set)
  }
  return [...last.values()]
}

/** The address of `value` under `plugin`. */
export function keptAddressOf(plugin: string, value: ModKeptValue): ModStateAddress {
  return { plugin, key: value.key, ...(value.id !== undefined ? { id: value.id } : {}) }
}

/** Why `value` may not be kept beside the plugin's other kept values, or
 *  null. `others` are the plugin's kept values at other addresses. */
export function keptLimitProblem(valueChars: number, others: readonly number[]): string | null {
  if (valueChars > KEPT_VALUE_MAX_CHARS) {
    return `a kept value holds at most ${KEPT_VALUE_MAX_CHARS} characters of JSON (this one ${valueChars})`
  }
  if (others.length + 1 > KEPT_VALUES_PER_PLUGIN) {
    return `a plugin keeps at most ${KEPT_VALUES_PER_PLUGIN} values with the conversation`
  }
  const total = others.reduce((sum, chars) => sum + chars, valueChars)
  if (total > KEPT_CHARS_PER_PLUGIN) {
    return `a plugin's kept values hold at most ${KEPT_CHARS_PER_PLUGIN} characters of JSON together`
  }
  return null
}
