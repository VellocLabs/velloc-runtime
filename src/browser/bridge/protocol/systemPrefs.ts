/**
 * Bridge namespace: `systemPrefs` — browser-global prefs in C++ local_state (NOT
 * settings.json). `launcherEnabled` / `setLauncher` alias `backgroundModeEnabled`;
 * the UI writes both routes so an older host still honours the one toggle.
 */

/** Listed in the host manifest by a host whose tray menu shows plan usage. */
export const PLAN_USAGE_PRIMITIVE = 'systemPrefs.setPlanUsage'

/** One provider's plan in the tray menu; times are epoch ms. */
export type HostPlanUsageGroup = {
  /** Brand and plan name, shown as it is. */
  title: string
  /** When the figures were read from the provider. */
  readAt: number
  windows: Array<{
    kind: 'five_hour' | 'daily' | 'weekly' | 'monthly' | 'free_requests'
    usedPercent: number
    resetsAt?: number
  }>
}

export type SystemPrefsBridgeActionMap = {
  get: {
    payload: Record<string, never>
    result: {
      backgroundModeEnabled: boolean
      launcherEnabled: boolean
    }
  }
  setBackgroundMode: {
    payload: { enabled: boolean }
    result: { ok: true }
  }
  setLauncher: {
    payload: { enabled: boolean }
    result: { ok: true }
  }
  /** Replaces the tray menu's plan-usage lines; an empty list clears them. */
  setPlanUsage: {
    payload: { groups: HostPlanUsageGroup[] }
    result: { ok: true }
  }
}
