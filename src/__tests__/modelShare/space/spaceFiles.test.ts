import { expect, it } from 'vitest'

import { keptSpacesOver } from '../../../browser/modelShare/space/spaceFiles'
import type { RuntimeContext } from '../../../browser/runtimeHub/types'
import { mint } from '../sharer/fixtures'

const hostFiles = () => {
  const disk = new Map<string, Uint8Array>()
  const folders = new Set<string>()
  const answers: Record<string, (payload: { path: string; content?: Uint8Array }) => unknown> = {
    exists: ({ path }) => disk.has(path) || folders.has(path),
    readFile: ({ path }) => disk.get(path),
    writeFile: ({ path, content }) => void disk.set(path, content!),
    mkdir: ({ path }) => void folders.add(path),
    rm: ({ path }) => void disk.delete(path),
  }
  const request = async ({ action }: { action: string }, payload: { path: string }) => ({ ok: true as const, result: answers[action]!(payload) })
  return { disk, context: () => ({ homeDir: '/home/u', host: { request } }) as unknown as RuntimeContext }
}

it('keeps each space in a file of its own under the folder of the key, and removes it', async () => {
  const { disk, context } = hostFiles()
  const key = mint(32)
  const kept = keptSpacesOver(context, key)
  const [space, creator, other] = [mint(16), mint(32), mint(32)]
  const files = kept(space, creator)
  expect(await files.read()).toBeNull()
  await files.write(new Uint8Array([1, 2]))
  // Another person may have chosen the same id.
  await kept(space, other).write(new Uint8Array([3]))
  expect(await kept(space, creator).read()).toEqual(new Uint8Array([1, 2]))
  expect([...disk.keys()].every(path => new RegExp(`^/home/u/\\.velloc/keys/${key}/spaces/[0-9a-f]{32}\\.json$`).test(path))).toBe(true)
  expect(disk.size).toBe(2)
  await files.remove()
  expect(await files.read()).toBeNull()
  expect(await kept(space, other).read()).toEqual(new Uint8Array([3]))
  expect(() => keptSpacesOver(context, '..')).toThrow('not the id of a key')
})

it('takes no id for a path, whatever somebody calls their space', async () => {
  const { disk, context } = hostFiles()
  await keptSpacesOver(context, mint(32))('../../../settings', 'x/..').write(new Uint8Array([1]))
  expect([...disk.keys()][0]).toMatch(/\/spaces\/[0-9a-f]{32}\.json$/)
})
