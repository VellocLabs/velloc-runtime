import type { PluginContributions } from '../../pluginHost'
import { storePluginSecrets } from '../../pluginHost/pluginMcpUserConfig'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'
import type { BrowserHostBridge } from '../bridge/BrowserHostBridge'

/**
 * The plugin settings a session reads at boot and on every plugin reload: each plugin's options, the
 * keys stored for its providers, and the sensitive options stored as secrets.
 */
export function createPluginSettingsReaders({
  settingsHome,
  installedFs,
  hostBridge,
}: {
  settingsHome: () => string
  installedFs: RuntimeFs
  hostBridge: Pick<BrowserHostBridge, 'supportsBridgeCapability' | 'primitives'>
}) {
  // Each plugin's `userConfig` values: settings.json `pluginConfigs`,
  // read once here and again on every plugin reload.
  // Whether the last read found the settings file: only then may storing
  // drop the plugin secrets the load no longer resolves.
  let mcpOptionsFromFile = false
  const readPluginConfigs = async (): Promise<Record<string, { options?: Record<string, unknown> }>> => {
    try {
      const { getPluginConfigsMap, userSettingsReadFromFile } = await import('../../pluginHost/pluginConfigs')
      mcpOptionsFromFile = await userSettingsReadFromFile({ homeDir: settingsHome() }, installedFs)
      return await getPluginConfigsMap({ homeDir: settingsHome() }, installedFs)
    } catch (e) {
      mcpOptionsFromFile = false
      console.warn(`[mods] plugin options skipped: ${e instanceof Error ? e.message : String(e)}`)
      return {}
    }
  }
  // The keys stored for the plugins' own providers (`${provider_key.KEY}`),
  // read alongside the options.
  const readProviderKeys = async (): Promise<import('../../pluginHost/pluginMcpUserConfig').PluginProviderKeysMap> => {
    try {
      const { getPluginProviderKeys } = await import('../../pluginHost/pluginConfigs')
      return await getPluginProviderKeys({ homeDir: settingsHome() }, installedFs)
    } catch (e) {
      console.warn(`[plugins] provider keys skipped: ${e instanceof Error ? e.message : String(e)}`)
      return {}
    }
  }
  // A sensitive option reaches a server as a stored secret: written before
  // the pool launches the servers, and again on every plugin reload. Returns
  // the names whose value changed since this runtime last stored them.
  const storedMcpSecretValues = new Map<string, string>()
  const storeMcpSecrets = async (contributions: PluginContributions): Promise<Set<string>> => {
    const { writes, pluginIds } = contributions.mcpSecrets
    const changed = new Set<string>()
    for (const write of writes) {
      const before = storedMcpSecretValues.get(write.name)
      if (before !== undefined && before !== write.value) changed.add(write.name)
    }
    storedMcpSecretValues.clear()
    for (const write of writes) storedMcpSecretValues.set(write.name, write.value)
    if (!hostBridge.supportsBridgeCapability('secrets')) {
      if (writes.length > 0) console.warn('[plugins] this browser stores no secrets; servers taking a sensitive option will not start')
      return changed
    }
    await storePluginSecrets(writes, pluginIds, hostBridge.primitives.secrets, message => console.warn(message), {
      prune: mcpOptionsFromFile,
    })
    return changed
  }
  return { readPluginConfigs, readProviderKeys, storeMcpSecrets }
}
