/**
 * The switch for the composer hint (F-46): `features["composer.hint"]` in the
 * user settings file, on unless it is `false`. Read from disk each time,
 * since the switch may be a hand edit the in-process settings memo never sees.
 */
import { readLayerFresh, updateFeaturesInSource } from '../settings/settingsStore'
import type { RuntimeFs } from '../utils/fs/runtimeFs'

export const COMPOSER_HINT_FLAG = 'composer.hint'

/** Whether the hint is on: anything but an explicit `false`. A failed read rejects. */
export async function readComposerHintEnabled(homeDir: string, fs: RuntimeFs): Promise<boolean> {
  const { settings } = await readLayerFresh('userSettings', { homeDir }, fs)
  return settings.features?.[COMPOSER_HINT_FLAG] !== false
}

/** Write the switch; every other feature and settings section is kept. */
export async function writeComposerHintEnabled(homeDir: string, fs: RuntimeFs, enabled: boolean): Promise<void> {
  await updateFeaturesInSource('userSettings', { homeDir }, fs, prev => ({ ...prev, [COMPOSER_HINT_FLAG]: enabled }))
}
