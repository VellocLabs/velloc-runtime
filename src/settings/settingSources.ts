/**
 * Where settings come from, and the on-disk names of the settings files.
 */
import { RUNTIME_DIR_NAME } from '../branding/runtimeDir'

/**
 * Settings sources, lowest to highest merge precedence. The managed layer
 * (`policySettings`) is last: for a scalar it sets, it wins over every other
 * file. `flagSettings` is a reserved slot with no file (F-13).
 */
export const SETTINGS_LAYERS = [
  'userSettings',
  'projectSettings',
  'localSettings',
  'flagSettings',
  'policySettings',
] as const

export type SettingsLayer = (typeof SETTINGS_LAYERS)[number]

/** Sources a user can write to. */
export type WritableSettingsLayer = Extract<
  SettingsLayer,
  'userSettings' | 'projectSettings' | 'localSettings'
>

/** File for user and project settings. */
export const NEXUS_SETTINGS_FILE_NAME = 'settings.json'
/** File for the managed layer, directly in the folder the host reports. */
export const MANAGED_SETTINGS_FILE_NAME = 'managed-settings.json'
/** File for local (uncommitted) settings. */
export const NEXUS_LOCAL_SETTINGS_FILE_NAME = 'settings.local.json'
/** Directory holding the settings files. */
export const NEXUS_DIR_NAME = RUNTIME_DIR_NAME
