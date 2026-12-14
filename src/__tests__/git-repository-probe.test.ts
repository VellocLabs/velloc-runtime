/**
 * The git repository probe (F-13): a folder git would take as a repository
 * without a `.git` entry makes the probe fail, and an entry git would skip
 * does not stop the walk.
 */
import { describe, expect, it } from 'vitest'
import { gitFindsOnlyDotGit, newProbeMemo } from '../permissions/gitRepositoryProbe'
import type { RuntimeFsStat } from '../utils/fs/runtimeFs'

type Kind = 'file' | 'dir'

const missing = () => Object.assign(new Error('missing'), { name: 'NotFoundError' })

function fakeFs(
  entries: Record<string, Kind>,
  options: {
    realpath?: (path: string) => Promise<string>
    contents?: Record<string, string>
    /** Folders whose listing is empty; any other folder holds one entry. */
    empty?: string[]
    /** Paths whose stat fails with this error instead of the entry's kind. */
    errors?: Record<string, Error>
  } = {},
) {
  const key = (path: string) => path.replace(/\\/g, '/')
  const table = new Map(Object.entries(entries).map(([path, kind]) => [key(path), kind]))
  const contents = new Map(Object.entries(options.contents ?? {}).map(([path, text]) => [key(path), text]))
  const empty = new Set((options.empty ?? []).map(key))
  const errors = new Map(Object.entries(options.errors ?? {}).map(([path, error]) => [key(path), error]))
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
      const failure = errors.get(key(path))
      if (failure) throw failure
      const kind = table.get(key(path))
      if (!kind) throw missing()
      return statOf(kind)
    },
    readdir: async (path: string) => {
      if (table.get(key(path)) !== 'dir') throw missing()
      if (empty.has(key(path))) return []
      return [{ name: 'entry', isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false }]
    },
    readFileBytes: async (path: string, maxBytes?: number) => {
      if (table.get(key(path)) !== 'file') throw missing()
      const bytes = new TextEncoder().encode(contents.get(key(path)) ?? '')
      return maxBytes === undefined ? bytes : bytes.slice(0, maxBytes)
    },
    ...(options.realpath ? { realpath: options.realpath } : {}),
  }
}

