/**
 * Contract: removes the file an earlier version kept what a person shares in
 * (F-47), from the folder of every key. Nothing reads it any more, and it holds
 * the details of people and secrets in clear. Runs with each new host, never
 * rejects, and leaves what cannot be removed for the next time.
 */
import { RUNTIME_DIR_NAME } from '../../branding/runtimeDir'
import { joinRuntimePath } from '../../utils/runtimePaths'
import { callHostFs, hostOf, resolveHostHome } from '../runtimeHub/hostFs'
import type { RuntimeContext } from '../runtimeHub/types'
import { KEY_FOLDERS, keyIdsWithFolder } from './stateFiles'

/**
 * The file, the temporary one of the host's second way to write it, and the copies of one that could not be read. The
 * temporary file of its first way has a random name, which does not tell whose it is, and stays.
 */
const OLD_FILE = /^model-sharing(?:\.json|\.json\.tmp|\.unreadable-\d+\.json)$/

export async function dropOldShareState(context: () => RuntimeContext, log: (message: string) => void = () => {}): Promise<void> {
  const left = (error: unknown): void => log(`[modelShare] removing an earlier version's file failed: ${String(error)}`)
  try {
    const home = await resolveHostHome(context())
    for (const keyId of await keyIdsWithFolder(context)) {
      const dir = joinRuntimePath(home, RUNTIME_DIR_NAME, KEY_FOLDERS, keyId)
      try {
        for (const { name } of await callHostFs<{ name?: unknown }[]>(hostOf(context()), 'readdir', { path: dir })) {
          if (typeof name !== 'string' || !OLD_FILE.test(name)) continue
          await callHostFs(hostOf(context()), 'rm', { path: joinRuntimePath(dir, name), force: true }).catch(left)
        }
      } catch (error) {
        left(error)
      }
    }
  } catch (error) {
    left(error)
  }
}
