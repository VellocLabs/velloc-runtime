/**
 * Bridge namespace: `systemPrefs` — browser-global prefs in C++ local_state (NOT
 * settings.json). `launcherEnabled` / `setLauncher` alias `backgroundModeEnabled`;
 * the UI writes both routes so an older host still honours the one toggle.
 */

/** Listed in the host manifest by a host whose tray menu shows plan usage. */
export const PLAN_USAGE_PRIMITIVE = 'systemPrefs.setPlanUsage'

/** One set-up provider, a submenu of the tray menu; times are epoch ms. */
export type HostPlanUsageGroup = {
  /** Brand and plan name, shown as it is. */
  title: string
  /** When the figures were read from the provider; positive, and not shown, without any. */
  readAt: number
  windows: Array<{
    kind: 'five_hour' | 'daily' | 'weekly' | 'monthly' | 'free_requests'
    usedPercent: number
    resetsAt?: number
  }>
  /** A host from before the submenus ignores this, and a group with no window. */
  amounts?: Array<{
    kind: 'balance' | 'limit_remaining' | 'spent_day' | 'spent_week' | 'spent_month' | 'spent_total'
    amount: number
    currency: string
  }>
  /** False: the provider has no usage to ask for. */
  reportsUsage?: boolean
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
  /** Replaces the tray menu's providers and their usage; an empty list clears them. */
  setPlanUsage: {
    payload: { groups: HostPlanUsageGroup[] }
    result: { ok: true }
  }
}