describe('gitFindsOnlyDotGit', () => {
  it('passes a folder inside a repository found through .git', async () => {
    const fs = fakeFs(
      { 'D:/w/.git': 'dir', 'D:/w/sub/.git': 'dir' },
      { contents: { 'D:/w/sub/.git': 'gitdir: D:/w/.git\n' } },
    )
    expect(await gitFindsOnlyDotGit('D:/w/sub', fs)).toBe(true)
    expect(await gitFindsOnlyDotGit('D:\\w\\other\\deep', fs)).toBe(true)
    expect(await gitFindsOnlyDotGit('/home/u/p', fakeFs({ '/home/u/p/.git': 'file' }, { contents: { '/home/u/p/.git': 'gitdir: /home/u/.git\n' } }))).toBe(true)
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

  it('walks past an empty .git folder to the repository above it', async () => {
    const fs = fakeFs({ 'D:/w/.git': 'dir', 'D:/w/sub/.git': 'dir' }, { empty: ['D:/w/sub/.git'] })
    expect(await gitFindsOnlyDotGit('D:/w/sub/deep', fs)).toBe(true)
    const shaped = fakeFs(
      { 'D:/r/HEAD': 'file', 'D:/r/objects': 'dir', 'D:/r/sub/.git': 'dir' },
      { empty: ['D:/r/sub/.git'] },
    )
    expect(await gitFindsOnlyDotGit('D:/r/sub', shaped)).toBe(false)
  })

  it('walks past a .git file that names no git directory', async () => {
    const fs = fakeFs(
      { 'D:/w/.git': 'dir', 'D:/w/sub/.git': 'file' },
      { contents: { 'D:/w/sub/.git': 'not a git file\n' } },
    )
    expect(await gitFindsOnlyDotGit('D:/w/sub/deep', fs)).toBe(true)
    const shaped = fakeFs(
      { 'D:/r/HEAD': 'file', 'D:/r/commondir': 'file', 'D:/r/sub/.git': 'file' },
      { contents: { 'D:/r/sub/.git': 'nothing' } },
    )
    expect(await gitFindsOnlyDotGit('D:/r/sub', shaped)).toBe(false)
  })

  it('stops at a .git file that names a git directory', async () => {
    const fs = fakeFs(
      { 'D:/w/sub/.git': 'file', 'D:/w/HEAD': 'file', 'D:/w/objects': 'dir' },
      { contents: { 'D:/w/sub/.git': 'gitdir: D:/repo/.git\n' } },
    )
    expect(await gitFindsOnlyDotGit('D:/w/sub', fs)).toBe(true)
  })

  it('judges a skipped .git entry once across probes', async () => {
    let listings = 0
    const base = fakeFs({ 'D:/w/.git': 'dir' }, { empty: ['D:/w/.git'] })
    const fs = {
      ...base,
      readdir: async (path: string) => {
        listings++
        return base.readdir(path)
      },
    }
    const memo = newProbeMemo()
    expect(await gitFindsOnlyDotGit('D:/w/a', fs, memo)).toBe(true)
    expect(await gitFindsOnlyDotGit('D:/w/b', fs, memo)).toBe(true)
    expect(listings).toBe(1)
  })

  it('reuses an answered folder across probes and asks a rejected one again', async () => {
    const asked = new Map<string, number>()
    const base = fakeFs({ 'D:/w/.git': 'dir' })
    const fs = {
      stat: async (path: string) => {
        asked.set(path, (asked.get(path) ?? 0) + 1)
        return base.stat(path)
      },
    }
    const memo = newProbeMemo()
    expect(await gitFindsOnlyDotGit('D:/w/a/b', fs, memo)).toBe(true)
    expect(await gitFindsOnlyDotGit('D:/w/c/d', fs, memo)).toBe(true)
    expect(asked.get('D:/w/.git')).toBe(1)
    expect(asked.get('D:/w/HEAD')).toBe(2)
  })

  it('stops at a .git entry the legacy wording cannot tell from a missing one', async () => {
    // Above it, HEAD beside refs would make the folder look like a repository; the walk must
    // stop at the `.git` entry rather than pass over it and reach that ancestor.
    const fs = fakeFs(
      { 'D:/w/HEAD': 'file', 'D:/w/refs': 'dir', 'D:/w/sub/.git': 'dir' },
      { errors: { 'D:/w/sub/.git': new Error('FS_ERROR: File not found or permission denied') } },
    )
    expect(await gitFindsOnlyDotGit('D:/w/sub', fs)).toBe(true)
  })

  it('stops at a .git entry it cannot read and asks again on a later probe', async () => {
    let asks = 0
    const base = fakeFs(
      { 'D:/w/.git': 'file', 'D:/HEAD': 'file', 'D:/objects': 'dir' },
      { contents: { 'D:/w/.git': 'gitdir: D:/w/.git\n' } },
    )
    const fs = {
      ...base,
      stat: async (path: string) => {
        if (path.replace(/\\/g, '/') === 'D:/w/.git') {
          asks++
          throw Object.assign(new Error('denied'), { name: 'AccessDeniedError' })
        }
        return base.stat(path)
      },
    }
    const memo = newProbeMemo()
    expect(await gitFindsOnlyDotGit('D:/w/sub', fs, memo)).toBe(true)
    expect(await gitFindsOnlyDotGit('D:/w/sub', fs, memo)).toBe(true)
    expect(asks).toBe(2)
  })

  it('probes the link-resolved folder, and fails when it cannot be resolved', async () => {
    const fs = fakeFs({ 'E:/real/HEAD': 'file', 'E:/real/refs': 'dir' }, { realpath: async () => 'E:/real' })
    expect(await gitFindsOnlyDotGit('D:/w/link', fs)).toBe(false)
    const broken = fakeFs({}, {
      realpath: async () => {
        throw new Error('no')
      },
    })
    expect(await gitFindsOnlyDotGit('D:/w/link', broken)).toBe(false)
  })
})
