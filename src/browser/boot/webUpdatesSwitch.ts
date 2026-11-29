/**
 * Contract: the profile's background web-update switch: settings.json
 * `features["webUpdates.background"] === false` stops the background updater
 * of the page's own build from staging or applying a newer build. The updater
 * is an import-free script and cannot ask the runtime, so the desktop boot
 * mirrors the flag into `localStorage[WEB_UPDATES_PAUSED_KEY]` ('1' = off) on
 * its own origin, stamps the write in `WEB_UPDATES_SYNCED_AT_KEY`, and then
 * dispatches `WEB_UPDATES_SYNCED_EVENT`; the updater's first check waits for
 * that stamp. A build whose updater predates the switch ignores it. (P-2)
 */
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'

/** The settings.json `features` key; only an explicit `false` turns updates off. */
export const WEB_UPDATES_FEATURE = 'webUpdates.background'
/** Kept in step with `UPDATES_PAUSED_KEY` in glic/backgroundCacheUpdate.ts. */
export const WEB_UPDATES_PAUSED_KEY = 'nexus.webUpdatesPaused'
/** Epoch ms of the last mirror; kept in step with `UPDATES_SYNCED_AT_KEY`. */
export const WEB_UPDATES_SYNCED_AT_KEY = 'nexus.webUpdatesSyncedAt'
/** Window event after a mirror; kept in step with `SWITCH_SYNCED_EVENT`. */
export const WEB_UPDATES_SYNCED_EVENT = 'nexus:web-updates-switch-synced'

type SwitchStorage = Pick<Storage, 'setItem' | 'removeItem'>
type SyncedTarget = Pick<EventTarget, 'dispatchEvent'>

function defaultTarget(): SyncedTarget | null {
  return typeof window === 'undefined' ? null : window
}

function defaultStorage(): SwitchStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/**
 * Read the flag (`features.snapshot`) and mirror it. Resolves `true` when
 * updates are off, `false` when on; on a failed read the stored value is left
 * as it was, nothing is signalled and the result is `null` (the updater then
 * waits out its bound). Never throws.
 */
export async function syncWebUpdatesSwitch(
  connection: () => Promise<Pick<RuntimeConnection, 'request'>>,
  storage: SwitchStorage | null = defaultStorage(),
  target: SyncedTarget | null = defaultTarget(),
  now: () => number = Date.now,
): Promise<boolean | null> {
  let paused: boolean
  try {
    const snapshot = (await (await connection()).request('features.snapshot', {})) as
      | { enabled?: Record<string, unknown> }
      | null
      | undefined
    paused = snapshot?.enabled?.[WEB_UPDATES_FEATURE] === false
  } catch {
    return null
  }
  try {
    if (paused) storage?.setItem(WEB_UPDATES_PAUSED_KEY, '1')
    else storage?.removeItem(WEB_UPDATES_PAUSED_KEY)
    storage?.setItem(WEB_UPDATES_SYNCED_AT_KEY, String(now()))
  } catch {
    // Storage refused: the updater keeps its previous state.
    return paused
  }
  try {
    target?.dispatchEvent(new Event(WEB_UPDATES_SYNCED_EVENT))
  } catch {
    // No listener can fail the boot.
  }
  return paused
}
