/** Makes a folder on the computer the runtime works on, for a session to work in (F-17). */
import { folderKey } from '../../utils/folderKey'
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import { isWireError, type NewFolder, type NewFolderPlace } from '../runtimeProtocol'

export type NewFolderResult = { path: string } | { failed: 'taken' | 'other' }

export type NewFolderMaker = {
  /** Where a new folder goes unless another place is picked. Null when it cannot be told. */
  place: () => Promise<string | null>
  /** Opens the host's folder dialog; null when it was cancelled. Absent → the place is fixed. */
  pickPlace?: () => Promise<string | null>
  /** A folder this page made that no session could use yet counts as made. */
  make: (parent: string, name: string) => Promise<NewFolderResult>
}

/** The folder made last, until a session works in it. Page state only. */
let unused: { parent: string; name: string; path: string } | null = null
/** A session works in `path`: it is no longer handed out as new. */
export function noteFolderUsed(path: string): void {
  if (unused && folderKey(unused.path) === folderKey(path)) unused = null
}

export function newFolderMaker(
  connection: () => Promise<RuntimeConnection>,
  pickPlace: (() => Promise<string | null>) | undefined,
): NewFolderMaker {
  return {
    place: async () => {
      try {
        return (await (await connection()).request<NewFolderPlace>('workspace.newFolderPlace', {})).parent
      } catch (error) {
        console.warn('Could not tell where a new folder goes:', error)
        return null
      }
    },
    ...(pickPlace ? { pickPlace } : {}),
    make: async (parent, name) => {
      try {
        const made = await (await connection()).request<NewFolder>('workspace.createFolder', { parent, name })
        unused = { parent, name, path: made.path }
        return made
      } catch (error) {
        if (isWireError(error) && error.code === 'conflict') {
          return unused?.parent === parent && unused.name === name ? { path: unused.path } : { failed: 'taken' }
        }
        console.warn('Could not create the folder:', error)
        return { failed: 'other' }
      }
    },
  }
}
