/**
 * Boot of the desktop shell's UI state (F-43): the runtime holds the state, localStorage caches it
 * for the first frame. Before the shell first renders, the runtime's rows are written into the
 * cache, waiting at most `timeoutMs`; a late answer is ignored and the cache stands. A client row
 * changed too late for the runtime to have stored it keeps its cached value. From then on
 * every change is sent to the runtime. A runtime without `uiState` (an older build) gets nothing
 * sent; any other failure leaves the cache standing and the sends on.
 */
import { isRuntimeRequestError } from '../../runtimeClient'
import {
  UI_STATE_CLIENT_SCOPE,
  type UiStateLoadResult,
  type UiStateValue,
} from '../../uiState/uiStateProtocol'
import { flushLayoutStorage, loadLayoutStorage, updateLayoutStorage } from '../layout/layoutStorage'
import { SESSION_VIEW_UI_STATE_KEY, seedSessionViews } from '../sessionView/sessionViewStore'
import { LAYOUT_UI_STATE_KEY, mergeRuntimeLayout } from './layoutMirror'
import { UI_STATE_ITEM_NAMES, seedUiStateItems } from './uiStateItems'
import { installUiStateSink, noteUiStateWrite, uninstallUiStateSink, type UiStateRequester } from './uiStateSink'
import { unsavedUiStateKeys } from './uiStateUnsaved'

export const UI_STATE_SEED_TIMEOUT_MS = 500

/** A retired client row; deleted when the load returns it. */
const RETIRED_CLIENT_KEY = 'conversationScroll'

export type UiStateSeedOutcome = 'seeded' | 'timeout' | 'failed'

export type UiStateSeedOptions = {
  timeoutMs?: number
  /** The boot stopped waiting: an answer that arrives after this is not applied. */
  signal?: AbortSignal
}

export async function seedUiStateFromRuntime(
  connection: () => Promise<UiStateRequester>,
  options: UiStateSeedOptions = {},
): Promise<UiStateSeedOutcome> {
  const timeoutMs = options.timeoutMs ?? UI_STATE_SEED_TIMEOUT_MS
  installUiStateSink(connection)
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  const loaded = connection()
    .then(c => c.request('uiState.load', { keys: [...UI_STATE_ITEM_NAMES, LAYOUT_UI_STATE_KEY, SESSION_VIEW_UI_STATE_KEY, RETIRED_CLIENT_KEY] }))
    .then(result => ({ result: result as UiStateLoadResult }))
  let answer: { result: UiStateLoadResult } | 'timeout'
  try {
    answer = await Promise.race([loaded, timedOut])
  } catch (error) {
    stopIfUnknown(error)
    return 'failed'
  } finally {
    clearTimeout(timer)
  }
  if (answer === 'timeout' || options.signal?.aborted) {
    loaded.catch(stopIfUnknown)
    return 'timeout'
  }
  applyRuntimeRows(Array.isArray(answer.result?.entries) ? answer.result.entries : [])
  return 'seeded'
}

/** The runtime has no `uiState` at all: stop sending for this page's life. */
function stopIfUnknown(error: unknown): void {
  if (isRuntimeRequestError(error) && error.code === 'unknown_route') uninstallUiStateSink()
}

function applyRuntimeRows(entries: UiStateLoadResult['entries']): void {
  const unsaved = unsavedUiStateKeys()
  const client = new Map<string, UiStateValue>()
  const sessionViews = new Map<string, UiStateValue>()
  for (const entry of entries) {
    if (entry.scope === UI_STATE_CLIENT_SCOPE) {
      if (entry.key === RETIRED_CLIENT_KEY) noteUiStateWrite({ scope: entry.scope, key: entry.key, value: null })
      else client.set(entry.key, entry.value)
    } else if (entry.key === SESSION_VIEW_UI_STATE_KEY) {
      sessionViews.set(entry.scope, entry.value)
    } else if (entry.key === LAYOUT_UI_STATE_KEY) {
      // A retired session row: a session's pane record is part of its `view`.
      noteUiStateWrite({ scope: entry.scope, key: entry.key, value: null })
    }
  }
  seedUiStateItems(client, unsaved)
  // With no row to merge, the stored blob counts as changed and is sent up.
  const layoutRow = unsaved.has(LAYOUT_UI_STATE_KEY) ? undefined : client.get(LAYOUT_UI_STATE_KEY)
  const merged = mergeRuntimeLayout(loadLayoutStorage(), layoutRow)
  updateLayoutStorage(() => merged)
  flushLayoutStorage()
  seedSessionViews(sessionViews)
}
