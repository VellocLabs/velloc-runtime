/** Makes a folder on the computer the runtime works on, for a session to work in (F-17). */
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import { isWireError, type NewFolder, type NewFolderPlace } from '../runtimeProtocol'

export type NewFolderResult = { path: string } | { failed: 'taken' | 'other' }

export type NewFolderMaker = {
  /** Where a new folder goes unless another place is picked. Null when it cannot be told. */
  place: () => Promise<string | null>
  /** Opens the host's folder dialog; null when it was cancelled. Absent → the place is fixed. */
  pickPlace?: () => Promise<string | null>
  make: (parent: string, name: string) => Promise<NewFolderResult>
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
        return await (await connection()).request<NewFolder>('workspace.createFolder', { parent, name })
      } catch (error) {
        if (isWireError(error) && error.code === 'conflict') return { failed: 'taken' }
        console.warn('Could not create the folder:', error)
        return { failed: 'other' }
      }
    },
  }
}
