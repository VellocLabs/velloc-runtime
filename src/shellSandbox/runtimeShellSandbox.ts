/**
 * Builds the realm's shell-sandbox service (F-44) over the runtime's host
 * port and the user settings file, and loads it. Every host call the feature
 * makes leaves from here.
 */
import { createBridgeRoute } from '../browser/bridge/browserBridgeProtocol'
import type {
  BridgeConfinementBackend,
  BridgeWorkspacePrepareResult,
  BridgeWorkspaceProgress,
} from '../browser/bridge/protocol/confinement'
import type { BrowserBridgeTransport } from '../browser/bridge/protocol/core'
import type { BrowserHostManifest } from '../browser/bridge/protocol/manifest'
import { readLayerFresh, updateSectionInSource } from '../settings/settingsStore'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { configureShellSandboxService, currentShellSandboxService } from './shellSandboxHolder'
import { ShellSandboxService, type ShellSandboxHost } from './ShellSandboxService'

export type RuntimeShellSandboxDeps = {
  transport: () => BrowserBridgeTransport | null
  manifest: () => Pick<BrowserHostManifest, 'capabilities'> | null
  createRequestId: () => string
  homeDir: () => string | null | undefined
  fs: () => RuntimeFs
}

/**
 * The setting: `shellSandbox.enabled` of the user settings file, and of no
 * other layer. On unless that file says `false`.
 */
export async function readShellSandboxEnabled(homeDir: string, fs: RuntimeFs): Promise<boolean> {
  const { settings } = await readLayerFresh('userSettings', { homeDir }, fs)
  return settings.shellSandbox?.enabled !== false
}

/** The `confinement` capability over the runtime's own host port. */
export function bridgeShellSandboxHost(deps: Pick<RuntimeShellSandboxDeps, 'transport' | 'manifest' | 'createRequestId'>): ShellSandboxHost {
  const request = async <T>(
    action: 'backend' | 'readiness' | 'prepare' | 'revoke' | 'cancelPrepare',
    payload: Record<string, unknown>,
    id = deps.createRequestId(),
  ): Promise<T> => {
    const transport = deps.transport()
    if (!transport) throw new Error('shellSandbox: the host port is not attached')
    if (!deps.manifest()?.capabilities.includes('confinement')) {
      throw new Error('shellSandbox: the host has no confinement capability')
    }
    const response = (await transport.request({
      id,
      route: createBridgeRoute('confinement', action),
      payload: payload as never,
    })) as { ok: true; result: T } | { ok: false; error: { code: string; message: string } }
    if (!response.ok) throw new Error(`${response.error.code}: ${response.error.message}`)
    return response.result
  }
  // Progress events carry the request id of the call they belong to.
  const withProgress = async (
    action: 'prepare' | 'revoke',
    root: string,
    onProgress: (progress: BridgeWorkspaceProgress) => void,
  ): Promise<BridgeWorkspacePrepareResult> => {
    const id = deps.createRequestId()
    const unsubscribe = deps.transport()?.subscribeEvents?.(event => {
      if (event.route.capability !== 'confinement' || event.route.action !== 'onWorkspaceProgress') return
      const progress = event.payload as BridgeWorkspaceProgress | null
      if (progress?.request_id === id) onProgress(progress)
    })
    try {
      return await request<BridgeWorkspacePrepareResult>(action, { root }, id)
    } finally {
      unsubscribe?.()
    }
  }
  return {
    backend: () => request<BridgeConfinementBackend>('backend', {}),
    readiness: root => request<{ prepared: boolean }>('readiness', { root }),
    prepare: (root, onProgress) => withProgress('prepare', root, onProgress),
    revoke: (root, onProgress) => withProgress('revoke', root, onProgress),
    cancelPrepare: root => request('cancelPrepare', { root }),
  }
}

/**
 * Installs the service once per realm; a later call (a new host port, a
 * manifest that arrived late) reloads the one installed.
 */
export function installRuntimeShellSandbox(deps: RuntimeShellSandboxDeps): ShellSandboxService {
  const existing = currentShellSandboxService()
  if (existing) {
    void existing.load()
    return existing
  }
  const home = (): string => {
    const homeDir = deps.homeDir()
    if (!homeDir) throw new Error('shellSandbox: the home directory is not known')
    return homeDir
  }
  const service = new ShellSandboxService({
    host: bridgeShellSandboxHost(deps),
    readEnabled: async () => readShellSandboxEnabled(home(), deps.fs()),
    writeEnabled: async enabled => {
      await updateSectionInSource('userSettings', { homeDir: home() }, deps.fs(), 'shellSandbox', previous => ({
        ...previous,
        enabled,
      }))
    },
  })
  configureShellSandboxService(service)
  void service.load()
  return service
}
