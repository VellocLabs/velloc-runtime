import type { BrowserBridgeCapability, BrowserBridgeRequest } from './browserBridgeProtocol'

/**
 * Capabilities the SharedWorker routes over the host's DIRECT bridge port; mirrors
 * the C++ guest port's `RegisterCapability(...)` list. The runtime makes ALL its
 * own host calls here, never through a client; a missing one fails at the router.
 */
export const NEXUS_DIRECT_BRIDGE_CAPABILITIES: ReadonlySet<BrowserBridgeCapability> =
  new Set<BrowserBridgeCapability>([
    'browser',
    'files',
    'exec',
    'confinement',
    'fs',
    'model',
    'network',
    'search',
    'session',
    'shell',
    'sqlite',
    'ui',
    'systemPrefs',
    'appInfo',
    'appearance',
    'browserTools',
    'providerAuth',
    // The desktop's embedded-relay status + configure. The runtime
    // gates its getStatus call on the manifest advertisement.
    'remoteAccess',
    // Native primitives (P-3): origin-bound secrets and
    // persisted alarms. Both manifest-gated by their callers.
    'secrets',
    'alarms',
    // This computer's key (F-47); manifest-gated, the runtime's own calls only.
    'deviceKey',
    // Single-web windows (F-29); manifest-gated by its caller.
    'webWindow',
    // Script channels to those windows or to this window's tabs (F-29);
    // manifest-gated by its caller.
    'pageScript',
    // Tab pictures for a paired device (F-24); manifest-gated by its caller.
    'browserView',
  ])

/** What `appInfo` hands out or is told for this person's sharing (F-47) and account (F-48). */
const RUNTIME_ONLY_APP_INFO: ReadonlySet<string> = new Set([
  'takeAccountLink', 'takeShareInvite', 'getDeviceCode', 'setSharedModelUsers', 'setServingSharedModels',
])

/**
 * Security: served on the direct port to the runtime's own calls and never to a
 * session's request, which the host cannot tell apart on that port. Whoever can
 * call `deviceKey.sign` is this computer (F-47); the `account:` secrets are the
 * sign-in (F-48).
 */
export function isRuntimeOnlyRequest({ route, payload }: Pick<BrowserBridgeRequest, 'route' | 'payload'>): boolean {
  const sent = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>
  switch (route.capability) {
    case 'deviceKey': return true
    case 'secrets': return sent.namespace === 'account' || (typeof sent.name === 'string' && sent.name.startsWith('account:'))
    case 'network': return sent.accountSecrets !== undefined
    case 'appInfo': return RUNTIME_ONLY_APP_INFO.has(route.action)
    default: return false
  }
}
