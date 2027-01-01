/**
 * Contract: the files that the items of spaces are kept in (F-47), one for
 * each space, in a folder of the key they belong to, read and written through
 * the host. `context` is read per call: its host can be replaced.
 */
import { RUNTIME_DIR_NAME } from '../../../branding/runtimeDir'
import { joinRuntimePath } from '../../../utils/runtimePaths'
import { callHostFs, hostOf, resolveHostHome } from '../../runtimeHub/hostFs'
import type { RuntimeContext } from '../../runtimeHub/types'
import { concatBytes, source, utf8 } from '../bytes'
import { KEY_FOLDERS } from '../stateFiles'
import type { SpaceFiles } from './spaceNode'

/** A SHA-256 in base64url. */
const KEY_ID = /^[A-Za-z0-9_-]{43}$/
const SPACES_FOLDER = 'spaces'

export type KeptSpace = SpaceFiles & { remove(): Promise<void> }
/** The file of what goes by this name here, a space or the provider it belongs to, that the key with this fingerprint created. */
export type KeptSpaces = (name: string, creator: string) => KeptSpace

/**
 * Security: another person chooses the id of their space, so the name is made of both. In hexadecimal, since names
 * that differ in case alone are one file on Windows.
 */
const nameOf = async (space: string, creator: string): Promise<string> => {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', source(concatBytes(utf8(space), utf8(' '), utf8(creator)))))
  return `${Array.from(hash.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')}.json`
}

export function keptSpacesOver(context: () => RuntimeContext, keyId: string): KeptSpaces {
  // Security: the id becomes part of a path.
  if (!KEY_ID.test(keyId)) throw new Error('not the id of a key')
  const dirOf = async (): Promise<string> =>
    joinRuntimePath(await resolveHostHome(context()), RUNTIME_DIR_NAME, KEY_FOLDERS, keyId, SPACES_FOLDER)
  return (space, creator) => {
    const pathOf = async (): Promise<string> => joinRuntimePath(await dirOf(), await nameOf(space, creator))
    return {
      async read() {
        const path = await pathOf()
        const host = hostOf(context())
        if (!(await callHostFs<boolean>(host, 'exists', { path }))) return null
        return callHostFs<Uint8Array>(host, 'readFile', { path })
      },
      async write(content) {
        const dir = await dirOf()
        const host = hostOf(context())
        if (!(await callHostFs<boolean>(host, 'exists', { path: dir }))) await callHostFs(host, 'mkdir', { path: dir })
        await callHostFs(host, 'writeFile', { path: await pathOf(), content, atomic: true })
      },
      remove: async () => void (await callHostFs(hostOf(context()), 'rm', { path: await pathOf(), force: true })),
    }
  }
}
