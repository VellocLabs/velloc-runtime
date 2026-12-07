/**
 * The layout blob's runtime copy (F-43): its per-session pane records are one row each (scope =
 * session id, key `layout`), everything else is one client row (key `layout`). `noteLayoutBlob`
 * sends only the rows that changed since the last one sent or seeded; a record gone from the blob
 * is deleted.
 */
import { UI_STATE_CLIENT_SCOPE, type UiStateValue } from '../../uiState/uiStateProtocol'
import { sanitizeLayoutStorage, type NexusLayoutStorage } from '../layout/layoutSanitize'
import { isUiStateSinkInstalled, noteUiStateWrite } from './uiStateSink'

export const LAYOUT_UI_STATE_KEY = 'layout'

let sentClient: string | undefined
let sentSessions = new Map<string, string>()

/** The layout blob was just stored: send what changed. */
export function noteLayoutBlob(blob: NexusLayoutStorage): void {
  if (!isUiStateSinkInstalled()) return
  const client = clientPart(blob)
  const clientText = JSON.stringify(client)
  if (clientText !== sentClient) {
    sentClient = clientText
    noteUiStateWrite({ scope: UI_STATE_CLIENT_SCOPE, key: LAYOUT_UI_STATE_KEY, value: client })
  }
  const next = new Map<string, string>()
  for (const [sessionId, record] of Object.entries(blob.sessions)) {
    const text = JSON.stringify(record)
    next.set(sessionId, text)
    if (sentSessions.get(sessionId) !== text) {
      noteUiStateWrite({ scope: sessionId, key: LAYOUT_UI_STATE_KEY, value: record })
    }
  }
  for (const sessionId of sentSessions.keys()) {
    if (!next.has(sessionId)) noteUiStateWrite({ scope: sessionId, key: LAYOUT_UI_STATE_KEY, value: null })
  }
  sentSessions = next
}

/**
 * Boot: the blob to store, from the cached one with the runtime's rows over it (the runtime's
 * copy wins where both have one). Marks the runtime's rows as sent, so the next `noteLayoutBlob`
 * sends only what the runtime lacked.
 */
export function mergeRuntimeLayout(
  cached: NexusLayoutStorage,
  runtimeClient: UiStateValue | undefined,
  runtimeSessions: ReadonlyMap<string, UiStateValue>,
): NexusLayoutStorage {
  const clientRow =
    runtimeClient && typeof runtimeClient === 'object' && !Array.isArray(runtimeClient) ? runtimeClient : null
  const merged = sanitizeLayoutStorage({
    ...cached,
    ...(clientRow ?? {}),
    sessions: { ...cached.sessions, ...Object.fromEntries(runtimeSessions) },
  })
  if (clientRow) sentClient = JSON.stringify(clientPart(merged))
  // A runtime row the cap left out is marked with no text, so the next note deletes it.
  sentSessions = new Map()
  for (const sessionId of runtimeSessions.keys()) {
    const record = merged.sessions[sessionId]
    sentSessions.set(sessionId, record ? JSON.stringify(record) : '')
  }
  return merged
}

/** Everything in the blob but its per-session records. */
function clientPart(blob: NexusLayoutStorage): Omit<NexusLayoutStorage, 'sessions'> {
  const client: Partial<NexusLayoutStorage> = { ...blob }
  delete client.sessions
  return client as Omit<NexusLayoutStorage, 'sessions'>
}

export function resetLayoutMirrorForTests(): void {
  sentClient = undefined
  sentSessions = new Map()
}
