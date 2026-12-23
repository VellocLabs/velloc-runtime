/**
 * The desktop tray menu's plan-usage lines: each change of the provider-usage
 * table, or of which providers are set up, is handed to the host, which words
 * it in its own language. Quota windows only; money figures stay in the app.
 */
import type { HostPlanUsageGroup } from '../bridge/protocol/systemPrefs'
import type { PlanUsageWindow } from '../../models/usage/planUsage'
import type { ProviderUsageEntry, ProviderUsageState } from '../../models/usage/providerUsageState'
import { onProviderUsageChanged, providerUsageState } from '../../models/drivers/providerUsageService'
import {
  isProviderSetUp,
  onRuntimeProviderConfigsChanged,
  runtimeProviderLabel,
} from '../../models/drivers/runtimeProviders'
import { traceLine } from '../../utils/debugLog'

/** Sends the figures; null while no host is attached or it has no such menu. */
export type TrayPlanUsageSender = (groups: HostPlanUsageGroup[]) => Promise<void>

function hostWindow(window: PlanUsageWindow): HostPlanUsageGroup['windows'][number] {
  return {
    kind: window.subject ?? window.kind,
    usedPercent: window.usedPercent,
    ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
  }
}

function readTime(entry: ProviderUsageEntry): number {
  return entry.readAt ?? entry.checkedAt
}

/** The provider's brand name; one known only by its id reads as a name, not as an id. */
function trayProviderLabel(providerId: string): string {
  const label = runtimeProviderLabel(providerId)
  return label === providerId ? label.charAt(0).toUpperCase() + label.slice(1) : label
}

/** The providers with a quota window, the most recently read first. */
export function trayPlanUsageGroups(
  state: ProviderUsageState,
  label: (providerId: string) => string = trayProviderLabel,
): HostPlanUsageGroup[] {
  return Object.entries(state)
    .filter(([, entry]) => (entry.usage?.windows.length ?? 0) > 0)
    .sort(([, a], [, b]) => readTime(b) - readTime(a))
    .map(([providerId, entry]) => {
      const planName = entry.usage?.planName
      const name = label(providerId)
      return {
        title: planName ? `${name} · ${planName}` : name,
        readAt: readTime(entry),
        windows: (entry.usage?.windows ?? []).map(hostWindow),
      }
    })
}

/**
 * Follows the usage table and the provider settings until the returned function is called. A provider no
 * longer set up is left out, and figures the host already has are not sent again. A failed send is traced;
 * the next change sends again.
 */
export function installTrayPlanUsage(sender: () => TrayPlanUsageSender | null): () => void {
  // Unknown at first: the host outlives a runtime and may hold an earlier one's figures.
  let held = ''
  const update = () => {
    const send = sender()
    if (!send) return
    const state = Object.entries(providerUsageState()).filter(([providerId]) => isProviderSetUp(providerId))
    const groups = trayPlanUsageGroups(Object.fromEntries(state))
    const next = JSON.stringify(groups)
    if (next === held) return
    held = next
    void send(groups).catch(error => {
      if (held === next) held = ''
      const message = error instanceof Error ? error.message : String(error)
      traceLine(`[tray] plan usage not sent: ${message}`, { level: 'warn' })
    })
  }
  const stops = [onProviderUsageChanged(update), onRuntimeProviderConfigsChanged(update)]
  return () => stops.forEach(stop => stop())
}
