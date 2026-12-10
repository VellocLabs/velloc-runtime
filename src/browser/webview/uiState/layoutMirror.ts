/**
 * The layout blob's runtime copy (F-43): one client row (key `layout`). Each session's pane record
 * is part of that session's view (`sessionView/`), not of the blob. `noteLayoutBlob` sends the row
 * only when it changed since the last one sent or seeded.
 */
import { UI_STATE_CLIENT_SCOPE, type UiStateValue } from '../../uiState/uiStateProtocol'
import { sanitizeLayoutStorage, type NexusLayoutStorage } from '../layout/layoutSanitize'
import { isUiStateSinkInstalled, noteUiStateWrite } from './uiStateSink'

export const LAYOUT_UI_STATE_KEY = 'layout'

let sentClient: string | undefined

/** The layout blob was just stored: send it if it changed. */
export function noteLayoutBlob(blob: NexusLayoutStorage): void {
  if (!isUiStateSinkInstalled()) return
  const text = JSON.stringify(blob)
  if (text === sentClient) return
  sentClient = text
  noteUiStateWrite({ scope: UI_STATE_CLIENT_SCOPE, key: LAYOUT_UI_STATE_KEY, value: blob })
}

/**
 * Boot: the blob to store, from the cached one with the runtime's row over it (the runtime's copy
 * wins field by field). Marks the runtime's row as sent.
 */
export function mergeRuntimeLayout(
  cached: NexusLayoutStorage,
  runtimeClient: UiStateValue | undefined,
): NexusLayoutStorage {
  const clientRow =
    runtimeClient && typeof runtimeClient === 'object' && !Array.isArray(runtimeClient) ? runtimeClient : null
  const merged = sanitizeLayoutStorage({ ...cached, ...(clientRow ?? {}) })
  if (clientRow) sentClient = JSON.stringify(merged)
  return merged
}

export function resetLayoutMirrorForTests(): void {
  sentClient = undefined
}
