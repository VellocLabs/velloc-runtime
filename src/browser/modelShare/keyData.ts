/** Contract: what is shared with a key of this computer, read from its files, and what is deleted with one that can never be used again (F-47, F-48). */
import { RUNTIME_DIR_NAME } from '../../branding/runtimeDir'
import { removeSharedProviderEntry, runtimeProviderConfigs } from '../../models/drivers/runtimeProviders'
import { joinRuntimePath } from '../../utils/runtimePaths'
import { callHostFs, hostOf, resolveHostHome } from '../runtimeHub/hostFs'
import type { RuntimeContext } from '../runtimeHub/types'
import { SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE, SharedProviderStore } from './consumer/sharedProviders'
import { KEY_FOLDERS, stateFilesOver } from './stateFiles'

/** Whether anyone shares models with the owner of the key, or, with `isSharing`, they with others. */
export async function keyHasShares(context: () => RuntimeContext, keyId: string, isSharing: boolean): Promise<boolean> {
  const others = await SharedProviderStore.open(stateFilesOver(context, keyId, SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE))
  if (others.all().some(({ id }) => runtimeProviderConfigs()[id]?.source === 'shared')) return true
  if (!isSharing) return false
  // Large, and loaded anyway where sharing is on.
  const [{ shareFilesOver }, { readShareState }] = await Promise.all([import('./sharer/sharerHalf'), import('./sharer/shareState')])
  const bytes = await shareFilesOver(context)(keyId).read()
  if (!bytes) return false
  const now = Date.now() / 1000
  return readShareState(JSON.parse(new TextDecoder().decode(bytes)))?.invites
    .some(({ rules, sharingEnds }) => rules !== null && (sharingEnds === 0 || sharingEnds >= now)) === true
}

/** The settings entries of the providers that were shared with it, which nothing else could show or remove. */
export async function removeEntriesOfKey(context: () => RuntimeContext, keyId: string): Promise<void> {
  const store = await SharedProviderStore.open(stateFilesOver(context, keyId, SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE))
  for (const { id } of store.all()) {
    if (runtimeProviderConfigs()[id]?.source === 'shared') await removeSharedProviderEntry(id)
  }
}

/** The halves of this key, in every profile, save once more when it is not in use any more. */
const LAST_WRITES_MS = 6_000

/** Its folder too, also when the entries stay: nothing reads it again. Rejects with what failed last. */
export async function dropKeyData(context: () => RuntimeContext, keyId: string, waitMs = LAST_WRITES_MS): Promise<void> {
  // Security: the id becomes part of the path that is deleted; this rejects anything else.
  stateFilesOver(context, keyId, SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE)
  const isDone = await removeEntriesOfKey(context, keyId).then(() => true, () => false)
  const path = joinRuntimePath(await resolveHostHome(context()), RUNTIME_DIR_NAME, KEY_FOLDERS, keyId)
  const remove = () => callHostFs(hostOf(context()), 'rm', { path, recursive: true, force: true })
  // At once, since nothing would do it after a stop, and once more after the last writes. The folder tells which entries they are.
  if (isDone) await remove().catch(() => undefined)
  await new Promise(resolve => setTimeout(resolve, waitMs))
  try {
    if (!isDone) await removeEntriesOfKey(context, keyId)
  } finally {
    await remove()
  }
}
