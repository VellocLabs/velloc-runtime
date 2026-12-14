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
  BridgeWorkspaceReadiness,
} from '../browser/bridge/protocol/confinement'
import type { BrowserBridgeTransport } from '../browser/bridge/protocol/core'
import type { BrowserHostManifest } from '../browser/bridge/protocol/manifest'
import { layerFilePath, readLayerFresh, SettingsUnreadableError, updateSectionInSource } from '../settings/settingsStore'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import {
  DEFAULT_CONFINEMENT_OPTIONS,
  DEFAULT_CONFINEMENT_SHAPE,
  isConfinementOption,
  isConfinementShape,
  type ConfinementChoice,
  type ConfinementRequest,
} from './confinementShape'
import { configureShellSandboxService, currentShellSandboxService } from './shellSandboxHolder'
import { ShellSandboxService, type DeclinedRoot, type ShellSandboxHost } from './ShellSandboxService'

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

/**
 * The shape and options: `shellSandbox.shape` and `shellSandbox.options` of
 * the user settings file, and of no other layer. The runtime's default
 * where the file names none; an empty `options` list is no options. An
 * unknown id is dropped.
 */
export async function readShellSandboxChoice(homeDir: string, fs: RuntimeFs): Promise<ConfinementChoice> {
  const { settings } = await readLayerFresh('userSettings', { homeDir }, fs)
  const section = settings.shellSandbox
  return {
    shape: isConfinementShape(section?.shape) ? section.shape : DEFAULT_CONFINEMENT_SHAPE,
    options: Array.isArray(section?.options) ? section.options.filter(isConfinementOption) : [...DEFAULT_CONFINEMENT_OPTIONS],
  }
}

/**
 * The declined project roots: `shellSandbox.declined` of the user settings
 * file (R56a). Rejects when the file exists but could not be read, parsed or
 * understood; a missing file has none.
 */
export async function readShellSandboxDeclined(homeDir: string, fs: RuntimeFs): Promise<DeclinedRoot[]> {
  const { settings, unread } = await readLayerFresh('userSettings', { homeDir }, fs)
  if (unread) throw new SettingsUnreadableError(layerFilePath('userSettings', { homeDir }))
  return (settings.shellSandbox?.declined ?? []).map(entry => ({ root: entry.root, by: entry.by }))
}

/** Replaces `shellSandbox.declined` of the user settings file; an empty list removes the field. */
export async function writeShellSandboxDeclined(homeDir: string, fs: RuntimeFs, roots: DeclinedRoot[]): Promise<void> {
  await updateSectionInSource('userSettings', { homeDir }, fs, 'shellSandbox', previous => {
    const { declined: _held, ...rest } = previous ?? {}
    if (roots.length > 0) return { ...rest, declined: roots.map(entry => ({ root: entry.root, by: entry.by })) }
    return previous?.declined === undefined ? previous : rest
  })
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
    asked: ConfinementRequest = {},
  ): Promise<BridgeWorkspacePrepareResult> => {
    const id = deps.createRequestId()
    const unsubscribe = deps.transport()?.subscribeEvents?.(event => {
      if (event.route.capability !== 'confinement' || event.route.action !== 'onWorkspaceProgress') return
      const progress = event.payload as BridgeWorkspaceProgress | null
      if (progress?.request_id === id) onProgress(progress)
    })
    try {
      // Shape and options go only where the service names them: to a host that lists shapes.
      return await request<BridgeWorkspacePrepareResult>(action, { root, ...shapePayload(asked) }, id)
    } finally {
      unsubscribe?.()
    }
  }
  return {
    backend: () => request<BridgeConfinementBackend>('backend', {}),
    readiness: (root, asked = {}) =>
      request<BridgeWorkspaceReadiness>('readiness', { root, ...(asked.shape ? { shape: asked.shape } : {}) }),
    prepare: (root, onProgress, asked) => withProgress('prepare', root, onProgress, asked),
    revoke: (root, onProgress) => withProgress('revoke', root, onProgress),
    cancelPrepare: root => request('cancelPrepare', { root }),
  }
}

function shapePayload(request: ConfinementRequest): Record<string, unknown> {
  if (!request.shape) return {}
  return { shape: request.shape, ...(request.options ? { options: [...request.options] } : {}) }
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
    readChoice: async () => readShellSandboxChoice(home(), deps.fs()),
    writeChoice: async choice => {
      await updateSectionInSource('userSettings', { homeDir: home() }, deps.fs(), 'shellSandbox', previous => ({
        ...previous,
        shape: choice.shape,
        options: [...choice.options],
      }))
    },
    readDeclined: async () => readShellSandboxDeclined(home(), deps.fs()),
    writeDeclined: async roots => writeShellSandboxDeclined(home(), deps.fs(), roots),
  })
  configureShellSandboxService(service)
  void service.load()
  return service
}
