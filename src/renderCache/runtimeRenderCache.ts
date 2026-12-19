/**
 * The realm's render-cache purge policy (P-3): installed once a host port with
 * the `appInfo.purgeRenderCaches` primitive is attached, read by the runtime
 * hub's capability through `currentRenderCachePolicy`. No policy: the topic
 * says `available: false` and `renderCache.purgeNow` answers `host_unavailable`.
 */
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import { createNativePrimitives } from '../browser/bridge/nativePrimitives'
import type { BrowserHostManifest } from '../browser/bridge/protocol/manifest'
import {
  RENDER_CACHE_PURGE_LEVEL,
  RenderCachePolicy,
  type RenderCachePolicyDeps,
} from './RenderCachePolicy'
import { createRealmHolder } from '../utils/realmHolder'

export const RENDER_CACHE_PRIMITIVE = 'appInfo.purgeRenderCaches'
/** Listed by a host that honours the purge's `trimWorkingSet` input. */
export const RENDER_CACHE_TRIM_PRIMITIVE = 'appInfo.purgeRenderCaches.trimWorkingSet'
/** Listed by a host that honours the purge's `onlyWhenAppInactive` input. */
export const RENDER_CACHE_APP_INACTIVE_PRIMITIVE = 'appInfo.purgeRenderCaches.onlyWhenAppInactive'
const APP_ACTIVE_EVENT_CAPABILITY = 'appInfo'
const APP_ACTIVE_EVENT_ACTION = 'onAppActiveChanged'
/** Listed by a host that pushes `appInfo.onAppActiveChanged` `{ active }`. */
export const RENDER_CACHE_APP_ACTIVE_EVENT_PRIMITIVE = `${APP_ACTIVE_EVENT_CAPABILITY}.${APP_ACTIVE_EVENT_ACTION}`
/** Listed only by a test build started with the purge test switch: no startup grace. */
export const RENDER_CACHE_FOR_TESTING_PRIMITIVE = 'appInfo.purgeRenderCaches.forTesting'

/** Whether `route` is the host's `appInfo.onAppActiveChanged` foreground report. */
export function isRenderCacheAppActiveEvent(route: { capability: string; action: unknown }): boolean {
  return route.capability === APP_ACTIVE_EVENT_CAPABILITY && route.action === APP_ACTIVE_EVENT_ACTION
}

const holder = createRealmHolder<RenderCachePolicy>('render-cache', {
  onReplace: previous => previous.dispose(),
})

/** The host port whose foreground events reach the policy, and how to stop them. */
let appActiveSource: { transport: BrowserBridgeTransport; stop: () => void } | null = null

/** Feeds the host's foreground reports on `transport` to the current policy; one port at a time. */
function followAppActive(transport: BrowserBridgeTransport | null, listed: boolean): void {
  const wanted = listed ? transport : null
  if ((appActiveSource?.transport ?? null) === wanted) return
  appActiveSource?.stop()
  appActiveSource = null
  if (!wanted?.subscribeEvents) return
  const stop = wanted.subscribeEvents(event => {
    if (!isRenderCacheAppActiveEvent(event.route)) return
    const active = (event.payload as { active?: unknown } | null)?.active
    if (typeof active === 'boolean') holder.get()?.noteAppActive(active)
  })
  appActiveSource = { transport: wanted, stop }
}

/** Set (or, with `null`, clear) the policy; listeners hear of the change. */
export function configureRenderCachePolicy(next: RenderCachePolicy | null): void {
  holder.set(next)
}

export function currentRenderCachePolicy(): RenderCachePolicy | null {
  return holder.get()
}

export function onRenderCachePolicyChanged(listener: () => void): () => void {
  return holder.onChanged(listener)
}

export type RuntimeRenderCacheDeps = Pick<
  RenderCachePolicyDeps,
  'isAnyBusy' | 'idlePurgeEnabled' | 'releaseIdleCaches' | 'startupGraceMs' | 'minIntervalMs' | 'inactiveSettleMs'
> & {
  /** Read per purge, so a replaced port is used. */
  transport(): BrowserBridgeTransport | null
  manifest(): Pick<BrowserHostManifest, 'capabilities' | 'primitives'> | null
  createRequestId(): string
}

/**
 * Starts the policy unless one runs; returns why it did not start, or null.
 * Safe to call on every port attach.
 */
export function installRuntimeRenderCache(deps: RuntimeRenderCacheDeps): string | null {
  const manifest = deps.manifest()
  followAppActive(
    deps.transport(),
    manifest?.primitives?.includes(RENDER_CACHE_APP_ACTIVE_EVENT_PRIMITIVE) === true,
  )
  if (holder.get()) return null
  if (!manifest?.primitives?.includes(RENDER_CACHE_PRIMITIVE)) return 'host_unsupported'
  if (!deps.transport()) return 'no_transport'
  const next = new RenderCachePolicy({
    isAnyBusy: deps.isAnyBusy,
    releaseIdleCaches: deps.releaseIdleCaches,
    idlePurgeEnabled: deps.idlePurgeEnabled,
    startupGraceMs: manifest.primitives.includes(RENDER_CACHE_FOR_TESTING_PRIMITIVE) ? 0 : deps.startupGraceMs,
    minIntervalMs: deps.minIntervalMs,
    inactiveSettleMs: deps.inactiveSettleMs,
    purge: async (targets, options) => {
      const transport = deps.transport()
      if (!transport) throw new Error('render cache purge: no host port')
      const manifest = deps.manifest()
      const primitives = createNativePrimitives({
        transport,
        createRequestId: deps.createRequestId,
        manifest: manifest ?? undefined,
      })
      const listed = (primitive: string) => manifest?.primitives?.includes(primitive) === true
      const trim = options.trimWorkingSet && listed(RENDER_CACHE_TRIM_PRIMITIVE)
      const onlyWhenAppInactive = options.onlyWhenAppInactive && listed(RENDER_CACHE_APP_INACTIVE_PRIMITIVE)
      return primitives.appInfo.purgeRenderCaches({
        targets: [...targets],
        level: RENDER_CACHE_PURGE_LEVEL,
        ...(trim ? { trimWorkingSet: true } : {}),
        ...(onlyWhenAppInactive ? { onlyWhenAppInactive: true } : {}),
      })
    },
  })
  configureRenderCachePolicy(next)
  next.start()
  return null
}
