/**
 * The desktop top bar's remote-access inputs (F-24): the connected-device
 * count and the connect button's link source. Read from the page's shared
 * `remote/state` store, and only by a connection that may read the topic at
 * all (the desktop, a manager). Both are empty unless the Remote access
 * settings section is one this connection may open (the control's settings
 * entry leads there, and must not land anywhere else), and while remote access
 * is off the source is given only to a connection that may switch it on.
 */
import * as React from 'react'

import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import { isSettingsSectionVisible } from '../settings/settingsNav'
import type { RemoteConnectSource } from '../topbar/RemoteConnectButton'
import type { CapabilityQuery } from '../useCan'
import { useRemoteAccessView } from './remoteAccessView'

export function useTopbarRemoteAccess(
  runtimeConnection: (() => Promise<RuntimeConnection>) | undefined,
  capabilities: CapabilityQuery,
  remoteClient: boolean,
): { remoteDeviceCount: number; remoteConnect: RemoteConnectSource | undefined } {
  const { view, connection } = useRemoteAccessView(
    runtimeConnection,
    capabilities.can('remote', 'pairList'),
  )
  const canSetAccess = capabilities.can('remote', 'setAccess')
  const canOpenLink = capabilities.can('remote', 'openShareLink')
  const canOpenApp =
    capabilities.can('remote', 'appBrowsers') && capabilities.can('remote', 'openShareLinkApp')
  const sectionVisible =
    !!view &&
    isSettingsSectionVisible(
      'remoteAccess',
      capabilities,
      view.access.supported === true,
      undefined,
      remoteClient,
    )
  const enabled = !!view?.access.enabled
  const reachable = sectionVisible && (enabled || canSetAccess)
  // The live pairing's id: a new one (Regenerate) re-reads the link.
  const pairingKey =
    view?.pairings.find(p => !p.revoked && p.expiresAt > Date.now())?.pairId ?? null
  const remoteConnect = React.useMemo(
    () =>
      reachable && view && connection
        ? { access: view.access, pairingKey, connection, canSetAccess, canOpenLink, canOpenApp }
        : undefined,
    [reachable, view, connection, pairingKey, canSetAccess, canOpenLink, canOpenApp],
  )
  return { remoteDeviceCount: reachable && enabled && view ? view.access.clients : 0, remoteConnect }
}
