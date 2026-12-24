/**
 * Builds and starts the realm's update service when this runtime may update
 * the client (F-30): served from an official channel origin, on a Windows
 * host that serves every primitive the service uses. On a Linux host the
 * service only tells of a new version.
 */
import { currentUpdateChannel } from '../branding/updateChannels'
import type { BrowserHostManifest } from '../browser/bridge/protocol/manifest'
import type { BrowserBridgeTransport } from '../browser/bridge/protocol/core'
import { configureAppUpdateService, currentAppUpdateService } from './appUpdateHolder'
import { AppUpdateService } from './AppUpdateService'
import { APP_UPDATE_PRIMITIVES, UPDATE_NOTICE_PRIMITIVES, createBridgeAppUpdateHost } from './bridgeAppUpdateHost'
import { LINUX_UPDATE_MANIFEST_URLS, UPDATE_MANIFEST_URLS } from './updateManifest'
import { UpdateNoticeService } from './UpdateNoticeService'
import { createBridgeRoute } from '../browser/bridge/browserBridgeProtocol'

export type RuntimeAppUpdateDeps = {
  transport: () => BrowserBridgeTransport | null
  manifest: () => Pick<BrowserHostManifest, 'capabilities' | 'primitives'> | null
  createRequestId: () => string
  /** Default: the realm's origin. */
  channel?: () => 'stable' | 'beta' | null
}

let starting: Promise<string | null> | null = null

/**
 * Why the service was not started, or null when it runs. Calls made while a
 * start is in flight share it, so the realm never holds two services.
 */
export function installRuntimeAppUpdate(deps: RuntimeAppUpdateDeps): Promise<string | null> {
  if (currentAppUpdateService()) return Promise.resolve(null)
  if (!starting) {
    starting = startAppUpdate(deps).finally(() => {
      starting = null
    })
  }
  return starting
}

async function startAppUpdate(deps: RuntimeAppUpdateDeps): Promise<string | null> {
  const channel = (deps.channel ?? currentUpdateChannel)()
  if (!channel) return 'not served from an official channel'
  const primitives = deps.manifest()?.primitives ?? []
  const missing = APP_UPDATE_PRIMITIVES.filter(name => !primitives.includes(name))
  const canNotify = UPDATE_NOTICE_PRIMITIVES.every(name => primitives.includes(name))
  if (missing.length > 0 && !canNotify) return `host lacks ${missing.join(', ')}`
  const transport = deps.transport()
  if (!transport) return 'the host port is not attached'
  const response = (await transport.request({
    id: deps.createRequestId(),
    route: createBridgeRoute('appInfo', 'getVersionInfo'),
    payload: {},
  })) as { ok: boolean; result?: { osName?: string } }
  const osName = (response.ok && response.result?.osName) || ''
  const linux = osName.startsWith('Linux')
  if (!linux && !osName.startsWith('Windows')) return 'not a Windows host'
  if (linux && !canNotify) return 'host lacks what the update notice needs'
  if (!linux && missing.length > 0) return `host lacks ${missing.join(', ')}`

  const host = createBridgeAppUpdateHost(deps)
  const service = linux
    ? new UpdateNoticeService({ host, manifestUrl: LINUX_UPDATE_MANIFEST_URLS[channel] })
    : new AppUpdateService({ host, manifestUrl: UPDATE_MANIFEST_URLS[channel] })
  configureAppUpdateService(service)
  service.start()
  return null
}
