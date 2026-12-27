/**
 * Contract: one state file of model sharing (F-47) under the user's own
 * folder, read and written through the host. `context` is read per call: its
 * host can be replaced.
 */
import { RUNTIME_DIR_NAME } from '../../branding/runtimeDir'
import { joinRuntimePath } from '../../utils/runtimePaths'
import { callHostFs, hostOf, resolveHostHome } from '../runtimeHub/hostFs'
import type { RuntimeContext } from '../runtimeHub/types'

export type StateFiles = {
  /** The stored bytes, or null when there is no file. Rejects when that cannot be told. */
  read(): Promise<Uint8Array | null>
  write(bytes: Uint8Array): Promise<void>
  /** Keeps a copy of a file that could not be read, before it is written over. */
  setAside(bytes: Uint8Array): Promise<void>
}

export function stateFilesOver(context: () => RuntimeContext, name: string, unreadableName: string): StateFiles {
  const dirOf = async (): Promise<string> => joinRuntimePath(await resolveHostHome(context()), RUNTIME_DIR_NAME)
  const write = async (file: string, content: Uint8Array): Promise<void> => {
    const dir = await dirOf()
    const host = hostOf(context())
    if (!(await callHostFs<boolean>(host, 'exists', { path: dir }))) await callHostFs(host, 'mkdir', { path: dir })
    await callHostFs(host, 'writeFile', { path: joinRuntimePath(dir, file), content })
  }
  return {
    async read() {
      const path = joinRuntimePath(await dirOf(), name)
      const host = hostOf(context())
      if (!(await callHostFs<boolean>(host, 'exists', { path }))) return null
      return callHostFs<Uint8Array>(host, 'readFile', { path })
    },
    write: bytes => write(name, bytes),
    setAside: bytes => write(unreadableName, bytes),
  }
}
