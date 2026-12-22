/**
 * This page's writes of its own UI state to the runtime (F-43). A write is queued and sent with
 * the others of the same task as one `uiState.put`; puts go out in order. Nothing is sent before
 * `installUiStateSink`, and a write the runtime refuses is dropped (localStorage still has it).
 */
import {
  UI_STATE_CLIENT_SCOPE,
  UI_STATE_MAX_WRITES,
  isUiStateKey,
  isUiStateScope,
  serializeUiStateValue,
  type UiStateWrite,
} from '../../uiState/uiStateProtocol'
import { markUiStateUnsaved, trackUiStatePut } from './uiStateUnsaved'

export type UiStateRequester = { request(route: `${string}.${string}`, payload?: unknown): Promise<unknown> }

let connect: (() => Promise<UiStateRequester>) | null = null
const queued = new Map<string, UiStateWrite>()
let scheduled = false
let sending: Promise<void> = Promise.resolve()

export function installUiStateSink(connection: () => Promise<UiStateRequester>): void {
  connect = connection
}

/** Stop sending; queued writes are dropped. */
export function uninstallUiStateSink(): void {
  connect = null
  queued.clear()
}

export function isUiStateSinkInstalled(): boolean {
  return connect !== null
}

/** Queue one write; a later write to the same row in the same task replaces it. */
export function noteUiStateWrite(write: UiStateWrite): void {
  if (!connect) return
  if (!isUiStateScope(write.scope) || !isUiStateKey(write.key)) return
  if (write.value !== null && serializeUiStateValue(write.value) === null) return
  const id = `${write.scope}\u0000${write.key}`
  queued.delete(id)
  queued.set(id, write)
  if (write.scope === UI_STATE_CLIENT_SCOPE) markUiStateUnsaved(write.key)
  if (scheduled) return
  scheduled = true
  queueMicrotask(send)
}

/** Resolves once every put sent so far has been answered. */
export function whenUiStateSent(): Promise<void> {
  return sending
}

function send(): void {
  scheduled = false
  const target = connect
  if (!target || queued.size === 0) return
  const writes = [...queued.values()]
  queued.clear()
  for (let start = 0; start < writes.length; start += UI_STATE_MAX_WRITES) {
    const batch = writes.slice(start, start + UI_STATE_MAX_WRITES)
    const answered = trackUiStatePut(batch.filter(w => w.scope === UI_STATE_CLIENT_SCOPE).map(w => w.key))
    sending = sending
      .then(async () => {
        await (await target()).request('uiState.put', { writes: batch })
        answered()
      })
      .catch(() => {})
  }
}
