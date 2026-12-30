/** Contract: which shared providers belong to which of this computer's keys, for when the one in use cannot be told (F-47). */
import type { KeySlots } from '../../deviceKey/deviceKey'
import type { StateFiles } from '../stateFiles'

/** The ids in the file of one key; rejects when any of them cannot be read. Unlike opening it, this passes over no row and writes nothing. */
async function idsIn(files: StateFiles): Promise<string[]> {
  const bytes = await files.read()
  if (!bytes) return []
  const { providers } = JSON.parse(new TextDecoder().decode(bytes)) as { providers: Array<{ id: unknown }> }
  return providers.map(({ id }) => {
    if (typeof id !== 'string') throw new Error('what is shared with another key cannot be read')
    return id
  })
}

/**
 * The ids of the providers shared with the keys that are not in use. Null when it cannot be told of every one of
 * them: whatever is not among these ids may then be another key's. Rejects when a file cannot be read.
 */
export async function sharedWithKnownKeys(
  slots: Pick<KeySlots, 'inUse' | 'list'>, filesOf: (keyId: string) => StateFiles,
): Promise<ReadonlySet<string> | null> {
  const { slot: used } = await slots.inUse()
  const others = (await slots.list()).filter(({ slot }) => slot !== used)
  const ids = new Set<string>()
  for (const { keyId } of others) {
    if (keyId === null) return null
    for (const id of await idsIn(filesOf(keyId))) ids.add(id)
  }
  return ids
}
