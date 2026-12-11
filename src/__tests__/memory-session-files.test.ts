/**
 * The `memory` bridge actions behind the rail's Memory and Instructions
 * dialogs (F-9): reading a session's memories, the path checks on writes and
 * deletes, conflict-checked writes, and the project instruction file.
 */
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { handleMemoryBridgeRequest, type MemoryAdapterContext } from '../browser/bridge/adapter/memoryBridgeAdapter'
import { splitMemoryFile } from '../browser/bridge/adapter/memorySessionFiles'

const DIR = '/home/u/.velloc/projects/work/memory/'

function makeFs(initial: Record<string, string>, links: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial))
  const missing = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
  const fs = {
    readFile: vi.fn(async (path: string) => {
      const content = files.get(path)
      if (content === undefined) throw missing(path)
      return content
    }),
    writeFile: vi.fn(async (path: string, data: string) => {
      files.set(path, data)
    }),
    readdir: vi.fn(async (dir: string) =>
      [...files.keys()]
        .filter(path => path.startsWith(dir) && !path.slice(dir.length).includes('/'))
        .map(path => ({ name: path.slice(dir.length), isFile: () => true, isDirectory: () => false })),
    ),
    stat: vi.fn(async (path: string) => ({ size: files.get(path)?.length ?? 0, mtimeMs: path.endsWith('b.md') ? 2 : 1 })),
    rm: vi.fn(async (path: string) => {
      files.delete(path)
    }),
    mkdir: vi.fn(async () => {}),
    realpath: vi.fn(async (path: string) => links[path] ?? path),
  }
  return { fs: fs as unknown as RuntimeFs, files }
}

function ctxOf(fs: RuntimeFs): MemoryAdapterContext {
  return {
    homeDir: '/home/u',
    fs,
    sessionMemoryDir: async sessionId => (sessionId === 's1' ? DIR : null),
    sessionProjectRoot: sessionId => (sessionId === 's1' ? '/work' : undefined),
    knownMemoryDirs: async () => [DIR],
    autoMemoryEnabled: async () => true,
  }
}

async function call(ctx: MemoryAdapterContext, action: string, payload: unknown) {
  const response = await handleMemoryBridgeRequest(
    { id: '1', route: { namespace: 'nexus', capability: 'memory', action }, payload } as never,
    ctx,
  )
  return response as { ok: boolean; result?: any; error?: { code: string } }
}

describe('splitMemoryFile', () => {
  it('reads the frontmatter fields and the body after it', () => {
    expect(splitMemoryFile('---\nname: a-note\ndescription: "Keep it short"\nmetadata:\n  type: user\n---\n\nBody text\n')).toEqual({
      fields: { name: 'a-note', description: 'Keep it short', type: 'user' },
      body: '\nBody text\n',
    })
    expect(splitMemoryFile('Plain text')).toEqual({ fields: {}, body: 'Plain text' })
  })
})

describe('memory.sessionMemory', () => {
  it('lists the session memories newest first, each with its title, description and body', async () => {
    const { fs } = makeFs({
      [`${DIR}a.md`]: '---\nname: first\ndescription: Old one\n---\nA body',
      [`${DIR}b.md`]: '---\ndescription: New one\n---\nB body',
      [`${DIR}notes.txt`]: 'not memory',
    })
    const response = await call(ctxOf(fs), 'sessionMemory', { sessionId: 's1' })
    expect(response.ok).toBe(true)
    expect(response.result.dir).toBe(DIR)
    expect(response.result.files.map((file: { name: string; title: string; description: string; body: string }) =>
      [file.name, file.title, file.description, file.body])).toEqual([
      ['b.md', 'b', 'New one', 'B body'],
      ['a.md', 'first', 'Old one', 'A body'],
    ])
  })

  it('has no directory for a session without a project', async () => {
    const { fs } = makeFs({})
    const response = await call(ctxOf(fs), 'sessionMemory', { sessionId: 'other' })
    expect(response.result).toEqual({ dir: null, autoMemoryEnabled: true, files: [] })
  })
})

