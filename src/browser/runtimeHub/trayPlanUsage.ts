/**
 * The desktop tray menu's providers: every provider the person has set up that has figures to show, with
 * its quota windows and money. The host words them in its own language. Each change of the provider-usage
 * table, the provider settings or the registered providers is handed over, and missing or old figures are
 * read, so the menu has them for a provider no session uses.
 */
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import type { HostPlanUsageGroup } from '../bridge/protocol/systemPrefs'
import type { PlanUsageAmount, PlanUsageWindow } from '../../models/usage/planUsage'
import type { ProviderUsageEntry, ProviderUsageState } from '../../models/usage/providerUsageState'
import { hostProviderName, onHostProviderNamesChanged } from '../../config/hostProviderIcons'
import { getProviderDefinition, onProviderRegistryChanged } from '../../config/nexusModelConfig/providers'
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
/** A read that failed is tried again after this, then after twice as long each time, up to the limit. */
export const TRAY_USAGE_RETRY_MS = 60_000
export const TRAY_USAGE_MAX_RETRY_MS = 5 * 60_000
/** The same for an answer with no figures, up to `TRAY_USAGE_MAX_AGE_MS`: a plugin's idle worker has to get to exit. */
export const TRAY_USAGE_EMPTY_RETRY_MS = 5 * 60_000
/** After a provider is set up or registered, how long until its figures are read: the host gets its settings first. */
export const TRAY_USAGE_SETTLE_MS = 5_000

function hostWindow(window: PlanUsageWindow): HostPlanUsageGroup['windows'][number] {
  return {
    // The host knows no word for a shared allowance; it is a daily one.
    kind: window.subject === 'free_requests' ? window.subject : window.kind,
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

function hasReset(window: PlanUsageWindow, now: number): boolean {
  return window.resetsAt !== undefined && window.resetsAt <= now
}

/** One group per provider that has a figure to show, in the order given. A window that has reset is left out. */
export function trayPlanUsageGroups(
  providerIds: readonly string[],
  state: ProviderUsageState,
  options: { label?: (providerId: string) => string; now?: number } = {},
): HostPlanUsageGroup[] {
  const { label = trayProviderLabel, now = Date.now() } = options
  return providerIds.flatMap(providerId => {
    const entry = state[providerId]
    const usage = entry?.usage
    if (!usage) return []
    // The host has no word for a budget, and would call it a day's.
    const windows = usage.windows.filter(window => window.subject !== 'shared_budget' && !hasReset(window, now)).map(hostWindow)
    const amounts = hostAmounts(usage.amounts ?? [])
    if (windows.length === 0 && amounts.length === 0) return []
    const name = label(providerId)
    return [{
      title: usage.planName ? `${name} · ${usage.planName}` : name,
      readAt: entry.readAt ?? entry.checkedAt,
      windows,
      ...(amounts.length > 0 ? { amounts } : {}),
    }]
  })
}

function hasFigures(entry: ProviderUsageEntry): boolean {
  return !!entry.usage && (entry.usage.windows.length > 0 || !!entry.usage.amounts?.length)
}

/** `misses`: how many reads in a row have failed or had no figures. */
function isReadDue(entry: ProviderUsageEntry | undefined, misses: number): boolean {
  if (!entry) return true
  const now = Date.now()
  const age = now - entry.checkedAt
  const longer = 2 ** Math.max(0, misses - 1)
  if (entry.error !== undefined) return age >= Math.min(TRAY_USAGE_RETRY_MS * longer, TRAY_USAGE_MAX_RETRY_MS)
  if (!hasFigures(entry)) return age >= Math.min(TRAY_USAGE_EMPTY_RETRY_MS * longer, TRAY_USAGE_MAX_AGE_MS)
  if (age >= TRAY_USAGE_MAX_AGE_MS) return true
  // A window that had reset before the read is what the provider reports: asking again changes nothing.
  const resetSince = (window: PlanUsageWindow) => hasReset(window, now) && !hasReset(window, entry.checkedAt)
  return age >= TRAY_USAGE_RETRY_MS && (entry.usage?.windows.some(resetSince) ?? false)
}

/**
 * Follows the usage table, the provider settings, the registered providers and the host's names for them
 * until the returned function is called. What the host already has is not sent again. A failed send is
 * traced, and sent again at the next change or check. `transport` carries the usage reads; no provider's
 * read waits for another's.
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

  const misses = new Map<string, number>()
  const reading = new Set<string>()
  const readMissing = () => {
    const bridge = transport()
    if (!bridge || !sender()) return
    for (const providerId of trayProviderIds()) {
      if (reading.has(providerId)) continue
      if (!isReadDue(providerUsageState()[providerId], misses.get(providerId) ?? 0)) continue
      reading.add(providerId)
      void refreshProviderUsage(bridge, providerId).then(entry => {
        reading.delete(providerId)
        if (!entry || (entry.error === undefined && hasFigures(entry))) misses.delete(providerId)
        else misses.set(providerId, (misses.get(providerId) ?? 0) + 1)
      })
    }
  }
  const timer = setInterval(() => {
    // Also for a host that came after the last change, and a window that has reset since.
    update()
    readMissing()
  }, TRAY_USAGE_CHECK_MS)

  let settling: ReturnType<typeof setTimeout> | undefined
  const followProviders = () => {
    update()
    clearTimeout(settling)
    settling = setTimeout(readMissing, TRAY_USAGE_SETTLE_MS)
  }

  const stops = [
    onProviderUsageChanged(update),
    onRuntimeProviderConfigsChanged(followProviders),
    onProviderRegistryChanged(followProviders),
    onHostProviderNamesChanged(update),
    () => clearInterval(timer),
    () => clearTimeout(settling),
  ]
  return () => stops.forEach(stop => stop())
}
