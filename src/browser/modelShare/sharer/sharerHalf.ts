/**
 * Contract: the sharer's half of model sharing (F-47), loaded on demand by
 * `modelShareGate.ts` and by nothing else. Reads this sharer's stored state
 * and starts its hub.
 */
import { RUNTIME_DIR_NAME } from '../../../branding/runtimeDir'
import { joinRuntimePath } from '../../../utils/runtimePaths'
import { callHostFs, hostOf, resolveHostHome } from '../../runtimeHub/hostFs'
import type { RuntimeContext } from '../../runtimeHub/types'
import { ShareStore, type ShareFiles } from './shareStore'
import { createSharingHub, type SharingHub, type SharingHubDeps } from './sharingHub'

export const MODEL_SHARING_FILE = 'model-sharing.json'
/** Where a file that could not be read is kept. */
export const MODEL_SHARING_UNREADABLE_FILE = 'model-sharing.unreadable.json'

/** The stored state under the user's own folder. `context` is read per call: its host can be replaced. */
export function shareFilesOver(context: () => RuntimeContext): ShareFiles {
  const dirOf = async (): Promise<string> => joinRuntimePath(await resolveHostHome(context()), RUNTIME_DIR_NAME)
  const write = async (name: string, content: Uint8Array): Promise<void> => {
    const dir = await dirOf()
    const host = hostOf(context())
    if (!(await callHostFs<boolean>(host, 'exists', { path: dir }))) await callHostFs(host, 'mkdir', { path: dir })
    await callHostFs(host, 'writeFile', { path: joinRuntimePath(dir, name), content })
  }
  return {
    async read() {
      const path = joinRuntimePath(await dirOf(), MODEL_SHARING_FILE)
      const host = hostOf(context())
      if (!(await callHostFs<boolean>(host, 'exists', { path }))) return null
      return callHostFs<Uint8Array>(host, 'readFile', { path })
    },
    write: bytes => write(MODEL_SHARING_FILE, bytes),
    setAside: bytes => write(MODEL_SHARING_UNREADABLE_FILE, bytes),
  }
}

export async function startSharerHalf(
  context: () => RuntimeContext,
  deps: Omit<SharingHubDeps, 'store'>,
): Promise<SharingHub> {
  return createSharingHub({ ...deps, store: await ShareStore.open(shareFilesOver(context)) })
}
