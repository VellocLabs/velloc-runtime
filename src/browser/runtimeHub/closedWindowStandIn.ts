/**
 * What the runtime does for a desktop window that is not connected, so that a
 * closed window's page can be destroyed (P-2): the OS toast the window would
 * have asked the host for.
 */
import { createBridgeRoute } from '../bridge/browserBridgeProtocol'
import type { RuntimeNotification } from '../runtimeProtocol'
import { notificationIsForPanel } from '../runtimeProtocol/notifications'
import type { ConnectionInfo } from './types'

/** This machine's own window page: a full-scope port client, not a delegated one. */
export function isDesktopWindow(info: ConnectionInfo): boolean {
  return info.transport !== 'websocket' && info.scope.mode === 'full' && !info.delegated
}

export type StandInToastDeps = {
  connections: () => readonly ConnectionInfo[]
  /** The host bridge, or null while no port is attached. */
  host: () => { request(route: ReturnType<typeof createBridgeRoute>, payload: object): Promise<unknown> } | null
  defaultPanelId: string
}

/**
 * Ask the host for the toast when no connected desktop window would. A mod
 * state line is composed by a client in the user's language, so none is raised
 * for it here.
 */
export function raiseToastForClosedWindow(notification: RuntimeNotification, deps: StandInToastDeps): void {
  if (notification.mod) return
  const answered = deps
    .connections()
    .some(info => isDesktopWindow(info) && notificationIsForPanel(notification, info.panelId ?? deps.defaultPanelId))
  if (answered) return
  const host = deps.host()
  if (!host) return
  void host
    .request(createBridgeRoute('ui', 'showNotification'), {
      message: notification.message,
      ...(notification.title !== undefined ? { title: notification.title } : {}),
      notificationType: notification.notificationType,
    })
    .catch(error => console.warn('[notifications] the host toast failed:', error))
}
