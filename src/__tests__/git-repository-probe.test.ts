/**
 * The git repository probe (F-13): a folder git would take as a repository
 * without a `.git` entry makes the probe fail.
 */
import { describe, expect, it } from 'vitest'
import { gitFindsOnlyDotGit } from '../permissions/gitRepositoryProbe'
import type { RuntimeFsStat } from '../utils/fs/runtimeFs'

type Kind = 'file' | 'dir'

function fakeFs(entries: Record<string, Kind>, realpath?: (path: string) => Promise<string>) {
  const table = new Map(Object.entries(entries).map(([path, kind]) => [path.replace(/\\/g, '/'), kind]))
  const statOf = (kind: Kind): RuntimeFsStat => ({
    size: 0,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'dir',
    isSymbolicLink: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    isCharacterDevice: () => false,
    isBlockDevice: () => false,
  })
  return {
    stat: async (path: string) => {
      const kind = table.get(path.replace(/\\/g, '/'))
      if (!kind) throw Object.assign(new Error('missing'), { name: 'NotFoundError' })
      return statOf(kind)
    },
    ...(realpath ? { realpath } : {}),
  }
}

describe('gitFindsOnlyDotGit', () => {
  it('passes a folder inside a repository found through .git', async () => {
    const fs = fakeFs({ 'D:/w/.git': 'dir', 'D:/w/sub/.git': 'dir' })
    expect(await gitFindsOnlyDotGit('D:/w/sub', fs)).toBe(true)
    expect(await gitFindsOnlyDotGit('D:\\w\\other\\deep', fs)).toBe(true)
    expect(await gitFindsOnlyDotGit('/home/u/p', fakeFs({ '/home/u/p/.git': 'file' }))).toBe(true)
  })

  it('passes when no repository is found up to the root', async () => {
    expect(await gitFindsOnlyDotGit('D:\\w\\sub', fakeFs({}))).toBe(true)
    expect(await gitFindsOnlyDotGit('/a/b', fakeFs({}))).toBe(true)
  })

  it('fails on a folder laid out as a repository, at or above the start', async () => {
    const bare = { 'D:/w/sub/HEAD': 'file', 'D:/w/sub/objects': 'dir', 'D:/w/.git': 'dir' } as const
    expect(await gitFindsOnlyDotGit('D:/w/sub', fakeFs(bare))).toBe(false)
    expect(await gitFindsOnlyDotGit('D:/w/sub/inner', fakeFs(bare))).toBe(false)
    expect(await gitFindsOnlyDotGit('D:/w/sub', fakeFs({ 'D:/w/sub/HEAD': 'file', 'D:/w/sub/refs': 'dir' }))).toBe(false)
    expect(await gitFindsOnlyDotGit('D:/w/sub', fakeFs({ 'D:/w/sub/HEAD': 'file', 'D:/w/sub/commondir': 'file' }))).toBe(false)
    // A layout beside a .git entry still fails.
    expect(await gitFindsOnlyDotGit('D:/w/sub', fakeFs({ ...bare, 'D:/w/sub/.git': 'dir' }))).toBe(false)
  })

  it('stops at the first .git entry and ignores a layout above it', async () => {
    const fs = fakeFs({ 'D:/w/sub/.git': 'dir', 'D:/w/HEAD': 'file', 'D:/w/objects': 'dir' })
    expect(await gitFindsOnlyDotGit('D:/w/sub', fs)).toBe(true)
  })

  it('a HEAD alone is not a repository', async () => {
    expect(await gitFindsOnlyDotGit('D:/w/sub', fakeFs({ 'D:/w/sub/HEAD': 'file' }))).toBe(true)
  })

  it('probes the link-resolved folder, and fails when it cannot be resolved', async () => {
    const fs = fakeFs({ 'E:/real/HEAD': 'file', 'E:/real/refs': 'dir' }, async () => 'E:/real')
    expect(await gitFindsOnlyDotGit('D:/w/link', fs)).toBe(false)
    const broken = fakeFs({}, async () => {
      throw new Error('no')
    })
    expect(await gitFindsOnlyDotGit('D:/w/link', broken)).toBe(false)
  })
})
