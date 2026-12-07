/**
 * `uiState` on the runtime protocol (F-43): one client's own view state, kept by the runtime and
 * never shown to another client. A row is `(scope, key) → value`: scope `''` is the whole client,
 * any other scope is a session id. Shapes, limits and guards shared by the client and the runtime.
 */

export const UI_STATE_CAPABILITY = 'uiState'

/** The scope of a row that belongs to the whole client rather than one session. */
export const UI_STATE_CLIENT_SCOPE = ''

/** A stored value: JSON, at most `UI_STATE_MAX_VALUE_CHARS` once serialized. */
export type UiStateValue = string | number | boolean | object

export type UiStateEntry = {
  scope: string
  key: string
  value: UiStateValue
}

/** A write: `value: null` deletes the row. */
export type UiStateWrite = {
  scope: string
  key: string
  value: UiStateValue | null
}

/** `uiState.load`: the client's rows whose key is listed (every key when absent), any scope. */
export type UiStateLoadPayload = { keys?: string[] }
/** `uiState.loadSession`: the client's rows of one session. */
export type UiStateLoadSessionPayload = { sessionId: string }
export type UiStateLoadResult = { entries: UiStateEntry[] }
/** `uiState.put`: applied in order; a later write to the same row wins. */
export type UiStatePutPayload = { writes: UiStateWrite[] }

export const UI_STATE_MAX_KEY_CHARS = 64
export const UI_STATE_MAX_SCOPE_CHARS = 200
export const UI_STATE_MAX_VALUE_CHARS = 256 * 1024
export const UI_STATE_MAX_WRITES = 256
export const UI_STATE_MAX_LOAD_KEYS = 64

const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9.]*$/

export function isUiStateKey(key: unknown): key is string {
  return typeof key === 'string' && key.length <= UI_STATE_MAX_KEY_CHARS && KEY_PATTERN.test(key)
}

/** `''` or a session id: printable, no control characters, bounded. */
export function isUiStateScope(scope: unknown): scope is string {
  return (
    typeof scope === 'string' &&
    scope.length <= UI_STATE_MAX_SCOPE_CHARS &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(scope)
  )
}

/** The value as stored, or null when it is not a storable value or is too large. */
export function serializeUiStateValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const kind = typeof value
  if (kind !== 'string' && kind !== 'number' && kind !== 'boolean' && kind !== 'object') return null
  if (kind === 'number' && !Number.isFinite(value)) return null
  let text: string | undefined
  try {
    text = JSON.stringify(value)
  } catch {
    return null
  }
  return typeof text === 'string' && text.length <= UI_STATE_MAX_VALUE_CHARS ? text : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isUiStateLoadPayload(payload: unknown): payload is UiStateLoadPayload {
  if (payload === undefined) return true
  if (!isRecord(payload)) return false
  if (payload.keys === undefined) return true
  return (
    Array.isArray(payload.keys) &&
    payload.keys.length <= UI_STATE_MAX_LOAD_KEYS &&
    payload.keys.every(isUiStateKey)
  )
}

export function isUiStateLoadSessionPayload(payload: unknown): payload is UiStateLoadSessionPayload {
  return (
    isRecord(payload) &&
    isUiStateScope(payload.sessionId) &&
    payload.sessionId !== UI_STATE_CLIENT_SCOPE
  )
}

export function isUiStatePutPayload(payload: unknown): payload is UiStatePutPayload {
  if (!isRecord(payload) || !Array.isArray(payload.writes)) return false
  if (payload.writes.length > UI_STATE_MAX_WRITES) return false
  return payload.writes.every(
    write =>
      isRecord(write) &&
      isUiStateScope(write.scope) &&
      isUiStateKey(write.key) &&
      (write.value === null || serializeUiStateValue(write.value) !== null),
  )
}
