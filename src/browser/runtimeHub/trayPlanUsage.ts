/**
 * The desktop tray menu's providers: every provider the person has set up, with its quota windows and
 * money figures. The host words them in its own language. Each change of the provider-usage table, the
 * provider settings or the registered providers is handed over, and figures nobody asked for lately are
 * read, so the menu has them for a provider no session uses.
 */
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import type { HostPlanUsageGroup } from '../bridge/protocol/systemPrefs'
import type { PlanUsageAmount, PlanUsageWindow } from '../../models/usage/planUsage'
import type { ProviderUsageEntry, ProviderUsageState } from '../../models/usage/providerUsageState'
import { hostProviderName, onHostProviderNamesChanged } from '../../config/hostProviderIcons'
import { getProviderDefinition, onProviderRegistryChanged } from '../../config/nexusModelConfig/providers'
import { reportsUsage } from '../../models/drivers/providerDocuments'
import {
  onProviderUsageChanged,
  providerUsageState,
  refreshProviderUsage,
} from '../../models/drivers/providerUsageService'
import {
  isProviderSetUp,
  onRuntimeProviderConfigsChanged,
  runtimeProviderConfigs,
  runtimeProviderLabel,
} from '../../models/drivers/runtimeProviders'
import { isModProviderId } from '../../mods/provider/providerManifest'
import { traceLine } from '../../utils/debugLog'

/** Sends the providers; null while no host is attached or it has no such menu. */
export type TrayPlanUsageSender = (groups: HostPlanUsageGroup[]) => Promise<void>

/** How often a provider with missing or old figures is looked for. */
export const TRAY_USAGE_CHECK_MS = 30_000
/** Figures older than this are read again. */
export const TRAY_USAGE_MAX_AGE_MS = 30 * 60_000
/** A read that failed is tried again after this. */
export const TRAY_USAGE_RETRY_MS = 5 * 60_000
/** How long one provider's read may hold up the next one's. */
export const TRAY_USAGE_READ_WAIT_MS = 60_000

function hostWindow(window: PlanUsageWindow): HostPlanUsageGroup['windows'][number] {
  return {
    kind: window.subject ?? window.kind,
    usedPercent: window.usedPercent,
    ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
  }
}

type HostAmount = NonNullable<HostPlanUsageGroup['amounts']>[number]

function hostAmounts(amounts: readonly PlanUsageAmount[]): HostAmount[] {
  return amounts.flatMap(({ kind, amount, currency, period }) => {
    if (kind === 'available') return []
    return [{ kind: kind === 'spent' ? (`spent_${period ?? 'total'}` as const) : kind, amount, currency }]
  })
}

/** The name the person gave the provider, else its brand name; an id with neither reads as a name. */
function trayProviderLabel(providerId: string): string {
  const config = runtimeProviderConfigs()[providerId]
  const given = (config?.name ?? config?.displayName)?.trim()
  if (given) return given
  const label = runtimeProviderLabel(providerId)
  if (label !== providerId) return label
  return hostProviderName(providerId) ?? label.charAt(0).toUpperCase() + label.slice(1)
}

/**
 * The providers the person has set up, in the order of the settings. Not listed: an instance lent to a
 * router, which is that router's to show, and a plugin's provider while the plugin is not running.
 */
export function trayProviderIds(): string[] {
  return Object.entries(runtimeProviderConfigs())
    .filter(([id, config]) => {
      const definition = getProviderDefinition(id)
      if (isModProviderId(id) && !definition) return false
      return isProviderSetUp(id) && config.managedBy === undefined && definition?.catalogMod?.managedBy === undefined
    })
    .map(([id]) => id)
}

/** One group per provider, in the order given. */
export function trayPlanUsageGroups(
  providerIds: readonly string[],
  state: ProviderUsageState,
  label: (providerId: string) => string = trayProviderLabel,
): HostPlanUsageGroup[] {
  return providerIds.map(providerId => {
    const entry = state[providerId]
    const usage = entry?.usage
    const name = label(providerId)
    const amounts = hostAmounts(usage?.amounts ?? [])
    return {
      title: usage?.planName ? `${name} · ${usage.planName}` : name,
      // The host refuses a time that is not positive, also where it shows none.
      readAt: (usage && (entry?.readAt ?? entry?.checkedAt)) || 1,
      windows: (usage?.windows ?? []).map(hostWindow),
      ...(amounts.length > 0 ? { amounts } : {}),
      ...(reportsUsage(providerId) ? {} : { reportsUsage: false }),
    }
  })
}

function isReadDue(entry: ProviderUsageEntry | undefined): boolean {
  if (!entry) return true
  return Date.now() - entry.checkedAt >= (entry.error === undefined ? TRAY_USAGE_MAX_AGE_MS : TRAY_USAGE_RETRY_MS)
}

/** Resolves when `read` does, or after `TRAY_USAGE_READ_WAIT_MS`: a read has no time limit of its own. */
async function waitForRead(read: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<void>(resolve => {
    timer = setTimeout(resolve, TRAY_USAGE_READ_WAIT_MS)
  })
  await Promise.race([read, limit])
  clearTimeout(timer)
}

/**
 * Follows the usage table, the provider settings, the registered providers and the host's names for them
 * until the returned function is called. What the host already has is not sent again. A failed send is traced; the next change sends
 * again. `transport` carries the usage reads, one provider at a time.
 */
export function installTrayPlanUsage(
  sender: () => TrayPlanUsageSender | null,
  transport: () => BrowserBridgeTransport | null,
): () => void {
  // Unknown at first: the host outlives a runtime and may hold an earlier one's providers.
  let held = ''
  const update = () => {
    const send = sender()
    if (!send) return
    const groups = trayPlanUsageGroups(trayProviderIds(), providerUsageState())
    const next = JSON.stringify(groups)
    if (next === held) return
    held = next
    void send(groups).catch(error => {
      if (held === next) held = ''
      const message = error instanceof Error ? error.message : String(error)
      traceLine(`[tray] plan usage not sent: ${message}`, { level: 'warn' })
    })
  }

  let reading = false
  const readOldFigures = async () => {
    if (reading) return
    reading = true
    try {
      for (const providerId of trayProviderIds()) {
        const bridge = transport()
        if (!bridge || !sender()) return
        if (isReadDue(providerUsageState()[providerId])) await waitForRead(refreshProviderUsage(bridge, providerId))
      }
    } finally {
      reading = false
    }
  }
  const timer = setInterval(() => void readOldFigures(), TRAY_USAGE_CHECK_MS)

  const stops = [
    onProviderUsageChanged(update),
    onRuntimeProviderConfigsChanged(update),
    onProviderRegistryChanged(update),
    onHostProviderNamesChanged(update),
    () => clearInterval(timer),
  ]
  return () => stops.forEach(stop => stop())
}
