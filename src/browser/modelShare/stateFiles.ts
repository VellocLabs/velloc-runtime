/**
 * Contract: one state file of model sharing (F-47) in the folder of the key it
 * belongs to, under the user's own, read and written through the host.
 * `context` is read per call: its host can be replaced.
 */
import { RUNTIME_DIR_NAME } from '../../branding/runtimeDir'
import { joinRuntimePath } from '../../utils/runtimePaths'
import { callHostFs, hostOf, resolveHostHome } from '../runtimeHub/hostFs'
import type { RuntimeContext } from '../runtimeHub/types'
import type { SharingProblem } from './modelSharingState'

/** A SHA-256 in base64url. */
const KEY_ID = /^[A-Za-z0-9_-]{43}$/

export type StateFiles = {
  /** The stored bytes, or null when there is no file. Rejects when that cannot be told. */
  read(): Promise<Uint8Array | null>
  /** Leaves the whole of the old file or the whole of the new one, whatever happens meanwhile. */
  write(bytes: Uint8Array): Promise<void>
  /** Keeps a copy of a file that could not be read, before it is written over; every copy under a name of its own. */
  setAside(bytes: Uint8Array): Promise<void>
}

/** What is stored is there and cannot be understood. */
export class UnusableStateError extends Error {
  readonly code = 'state_unreadable' satisfies SharingProblem
  constructor() {
    super('the stored state of model sharing cannot be read')
  }
}

/** Holds one folder for each key, named by the key's id. */
export const KEY_FOLDERS = 'keys'

/** The keys that have a folder, also those that are not in use or were given up. */
export async function keyIdsWithFolder(context: () => RuntimeContext): Promise<string[]> {
  const path = joinRuntimePath(await resolveHostHome(context()), RUNTIME_DIR_NAME, KEY_FOLDERS)
  if (!(await callHostFs<boolean>(hostOf(context()), 'exists', { path }))) return []
  const folders = await callHostFs<{ name?: unknown }[]>(hostOf(context()), 'readdir', { path })
  return folders.map(({ name }) => name).filter((name): name is string => typeof name === 'string' && KEY_ID.test(name))
}

/** `keyId`: whose folder. `unreadableName`: what the copies' names begin with. */
export function stateFilesOver(context: () => RuntimeContext, keyId: string, name: string, unreadableName: string): StateFiles {
  // Security: the id becomes part of a path.
  if (!KEY_ID.test(keyId)) throw new Error('not the id of a key')
  const dirOf = async (): Promise<string> =>
    joinRuntimePath(await resolveHostHome(context()), RUNTIME_DIR_NAME, KEY_FOLDERS, keyId)
  const write = async (file: string, content: Uint8Array): Promise<void> => {
    const dir = await dirOf()
    const host = hostOf(context())
    if (!(await callHostFs<boolean>(host, 'exists', { path: dir }))) await callHostFs(host, 'mkdir', { path: dir })
    await callHostFs(host, 'writeFile', { path: joinRuntimePath(dir, file), content, atomic: true })
  }
  return {
    async read() {
      const path = joinRuntimePath(await dirOf(), name)
      const host = hostOf(context())
      if (!(await callHostFs<boolean>(host, 'exists', { path }))) return null
      return callHostFs<Uint8Array>(host, 'readFile', { path })
    },
    write: bytes => write(name, bytes),
    setAside: bytes => write(`${unreadableName}-${Date.now()}.json`, bytes),
  }
}
