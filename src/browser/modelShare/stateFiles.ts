/**
 * Contract: one state file of model sharing (F-47) under the user's own
 * folder, read and written through the host. `context` is read per call: its
 * host can be replaced.
 */
import { RUNTIME_DIR_NAME } from '../../branding/runtimeDir'
import { joinRuntimePath } from '../../utils/runtimePaths'
import { callHostFs, hostOf, resolveHostHome } from '../runtimeHub/hostFs'
import type { RuntimeContext } from '../runtimeHub/types'
import type { SharingProblem } from './modelSharingState'

export type StateFiles = {
  /** The stored bytes, or null when there is no file. Rejects when that cannot be told. */
  read(): Promise<Uint8Array | null>
  /** Leaves the whole of the old file or the whole of the new one, whatever happens meanwhile. */
  write(bytes: Uint8Array): Promise<void>
  /** Keeps a copy of a file that could not be read, before it is written over; every copy under a name of its own. */
  setAside(bytes: Uint8Array): Promise<void>
}

/** What is stored is there and cannot be understood, or used with the key this computer has. */
export class UnusableStateError extends Error {
  constructor(readonly code: Extract<SharingProblem, 'state_unreadable' | 'other_key'>) {
    super(`the stored state of model sharing cannot be used: ${code}`)
  }
}

/** `unreadableName`: what the copies' names begin with. */
export function stateFilesOver(context: () => RuntimeContext, name: string, unreadableName: string): StateFiles {
  const dirOf = async (): Promise<string> => joinRuntimePath(await resolveHostHome(context()), RUNTIME_DIR_NAME)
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
