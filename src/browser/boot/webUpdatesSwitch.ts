/**
 * The profile's background web-update switch: settings.json
 * `features["webUpdates.background"] === false` turns the background updater
 * off. The updater is an import-free script and cannot ask the runtime, so the
 * desktop boot mirrors the flag into `localStorage[WEB_UPDATES_PAUSED_KEY]`
 * ('1' = off), which every page of the origin reads. (P-2)
 */
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'

/** The settings.json `features` key; only an explicit `false` turns updates off. */
export const WEB_UPDATES_FEATURE = 'webUpdates.background'
/** Kept in step with `UPDATES_PAUSED_KEY` in glic/backgroundCacheUpdate.ts. */
export const WEB_UPDATES_PAUSED_KEY = 'nexus.webUpdatesPaused'

type SwitchStorage = Pick<Storage, 'setItem' | 'removeItem'>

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
 * as it was and the result is `null`. Never throws.
 */
export async function syncWebUpdatesSwitch(
  connection: () => Promise<Pick<RuntimeConnection, 'request'>>,
  storage: SwitchStorage | null = defaultStorage(),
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
  } catch {
    // Storage refused: the updater keeps its previous state.
  }
  return paused
}
