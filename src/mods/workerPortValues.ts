/**
 * Values crossing the mod worker's port (F-25): data handed in is frozen, an
 * error handed back is rebuilt from its wire form.
 */

import type { WireError } from './modWire'

/** Freeze plain data to every depth, in place. The value is this worker's own
 *  copy (it came through the port), so freezing it shares nothing. */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null && !Array.isArray(value)) return value
  for (const key of Object.keys(value as object)) {
    deepFreeze((value as Record<string, unknown>)[key])
  }
  return Object.freeze(value)
}

export function toError(wire: WireError | undefined, fallback: string): Error {
  const error = new Error(wire?.message ?? fallback)
  error.name = wire?.name ?? 'Error'
  return error
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
