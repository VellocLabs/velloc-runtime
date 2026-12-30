/**
 * Contract: removes the settings entries of the providers that were shared with
 * a key of this computer which can never be used again (F-47). Nothing else
 * could show or remove them. What is in the key's folder stays.
 */
import { removeSharedProviderEntry, runtimeProviderConfigs } from '../../models/drivers/runtimeProviders'
import type { RuntimeContext } from '../runtimeHub/types'
import { SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE, SharedProviderStore } from './consumer/sharedProviders'
import { stateFilesOver } from './stateFiles'

export async function removeEntriesOfKey(context: () => RuntimeContext, keyId: string): Promise<void> {
  const store = await SharedProviderStore.open(stateFilesOver(context, keyId, SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE))
  for (const { id } of store.all()) {
    if (runtimeProviderConfigs()[id]?.source === 'shared') await removeSharedProviderEntry(id)
  }
}