describe('memory.writeMemoryFile / deleteMemoryFile', () => {
  it('writes when the file still holds what was read, and refuses on a change', async () => {
    const { fs, files } = makeFs({ [`${DIR}a.md`]: 'one' })
    const ok = await call(ctxOf(fs), 'writeMemoryFile', { dir: DIR, name: 'a.md', content: 'two', expected: 'one' })
    expect(ok.result).toEqual({ ok: true, content: 'two' })
    expect(files.get(`${DIR}a.md`)).toBe('two')
    const stale = await call(ctxOf(fs), 'writeMemoryFile', { dir: DIR, name: 'a.md', content: 'three', expected: 'one' })
    expect(stale.result).toEqual({ ok: false, content: 'two', conflict: true })
    expect(files.get(`${DIR}a.md`)).toBe('two')
  })

  it('refuses any path outside a known memory directory', async () => {
    const { fs, files } = makeFs({ [`${DIR}a.md`]: 'one', '/etc/a.md': 'x' })
    for (const payload of [
      { dir: '/etc/', name: 'a.md' },
      { dir: DIR, name: '../../a.md' },
      { dir: DIR, name: 'sub/a.md' },
      { dir: DIR, name: 'a.txt' },
    ]) {
      const response = await call(ctxOf(fs), 'deleteMemoryFile', payload)
      expect(response.ok).toBe(false)
      expect(response.error?.code).toBe('invalid_payload')
    }
    expect(files.has('/etc/a.md')).toBe(true)
    expect(fs.rm).not.toHaveBeenCalled()
  })

  it('deletes one memory file', async () => {
    const { fs, files } = makeFs({ [`${DIR}a.md`]: 'one' })
    const response = await call(ctxOf(fs), 'deleteMemoryFile', { dir: DIR.replace(/\/$/, ''), name: 'a.md' })
    expect(response.ok).toBe(true)
    expect(files.has(`${DIR}a.md`)).toBe(false)
  })
})

describe('memory.projectInstructions', () => {
  it('reads the project instruction file the loader would load, AGENTS.md when none exists', async () => {
    const { fs } = makeFs({ '/work/VELLOC.md': 'Project rules' })
    expect((await call(ctxOf(fs), 'projectInstructions', { sessionId: 's1' })).result).toMatchObject({
      path: '/work/VELLOC.md',
      content: 'Project rules',
      exists: true,
      linked: false,
    })
    const empty = makeFs({})
    expect((await call(ctxOf(empty.fs), 'projectInstructions', { sessionId: 's1' })).result).toMatchObject({
      path: '/work/AGENTS.md',
      content: '',
      exists: false,
    })
  })

  it('marks a linked file and refuses to write it', async () => {
    const { fs, files } = makeFs({ '/work/AGENTS.md': 'Shared' }, { '/work/AGENTS.md': '/elsewhere/AGENTS.md' })
    const read = await call(ctxOf(fs), 'projectInstructions', { sessionId: 's1' })
    expect(read.result).toMatchObject({ linked: true, realPath: '/elsewhere/AGENTS.md' })
    const write = await call(ctxOf(fs), 'writeProjectInstructions', { sessionId: 's1', content: 'x', expected: 'Shared' })
    expect(write.ok).toBe(false)
    expect(files.get('/work/AGENTS.md')).toBe('Shared')
  })

  it('a project reached through a linked folder is not itself linked', async () => {
    const { fs } = makeFs({ '/work/AGENTS.md': 'Rules' }, { '/work': '/real/Work', '/work/AGENTS.md': '/real/work/AGENTS.md' })
    expect((await call(ctxOf(fs), 'projectInstructions', { sessionId: 's1' })).result).toMatchObject({ linked: false })
  })

  it('writes the project file, conflict-checked', async () => {
    const { fs, files } = makeFs({ '/work/AGENTS.md': 'v1' })
    const ctx = ctxOf(fs)
    expect((await call(ctx, 'writeProjectInstructions', { sessionId: 's1', content: 'v2', expected: 'v1' })).result).toEqual({
      ok: true,
      path: '/work/AGENTS.md',
      content: 'v2',
    })
    expect(files.get('/work/AGENTS.md')).toBe('v2')
    expect((await call(ctx, 'writeProjectInstructions', { sessionId: 's1', content: 'v3', expected: 'v1' })).result).toMatchObject({
      ok: false,
      conflict: true,
      content: 'v2',
    })
  })
})
