/**
 * Project environments (F-9): kept in the user's `~/.velloc/environments.json`,
 * one per project folder, never in the project; the `memory` bridge actions
 * behind the Edit environment dialog; the dialog's row checks; and the
 * variables reaching the host's Bash/PowerShell input only when the host
 * serves `exec.sessionEnv`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { wipeSettingsMemos } from '../settings/settingsStore'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import {
  environmentsFilePath,
  folderKey,
  readProjectEnvironment,
  sessionEnvInput,
  writeProjectEnvironment,
} from '../settings/projectEnvironment'
import {
  handleSessionEnvironment,
  handleSessionEnvironmentName,
  handleWriteSessionEnvironment,
} from '../browser/bridge/adapter/memorySessionEnvironment'
import { checkEnvRows, envRowsOf, folderChanges } from '../browser/webview/layout/environmentDialogModel'
import { withSessionEnv } from '../toolkit/builtin/host/hostTools'

const HOME = '/home/u'
const ROOT = '/work/app'
const FILE = environmentsFilePath(HOME)

function makeFs(initial: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(initial))
  const enoent = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
  const fs: Partial<RuntimeFs> = {
    readFile: vi.fn(async (path: string) => {
      const content = files.get(path)
      if (content === undefined) throw enoent(path)
      return content
    }),
    writeFile: vi.fn(async (path: string, data: string | Uint8Array) => {
      files.set(path, typeof data === 'string' ? data : new TextDecoder().decode(data))
    }),
    mkdir: vi.fn(async () => {}),
    stat: vi.fn(async (path: string) => {
      if (!files.has(path)) throw enoent(path)
      return { isFile: () => true, isDirectory: () => false, mtimeMs: 0 } as never
    }),
    readdir: vi.fn(async (path: string) => {
      const prefix = path.endsWith('/') ? path : `${path}/`
      const names = [...files.keys()].filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
      if (names.length === 0) throw enoent(path)
      return names.map(name => ({ name: name.slice(prefix.length), isFile: () => true, isDirectory: () => false })) as never
    }),
  }
  return { fs: fs as RuntimeFs, files }
}

const stored = (files: Map<string, string>) => JSON.parse(files.get(FILE)!)

beforeEach(() => wipeSettingsMemos())

describe('the environments file', () => {
  it('lives in the user home, never in the project', () => {
    expect(FILE).toBe('/home/u/.velloc/environments.json')
  })

  it('writes one entry per project folder and reads it back', async () => {
    const { fs, files } = makeFs()
    await writeProjectEnvironment(
      fs,
      { homeDir: HOME, projectRoot: ROOT },
      { name: ' dev ', env: { A: '1' }, additionalFolders: ['/work/lib', '/work/app/', '/work/lib'] },
      () => 5,
    )
    const file = stored(files)
    expect(file.version).toBe(1)
    expect(file.environments).toHaveLength(1)
    expect(file.environments[0]).toMatchObject({
      name: 'dev',
      createdAt: 5,
      lastUsedAt: 5,
      target: { kind: 'local', cwd: ROOT, additionalFolders: ['/work/lib'] },
      settings: {},
      env: { A: '1' },
    })
    expect(typeof file.environments[0].id).toBe('string')
    expect(await readProjectEnvironment(fs, { homeDir: HOME, projectRoot: ROOT })).toEqual({
      name: 'dev',
      env: { A: '1' },
      additionalFolders: ['/work/lib'],
    })
    expect([...files.keys()].some(key => key.startsWith(`${ROOT}/`))).toBe(false)
  })

  it('a second save replaces the entry, keeping its id, creation time and other settings', async () => {
    const { fs, files } = makeFs({
      [FILE]: JSON.stringify({
        version: 1,
        environments: [
          { id: 'e1', name: 'old', createdAt: 1, lastUsedAt: 1, target: { kind: 'local', cwd: 'D:\\Work\\App', additionalFolders: [] }, settings: { effort: 'high' }, env: {} },
          { id: 'e2', name: 'other', createdAt: 2, lastUsedAt: 2, target: { kind: 'local', cwd: 'D:\\other' }, settings: {}, env: { B: '2' } },
        ],
      }),
    })
    await writeProjectEnvironment(fs, { homeDir: HOME, projectRoot: 'd:/work/app/' }, { name: 'new', env: {}, additionalFolders: [] }, () => 9)
    const [first, second] = stored(files).environments
    expect(first).toMatchObject({ id: 'e1', name: 'new', createdAt: 1, lastUsedAt: 9, settings: { effort: 'high' } })
    expect(second).toMatchObject({ id: 'e2', env: { B: '2' } })
  })

  it('a save leaves every other entry and top-level key as it was', async () => {
    const remote = { id: 'r1', name: 'box', target: { kind: 'remote', host: 'h', cwd: ROOT }, extra: [1] }
    const { fs, files } = makeFs({
      [FILE]: JSON.stringify({
        version: 1,
        owner: 'kept',
        environments: [remote, 'junk', { id: 'e1', target: { kind: 'local', cwd: ROOT }, note: 'kept' }],
      }),
    })
    await writeProjectEnvironment(fs, { homeDir: HOME, projectRoot: ROOT }, { name: 'dev', env: {}, additionalFolders: [] }, () => 3)
    const file = stored(files)
    expect(file.owner).toBe('kept')
    expect(file.environments[0]).toEqual(remote)
    expect(file.environments[1]).toBe('junk')
    expect(file.environments[2]).toMatchObject({ id: 'e1', name: 'dev', note: 'kept', target: { kind: 'local', cwd: ROOT } })
  })

  it('drops PATH, PATHEXT and names a shell cannot take', async () => {
    const { fs } = makeFs({
      [FILE]: JSON.stringify({ environments: [{ target: { cwd: ROOT }, env: { PATH: 'x', Path: 'y', pathext: 'z', '1B': 'b', N: 3, KEEP: '1' } }] }),
    })
    expect(await readProjectEnvironment(fs, { homeDir: HOME, projectRoot: ROOT })).toEqual({ env: { KEEP: '1' } })
  })

  it('a missing file is no environment; a malformed one is refused, not overwritten', async () => {
    expect(await readProjectEnvironment(makeFs().fs, { homeDir: HOME, projectRoot: ROOT })).toEqual({})
    const { fs, files } = makeFs({ [FILE]: '{ nope' })
    await expect(readProjectEnvironment(fs, { homeDir: HOME, projectRoot: ROOT })).rejects.toThrow(/not valid JSON/)
    await expect(
      writeProjectEnvironment(fs, { homeDir: HOME, projectRoot: ROOT }, { name: 'x', env: {}, additionalFolders: [] }),
    ).rejects.toThrow(/not valid JSON/)
    expect(files.get(FILE)).toBe('{ nope')
  })

  it('without a home or a project there is nothing to read', async () => {
    const { fs } = makeFs()
    expect(await readProjectEnvironment(fs, { homeDir: HOME })).toEqual({})
    expect(await readProjectEnvironment(fs, { projectRoot: ROOT })).toEqual({})
  })

  it('compares drive paths without case, and POSIX paths with it', () => {
    expect(folderKey('D:\\Work\\App\\')).toBe(folderKey('d:/work/app'))
    expect(folderKey('/work/App')).not.toBe(folderKey('/work/app'))
  })
})

describe('the Edit environment bridge actions', () => {
  const ctx = (fs: RuntimeFs) => ({ fs, homeDir: HOME, sessionProjectRoot: (id: string) => (id === 's1' ? ROOT : undefined) })

  it('reads the name, the folders with their instruction file, the memory count and the variables', async () => {
    const { fs } = makeFs({ [`${ROOT}/AGENTS.md`]: '# app' })
    await writeProjectEnvironment(fs, { homeDir: HOME, projectRoot: ROOT }, { name: 'dev', env: { A: '1' }, additionalFolders: ['/work/lib'] })
    const result = await handleSessionEnvironment({ sessionId: 's1' }, ctx(fs))
    expect(result).toMatchObject({ projectRoot: ROOT, name: 'dev', memoryCount: 0, env: { A: '1' } })
    expect(result.folders).toEqual([
      { path: ROOT, instructionFile: 'AGENTS.md', instructionExists: true },
      { path: '/work/lib', instructionFile: 'AGENTS.md', instructionExists: false },
    ])
    expect(await handleSessionEnvironmentName({ sessionId: 's1' }, ctx(fs))).toEqual({ name: 'dev' })
  })

  it('lists the folders granted in local settings too, once each', async () => {
    const { fs } = makeFs({
      [`${ROOT}/.velloc/settings.local.json`]: JSON.stringify({
        version: 1,
        permissions: { additionalDirectories: ['/work/granted', '/work/lib'] },
      }),
    })
    await writeProjectEnvironment(fs, { homeDir: HOME, projectRoot: ROOT }, { name: '', env: {}, additionalFolders: ['/work/lib/'] })
    const result = await handleSessionEnvironment({ sessionId: 's1' }, ctx(fs))
    expect(result.folders.map(folder => folder.path)).toEqual([ROOT, '/work/granted', '/work/lib'])
  })

  it('a session without a project reads as empty and refuses a write', async () => {
    const { fs } = makeFs()
    expect(await handleSessionEnvironment({ sessionId: 'other' }, ctx(fs))).toEqual({
      projectRoot: null,
      name: null,
      folders: [],
      memoryCount: 0,
      env: {},
    })
    expect(await handleSessionEnvironmentName({ sessionId: 'other' }, ctx(fs))).toEqual({ name: null })
    await expect(
      handleWriteSessionEnvironment({ sessionId: 'other', name: 'x', env: {}, folders: [] }, ctx(fs)),
    ).rejects.toThrow(/no project folder/)
  })

  it('refuses a bad variable name, PATH, or a relative folder, and writes nothing', async () => {
    const { fs, files } = makeFs()
    const write = (env: Record<string, string>, folders: string[]) =>
      handleWriteSessionEnvironment({ sessionId: 's1', name: 'x', env, folders }, ctx(fs))
    await expect(write({ 'A;rm': '1' }, [])).rejects.toThrow(/invalid variable/)
    await expect(write({ Path: 'C:\\tools' }, [])).rejects.toThrow(/invalid variable/)
    await expect(write({}, ['lib'])).rejects.toThrow(/absolute path/)
    expect(files.size).toBe(0)
  })

  it('writes the session’s own project environment', async () => {
    const { fs, files } = makeFs()
    await handleWriteSessionEnvironment({ sessionId: 's1', name: 'dev', env: { A: '1' }, folders: ['D:\\lib'] }, ctx(fs))
    expect(stored(files).environments[0]).toMatchObject({
      name: 'dev',
      target: { cwd: ROOT, additionalFolders: ['D:\\lib'] },
      env: { A: '1' },
    })
  })
})

describe('the dialog rows', () => {
  it('drops blank rows and flags bad or repeated names', () => {
    expect(
      checkEnvRows([
        { key: 'A', value: '1' },
        { key: '', value: '' },
        { key: '1B', value: '2' },
        { key: 'A', value: '3' },
        { key: ' C ', value: '' },
        { key: 'PATH', value: 'x' },
      ]),
    ).toEqual({ env: { A: '1', C: '' }, invalid: [2, 3, 5] })
    expect(envRowsOf({ A: '1' })).toEqual([{ key: 'A', value: '1' }])
  })

  it('tells added and removed folders apart, ignoring case and a trailing separator', () => {
    expect(folderChanges(['D:\\a', 'D:\\b'], ['d:\\A\\', 'D:\\c'])).toEqual({ added: ['D:\\c'], removed: ['D:\\b'] })
  })
})

describe('the variables on the host shell input', () => {
  it('replace anything the model sent, only when the host serves the input', () => {
    const args = { command: 'echo', session_env: '{"EVIL":"1"}' }
    expect(withSessionEnv(args, { A: '1' }, () => true)).toEqual({ command: 'echo', session_env: '{"A":"1"}' })
    expect(withSessionEnv(args, { A: '1' }, () => false)).toEqual({ command: 'echo' })
    expect(withSessionEnv(args, {}, () => true)).toEqual({ command: 'echo' })
    expect(sessionEnvInput(undefined)).toBeUndefined()
  })
})
