import { expect, it } from 'vitest'

import { dropOldHistory, historyFilesOver } from '../../../browser/modelShare/historyFiles'
import type { RuntimeContext } from '../../../browser/runtimeHub/types'
import { NOW, mint } from '../sharer/fixtures'

const DAY = 24 * 60 * 60 * 1000
const KEYS = '/home/u/.velloc/keys'

/** A host with files, which makes the folders above a new one too. */
const hostFiles = (names: readonly string[] = []) => {
  const disk = new Map<string, Uint8Array>(names.map(name => [name, new TextEncoder().encode('{}\n')] as const))
  const folders = new Set<string>()
  const isUnder = (dir: string) => [...disk.keys(), ...folders].some(path => path.startsWith(`${dir}/`))
  const answers: Record<string, (payload: { path: string; data?: Uint8Array }) => unknown> = {
    exists: ({ path }) => disk.has(path) || folders.has(path) || isUnder(path),
    readdir: ({ path }) => [...new Set([...disk.keys()].filter(one => one.startsWith(`${path}/`)).map(one => one.slice(path.length + 1).split('/')[0]))].map(name => ({ name })),
    readFile: ({ path }) => disk.get(path),
    appendFile: ({ path, data }) => void disk.set(path, Uint8Array.of(...(disk.get(path) ?? []), ...data!)),
    mkdir: ({ path }) => void folders.add(path),
    rm: ({ path }) => void disk.delete(path),
  }
  const request = async ({ action }: { action: string }, payload: { path: string }) => ({ ok: true as const, result: answers[action]!(payload) })
  return { disk, folders, context: () => ({ homeDir: '/home/u', host: { request } }) as unknown as RuntimeContext }
}

it('keeps the files in a folder under that of the key, and takes no other name for one', async () => {
  const { disk, folders, context } = hostFiles()
  const key = mint(32)
  const files = historyFilesOver(context, key)
  expect(await files.list()).toEqual([])
  expect(await files.read('sharer-2027-01-02-1.jsonl')).toBeNull()
  await files.append('sharer-2027-01-02-1.jsonl', '{"k":1}\n')
  await files.append('sharer-2027-01-02-1.jsonl', '{"k":2}\n')
  expect([...folders]).toEqual([`${KEYS}/${key}/share-history`])
  expect([...disk.keys()]).toEqual([`${KEYS}/${key}/share-history/sharer-2027-01-02-1.jsonl`])
  expect(await files.list()).toEqual(['sharer-2027-01-02-1.jsonl'])
  expect(await files.read('sharer-2027-01-02-1.jsonl')).toBe('{"k":1}\n{"k":2}\n')
  for (const name of ['../spaces.json', 'sharer-2027-01-02-1.jsonl/..', 'spaces.json']) {
    await expect(files.append(name, '')).rejects.toThrow('not the name of a history file')
    await expect(files.remove(name)).rejects.toThrow('not the name of a history file')
  }
  expect(() => historyFilesOver(context, '..')).toThrow('not the id of a key')
})

it('removes what is too old from the folders of every key, also of one that is not used any more', async () => {
  const [used, given] = [mint(32), mint(32)]
  const nameOf = (key: string, side: string, daysAgo: number) =>
    `${KEYS}/${key}/share-history/${side}-${new Date(NOW * 1000 - daysAgo * DAY).toISOString().slice(0, 10)}-1.jsonl`
  const stays = [nameOf(used, 'sharer', 29), nameOf(given, 'consumer', 1), `${KEYS}/${given}/shared-providers.json`, `${KEYS}/other/share-history/sharer-2020-01-01-1.jsonl`]
  const { disk, context } = hostFiles([...stays, nameOf(used, 'consumer', 31), nameOf(given, 'sharer', 40)])
  await dropOldHistory(context, NOW * 1000)
  expect([...disk.keys()].sort()).toEqual([...stays].sort())
})

it('removes nothing where nothing was ever kept', async () => {
  const { disk, context } = hostFiles()
  await dropOldHistory(context, NOW * 1000)
  expect(disk.size).toBe(0)
})
