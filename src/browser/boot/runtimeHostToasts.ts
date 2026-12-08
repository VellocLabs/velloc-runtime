/**
 * Desktop toasts for the `notifications` topic, raised by the runtime host page:
 * the one desktop page that lives as long as the runtime, so a closed window's
 * destroyed page misses none. While it serves, it holds a lock and window pages
 * leave the toast to it. (P-2)
 */
import { DirectPortBridgeTransport } from '../bridge/DirectPortBridgeTransport'
import { setHostE2eTestSurfaces } from '../bridge/e2eTestSurfaces'
import { installBridgeTracerIfEnabled } from '../bridge/tracer'
import { subscribeRuntimeNotifications } from '../runtimeClient/notificationsChannel'
import { connectRuntime, type RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import {
  attachRuntimePort,
  installPortDisconnectOnUnload,
  resolveRuntimeClientId,
} from '../runtimeClient/sharedWorkerConnection'
import { NOTIFICATIONS_TOPIC, SYS_PING_ROUTE, type RuntimeNotification } from '../runtimeProtocol'
import { createMessagePortTransport } from '../runtimeTransport'
import { localizeRuntimeNotification } from '../webview/i18n/modNotification'
import {
  createTranslate,
  ensureCatalog,
  readLocaleAssetMap,
  resolveLocale,
  resolveLocaleAssetUrl,
} from '../webview/i18n/translate'
import { showHostNotification } from '../webview/nexusBridgeActions'

export const DESKTOP_TOASTS_LOCK = 'velloc-desktop-toasts'

/**
 * Whether a runtime host page raises the desktop's toasts. A request still
 * waiting for its grant counts: it is made only once the page is subscribed.
 */
export async function desktopToastsServed(
  locks: Pick<LockManager, 'query'> | undefined = globalThis.navigator?.locks,
): Promise<boolean> {
  if (!locks) return false
  try {
    const { held, pending } = await locks.query()
    return [...(held ?? []), ...(pending ?? [])].some(lock => lock.name === DESKTOP_TOASTS_LOCK)
  } catch {
    return false
  }
}

/** Subscribe, hand each notification to `show`, and say that toasts are served. */
export function serveDesktopToasts(deps: {
  connection: () => Promise<RuntimeConnection>
  show: (notification: RuntimeNotification) => void
  locks?: Pick<LockManager, 'request'>
}): void {
  const locks = deps.locks ?? globalThis.navigator?.locks
  subscribeRuntimeNotifications({
    connection: deps.connection,
    show: deps.show,
    // The runtime answers one port's requests in order: once the ping is
    // answered the topic is held, so window pages may step back without a
    // toast falling between the two. Held until the page is destroyed.
    onSubscribed: connection => {
      void connection
        .request(SYS_PING_ROUTE, { t: Date.now() })
        .then(() => locks?.request(DESKTOP_TOASTS_LOCK, { mode: 'shared' }, () => new Promise<never>(() => {})))
        .catch(error => console.warn('[toasts] serving desktop toasts failed:', error))
    },
  })
}

/** A mod's state line is data until a client words it (F-25). */
async function worded(notification: RuntimeNotification): Promise<RuntimeNotification> {
  if (!notification.mod) return notification
  const locale = resolveLocale(globalThis.navigator?.language)
  const url = resolveLocaleAssetUrl(locale, readLocaleAssetMap())
  if (url) await ensureCatalog(locale, url).catch(() => {})
  return localizeRuntimeNotification(notification, createTranslate(locale))
}

/**
 * The runtime host page's toast client.
 *
 * Security: its runtime port is capped to `observe` on the notifications topic;
 * the toast itself goes over the page's own host port.
 */
export function startRuntimeHostToasts(workerPort: MessagePort, hostPort: MessagePort, e2eTestSurfaces = false): void {
  installPortDisconnectOnUnload(workerPort)
  const host = new DirectPortBridgeTransport({ port: hostPort })
  setHostE2eTestSurfaces(e2eTestSurfaces)
  installBridgeTracerIfEnabled({ direct: host })
  serveDesktopToasts({
    connection: () =>
      connectRuntime({
        transport: createMessagePortTransport(
          attachRuntimePort(workerPort, {
            homeDir: '',
            delegate: { scope: 'observe', topics: [NOTIFICATIONS_TOPIC] },
          }),
        ),
        client: { clientId: resolveRuntimeClientId(), kind: 'desktop-shell' },
        requestTimeoutMs: 0,
      }),
    show: published =>
      void worded(published).then(({ message, title, notificationType }) =>
        showHostNotification(host, {
          message,
          ...(title !== undefined ? { title } : {}),
          notificationType,
        }),
      ),
  })
}
