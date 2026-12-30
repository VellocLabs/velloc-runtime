import { vi } from 'vitest'
import type { NexusSettingsBridge } from '../../browser/webview/nexusSettingsBridge'
import type { BrowserBridgeRequest } from '../../browser/bridge/protocol/core'
import type { ProvidersBridgeActionMap } from '../../browser/bridge/protocol'
import { __resetWebUiBridgeRegistryForTests, getWebUiBridgeHandler, type WebUiBridgeContext } from '../../browser/worker/webUiBridge'
import {
  __resetBuiltinWebUiBridgeHandlersForTests,
  initBuiltinWebUiBridgeHandlers,
} from '../../browser/worker/webUiBridge/initBuiltinHandlers'
import { resetRuntimeProviders, setRuntimeProviderConfigs } from '../../models/drivers/runtimeProviders'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../../settings/settingsStore'
import type { NexusProviderConfig } from '../../settings/settingsTypes'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'
import { mergingHost, opened } from './mergingHost'

export const HOME = '/home/test'
export const SETTINGS = `${HOME}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`

type Actions = ProvidersBridgeActionMap

/** The registered `providers` handler over a settings file in memory and a host that merges what it is given. */
export async function providersRig(
  stored: Record<string, NexusProviderConfig>,
  answer: Parameters<typeof mergingHost>[0],
) {
  __resetWebUiBridgeRegistryForTests()
  __resetBuiltinWebUiBridgeHandlersForTests()
  wipeSettingsMemos()
  resetRuntimeProviders()
  initBuiltinWebUiBridgeHandlers()
  const files = new Map([[SETTINGS, JSON.stringify({ version: 1, providers: { configs: stored } })]])
  let onWrite: (path: string, text: string) => void = () => {}
  const fs = {
    readFile: async (path: string) => {
      const text = files.get(path)
      if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
      return text
    },
    writeFile: async (path: string, data: string | Uint8Array) => {
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
      onWrite(path, text)
      files.set(path, text)
    },
    rm: async (path: string) => { files.delete(path) },
    mkdir: async () => {},
  } as unknown as RuntimeFs
  const host = mergingHost(answer)
  await host.publish(stored)
  setRuntimeProviderConfigs(stored)
  const listeners = new Set<(envelope: unknown) => void>()
  const events: unknown[] = []
  const ctx: WebUiBridgeContext = {
    homeDir: HOME,
    fs,
    directBridge: host.transport,
    broadcastEvent: vi.fn((route: unknown, payload: unknown) => {
      events.push({ route, payload })
      for (const listener of [...listeners]) listener({ route, payload })
    }),
  }
  const request = async <A extends keyof Actions>(action: A, payload: Actions[A]['payload']): Promise<Actions[A]['result']> => {
    const response = await getWebUiBridgeHandler('providers')!(
      { id: 'r', route: { namespace: 'nexus', capability: 'providers', action }, payload } as unknown as BrowserBridgeRequest,
      ctx,
    )
    if (!response.ok) throw new Error(response.error.message)
    return response.result as Actions[A]['result']
  }
  return {
    host, files, fs, events, request,
    stored: () => (JSON.parse(files.get(SETTINGS)!).providers?.configs ?? {}) as Record<string, NexusProviderConfig>,
    beforeWrite: (hook: typeof onWrite) => { onWrite = hook },
    bridge: {
      request: (route: { capability: string; action: keyof Actions }, payload: never) =>
        route.capability === 'providers' ? request(route.action, payload) : Promise.resolve({}),
      subscribeEvents: (listener: (envelope: unknown) => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    } as unknown as NexusSettingsBridge,
  }
}

/** Key, address and marker of an entry as one text. */
export const unitOf = (entry: NexusProviderConfig | undefined) =>
  `${opened(entry?.apiKey) ?? 'no key'} at ${entry?.baseUrl || 'the vendor'}, ${entry?.trust ?? 'unmarked'}`
