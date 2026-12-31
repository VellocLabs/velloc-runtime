/**
 * Contract: the folder the lines of bills and their slips are kept in (F-47),
 * under the folder of the key they belong to, read and written through the
 * host. `context` is read per call: its host can be replaced.
 */
import { RUNTIME_DIR_NAME } from '../../branding/runtimeDir'
import { joinRuntimePath } from '../../utils/runtimePaths'
import { callHostFs, hostOf, resolveHostHome } from '../runtimeHub/hostFs'
import type { RuntimeContext } from '../runtimeHub/types'
import { outdated, type HistoryFiles } from './bill/history'
import { KEY_FOLDERS } from './stateFiles'

/** A SHA-256 in base64url. */
const KEY_ID = /^[A-Za-z0-9_-]{43}$/
const FILE_NAME = /^[a-z]+-\d{4}-\d\d-\d\d-\d{1,6}\.jsonl$/
export const SHARE_HISTORY_FOLDER = 'share-history'

export function historyFilesOver(context: () => RuntimeContext, keyId: string): HistoryFiles {
  // Security: the id becomes part of a path.
  if (!KEY_ID.test(keyId)) throw new Error('not the id of a key')
  const dirOf = async (): Promise<string> =>
    joinRuntimePath(await resolveHostHome(context()), RUNTIME_DIR_NAME, KEY_FOLDERS, keyId, SHARE_HISTORY_FOLDER)
  const pathOf = async (name: string): Promise<string> => {
    // Security: a name becomes part of a path too.
    if (!FILE_NAME.test(name)) throw new Error('not the name of a history file')
    return joinRuntimePath(await dirOf(), name)
  }
  return {
    async list() {
      const dir = await dirOf()
      const host = hostOf(context())
      if (!(await callHostFs<boolean>(host, 'exists', { path: dir }))) return []
      const entries = await callHostFs<{ name?: unknown }[]>(host, 'readdir', { path: dir })
      return entries.map(({ name }) => name).filter((name): name is string => typeof name === 'string' && FILE_NAME.test(name))
    },
    async read(name) {
      const path = await pathOf(name)
      const host = hostOf(context())
      if (!(await callHostFs<boolean>(host, 'exists', { path }))) return null
      return new TextDecoder().decode(await callHostFs<Uint8Array>(host, 'readFile', { path }))
    },
    async write(name, text) {
      const dir = await dirOf()
      const host = hostOf(context())
      if (!(await callHostFs<boolean>(host, 'exists', { path: dir }))) await callHostFs(host, 'mkdir', { path: dir })
      await callHostFs(host, 'writeFile', { path: await pathOf(name), content: new TextEncoder().encode(text), atomic: true })
    },
    remove: async name => void (await callHostFs(hostOf(context()), 'rm', { path: await pathOf(name), force: true })),
  }
}

/**
 * Removes the files that are not kept any more from the folders of all keys:
 * one that is not in use, or was given up, writes nothing that would do it.
 */
export async function dropOldHistory(context: () => RuntimeContext, nowMs: number): Promise<void> {
  const path = joinRuntimePath(await resolveHostHome(context()), RUNTIME_DIR_NAME, KEY_FOLDERS)
  if (!(await callHostFs<boolean>(hostOf(context()), 'exists', { path }))) return
  const folders = await callHostFs<{ name?: unknown }[]>(hostOf(context()), 'readdir', { path })
  for (const { name: keyId } of folders) {
    if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) continue
    const files = historyFilesOver(context, keyId)
    const names = await files.list()
    for (const name of [...outdated('sharer', names, nowMs), ...outdated('consumer', names, nowMs)]) await files.remove(name)
  }
}
