/**
 * The single-value localStorage items whose runtime copy is this client's UI state (F-43): the
 * active session pointer, the sidebar's choices and where the sidebar was scrolled. Each owner keeps writing its own key and then
 * calls `noteUiStateItem`; at boot `seedUiStateItems` puts the runtime's values back into the keys.
 */
import { UI_STATE_CLIENT_SCOPE, type UiStateValue } from '../../uiState/uiStateProtocol'
import { noteUiStateWrite } from './uiStateSink'

/** Runtime key → the localStorage key that caches it. */
export const UI_STATE_ITEM_KEYS = {
  activeSession: 'shift-active-session',
  sidebarWidth: 'shift-sidebar-width',
  sidebarCollapsed: 'shift-sidebar-collapsed',
  projectsCollapsed: 'nexus:sidebar:projectsCollapsed',
  sessionListView: 'nexus:sidebar:sessionListView',
  pinnedCollapsed: 'nexus:sidebar:pinnedCollapsed',
  recentsCollapsed: 'nexus:sidebar:recentsCollapsed',
  archivedCollapsed: 'nexus:sidebar:archivedCollapsed',
  childrenCollapsed: 'nexus:sidebar:childrenCollapsed',
  sidebarScroll: 'nexus:sidebar:scrollTop',
} as const

export type UiStateItemName = keyof typeof UI_STATE_ITEM_KEYS

export const UI_STATE_ITEM_NAMES = Object.keys(UI_STATE_ITEM_KEYS) as UiStateItemName[]

const NAME_BY_STORAGE_KEY = new Map<string, UiStateItemName>(
  UI_STATE_ITEM_NAMES.map(name => [UI_STATE_ITEM_KEYS[name], name]),
)

function readItem(storageKey: string): string | null {
  try {
    return globalThis.localStorage?.getItem(storageKey) ?? null
  } catch {
    return null
  }
}

/** The owner of `storageKey` just wrote or removed it: send its value as it is now. */
export function noteUiStateItem(storageKey: string): void {
  const name = NAME_BY_STORAGE_KEY.get(storageKey)
  if (!name) return
  noteUiStateWrite({ scope: UI_STATE_CLIENT_SCOPE, key: name, value: readItem(storageKey) })
}

/**
 * Boot: a value the runtime holds replaces the cached one; a value only the cache holds, or one in
 * `unsaved` (changed too late for the runtime to have stored it), is sent up instead.
 */
export function seedUiStateItems(
  runtimeRows: ReadonlyMap<string, UiStateValue>,
  unsaved: ReadonlySet<string> = new Set(),
): void {
  for (const name of UI_STATE_ITEM_NAMES) {
    const storageKey = UI_STATE_ITEM_KEYS[name]
    const held = runtimeRows.get(name)
    if (unsaved.has(name)) {
      noteUiStateItem(storageKey)
    } else if (typeof held === 'string') {
      try {
        globalThis.localStorage?.setItem(storageKey, held)
      } catch {
        // Storage may be unavailable; the page boots on what it has.
      }
    } else if (readItem(storageKey) !== null) {
      noteUiStateItem(storageKey)
    }
  }
}
