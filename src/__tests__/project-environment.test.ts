/**
 * Environments (F-9): saved in the user's `~/.velloc/environments.json`, never
 * in a project; the copy a session takes when it is bound, which later edits
 * do not reach; the `memory` bridge actions over both; the dialog's row
 * checks; and the variables reaching the host's Bash/PowerShell input only
 * when the host serves `exec.sessionEnv`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { wipeSettingsMemos } from '../settings/settingsStore'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import type { WorkingState } from '../runtime/RuntimeTypes'
import {
  deleteEnvironment,
  environmentsFilePath,
  folderKey,
  listEnvironments,
  readEnvironment,
  saveEnvironment,
  sessionEnvInput,
  touchEnvironment,
} from '../settings/projectEnvironment'
import { folderChanges } from '../settings/folderChanges'
import {
  sessionEnvironmentFrom,
  setSessionEnvironmentReader,
  type SessionEnvironment,
} from '../sessions/sessionEnvironment'
import { buildForkedTranscriptEntries } from '../sessions/sessionFork'
import type { BrowserSessionMetadata } from '../sessions/sessionRecords'
import { seedEnvironmentFolders } from '../browser/runtime/sessionSettingsOverlays'
import {
  handleAddSessionFolders,
  handleBindSessionEnvironment,
  handleDeleteEnvironment,
  handleEnvironment,
  handleEnvironments,
  handleForgetEnvironmentUse,
  handleSessionEnvironment,
  handleSessionEnvironmentName,
  handleWriteEnvironment,
  handleWriteSessionEnvironment,
  type SessionEnvironmentContext,
} from '../browser/bridge/adapter/memorySessionEnvironment'
import { checkEnvRows, envRowsOf } from '../browser/webview/layout/environmentDialogModel'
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
  const draft = { name: ' dev ', cwd: ROOT, env: { A: '1' }, additionalFolders: ['/work/lib', '/work/app/', '/work/lib'] }

  it('lives in the user home, never in the project', async () => {
    expect(FILE).toBe('/home/u/.velloc/environments.json')
    const { fs, files } = makeFs()
    await saveEnvironment(fs, HOME, undefined, () => draft)
    expect([...files.keys()]).toEqual([FILE])
  })

  it('a folder may have several environments, listed most recently used first', async () => {
    const { fs, files } = makeFs()
    const first = await saveEnvironment(fs, HOME, undefined, () => draft, () => 5)
    const second = await saveEnvironment(fs, HOME, undefined, () => ({ ...draft, name: 'prod' }), () => 6)
    expect(stored(files)).toMatchObject({ version: 1 })
    expect(stored(files).environments[0]).toMatchObject({
      id: first.id,
      name: 'dev',
      createdAt: 5,
      target: { kind: 'local', cwd: ROOT, additionalFolders: ['/work/lib'] },
      env: { A: '1' },
    })
    expect((await listEnvironments(fs, HOME)).map(e => e.id)).toEqual([second.id, first.id])
    await touchEnvironment(fs, HOME, first.id, () => 7)
    expect((await listEnvironments(fs, HOME)).map(e => e.id)).toEqual([first.id, second.id])
  })

  it('a save by id keeps the creation time, other settings, unknown keys and every other entry', async () => {
    const remote = { id: 'r1', name: 'box', target: { kind: 'remote', host: 'h', cwd: ROOT }, extra: [1] }
    const { fs, files } = makeFs({
      [FILE]: JSON.stringify({
        version: 1,
        owner: 'kept',
        environments: [
          remote,
          'junk',
          { id: 'e1', createdAt: 1, target: { kind: 'local', cwd: ROOT }, settings: { effort: 'high' }, note: 'kept' },
        ],
      }),
    })
    expect((await listEnvironments(fs, HOME)).map(e => e.id)).toEqual(['e1'])
    await saveEnvironment(fs, HOME, 'e1', () => draft, () => 9)
    const file = stored(files)
    expect(file.owner).toBe('kept')
    expect(file.environments.slice(0, 2)).toEqual([remote, 'junk'])
    expect(file.environments[2]).toMatchObject({ id: 'e1', name: 'dev', createdAt: 1, lastUsedAt: 0, settings: { effort: 'high' }, note: 'kept' })
  })

  it('an entry stored without an id answers to the same id on every read', async () => {
    const { fs } = makeFs({ [FILE]: JSON.stringify({ environments: [{ target: { cwd: ROOT } }] }) })
    const [entry] = await listEnvironments(fs, HOME)
    expect(await readEnvironment(fs, HOME, entry!.id)).toMatchObject({ target: { cwd: ROOT } })
  })

  it('deletes one entry and says when there is none', async () => {
    const { fs, files } = makeFs()
    const saved = await saveEnvironment(fs, HOME, undefined, () => draft)
    expect(await deleteEnvironment(fs, HOME, 'other')).toBe(false)
    expect(await deleteEnvironment(fs, HOME, saved.id)).toBe(true)
    expect(stored(files).environments).toEqual([])
  })

  it('drops PATH, PATHEXT and names a shell cannot take', async () => {
    const { fs } = makeFs({
      [FILE]: JSON.stringify({ environments: [{ id: 'e', target: { cwd: ROOT }, env: { PATH: 'x', Path: 'y', pathext: 'z', '1B': 'b', N: 3, KEEP: '1' } }] }),
    })
    expect((await readEnvironment(fs, HOME, 'e'))?.env).toEqual({ KEEP: '1' })
  })

  it('a missing file is no environment; a malformed one is refused, not overwritten', async () => {
    expect(await listEnvironments(makeFs().fs, HOME)).toEqual([])
    const { fs, files } = makeFs({ [FILE]: '{ nope' })
    await expect(listEnvironments(fs, HOME)).rejects.toThrow(/not valid JSON/)
    await expect(saveEnvironment(fs, HOME, undefined, () => draft)).rejects.toThrow(/not valid JSON/)
    expect(files.get(FILE)).toBe('{ nope')
  })

  it('compares drive paths without case, and POSIX paths with it', () => {
    expect(folderKey('D:\\Work\\App\\')).toBe(folderKey('d:/work/app'))
    expect(folderKey('/work/App')).not.toBe(folderKey('/work/app'))
  })
})

describe("a session's own copy", () => {
  const copy: SessionEnvironment = { environmentId: 'e1', name: 'dev', cwd: 'D:\\app', folders: ['D:\\lib'], env: { A: '1' } }

  it('counts only in the folder it belongs to', () => {
    expect(sessionEnvironmentFrom({ environment: copy }, 'd:/app/')).toEqual(copy)
    expect(sessionEnvironmentFrom({ environment: copy }, 'D:\\other')).toBeUndefined()
    expect(sessionEnvironmentFrom({ environment: null }, 'D:\\app')).toBeUndefined()
    expect(sessionEnvironmentFrom(undefined, 'D:\\app')).toBeUndefined()
  })

  it('is checked when read: reserved names and junk are dropped', () => {
    const raw = { cwd: ROOT, name: 3, folders: ['/lib', 4], env: { PATH: 'x', A: '1', B: 2 } }
    expect(sessionEnvironmentFrom({ environment: raw }, ROOT)).toEqual({ name: '', cwd: ROOT, folders: ['/lib'], env: { A: '1' } })
  })

  it("gives a starting session its folders, and a sub-agent its owner's", async () => {
    const seed = async (metadata: BrowserSessionMetadata, ownerSessionId?: string) => {
      let state = { permissionRules: { extraWorkspaceRoots: new Map() } } as unknown as WorkingState
      await seedEnvironmentFolders({
        coreState: { setAppState: update => { state = update(state) } },
        projectRoot: 'D:\\app',
        conversationStore: { getSessionMetadata: async () => metadata },
        ownerSessionId,
      })
      return [...(state.permissionRules.extraWorkspaceRoots ?? new Map()).values()]
    }
    expect(await seed({ environment: copy })).toEqual([{ path: 'D:\\lib', source: 'session' }])
    expect(await seed({})).toEqual([])
    setSessionEnvironmentReader(async id => (id === 'owner' ? copy : undefined))
    try {
      expect(await seed({}, 'owner')).toEqual([{ path: 'D:\\lib', source: 'session' }])
    } finally {
      setSessionEnvironmentReader(null)
    }
  })

  it('goes with a fork and a rewind, never with an import', () => {
    const rows = [{ type: 'user', uuid: 'u1', parentUuid: null, sessionId: 's', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: 'hi' } }] as never
    const environmentOf = (as?: 'rewind' | 'import') =>
      buildForkedTranscriptEntries(rows, 'u1', 'new', 1, { environment: copy }, undefined, as ? { as } : undefined)?.meta.metadata.environment
    expect(environmentOf()).toEqual(copy)
    expect(environmentOf('rewind')).toEqual(copy)
    expect(environmentOf('import')).toBeUndefined()
  })
})

describe('the environment bridge actions', () => {
  function rig(initial: Record<string, string> = {}) {
    const { fs, files } = makeFs(initial)
    const copies = new Map<string, SessionEnvironment | null>()
    const started = new Set<string>()
    const roots = new Map([['s1', ROOT], ['s2', ROOT], ['s3', '/work/else']])
    const ctx: SessionEnvironmentContext = {
      fs,
      homeDir: HOME,
      sessionProjectRoot: id => roots.get(id),
      readSessionEnvironment: async id => copies.get(id) ?? undefined,
      writeSessionEnvironment: async (id, next) => void copies.set(id, next),
      sessionHasMessages: id => (roots.has(id) ? started.has(id) : undefined),
    }
    return { fs, files, copies, started, ctx }
  }
  const FIELDS = { name: 'dev', env: { A: '1' }, folders: [ROOT, '/work/lib'] }

  it('a session without an environment shows its folder alone', async () => {
    const { ctx } = rig({ [`${ROOT}/AGENTS.md`]: '# app' })
    expect(await handleSessionEnvironment({ sessionId: 's1' }, ctx)).toEqual({
      projectRoot: ROOT,
      environmentId: null,
      name: null,
      folders: [{ path: ROOT, instructionFile: 'AGENTS.md', instructionExists: true }],
      memoryCount: 0,
      env: {},
    })
    expect(await handleSessionEnvironmentName({ sessionId: 's1' }, ctx)).toEqual({ name: null, environmentId: null, folders: [] })
  })

  it('the early name read answers from the preview, the plain one from the session copy', async () => {
    const { ctx } = rig()
    const coming = { environmentId: 'e1', name: 'dev', cwd: ROOT, folders: ['/work/lib'], env: {} }
    const early = { ...ctx, previewSessionEnvironment: async () => coming }
    expect(await handleSessionEnvironmentName({ sessionId: 's1', early: true }, early)).toEqual({ name: 'dev', environmentId: 'e1', folders: ['/work/lib'] })
    expect(await handleSessionEnvironmentName({ sessionId: 's1' }, early)).toEqual({ name: null, environmentId: null, folders: [] })
  })

  it('binding copies the environment once: a later edit reaches only sessions bound after it', async () => {
    const { ctx, copies } = rig()
    const { id } = await handleWriteEnvironment(FIELDS, ctx)
    expect(await handleEnvironments(ctx)).toMatchObject({ environments: [{ id, name: 'dev', cwd: ROOT }] })
    await handleBindSessionEnvironment({ sessionId: 's1', environmentId: id }, ctx)
    const first = { environmentId: id, name: 'dev', cwd: ROOT, folders: ['/work/lib'], env: { A: '1' } }
    expect(copies.get('s1')).toEqual(first)
    await handleWriteEnvironment({ id, name: 'dev2', env: { A: '2' }, folders: [ROOT] }, ctx)
    expect(copies.get('s1')).toEqual(first)
    await handleBindSessionEnvironment({ sessionId: 's2', environmentId: id }, ctx)
    expect(copies.get('s2')).toEqual({ environmentId: id, name: 'dev2', cwd: ROOT, folders: [], env: { A: '2' } })
  })

  it('binds only an open session without messages that is in the folder; null drops the copy', async () => {
    const { ctx, copies, started } = rig()
    const { id } = await handleWriteEnvironment(FIELDS, ctx)
    const bind = (sessionId: string, environmentId: string | null = id) =>
      handleBindSessionEnvironment({ sessionId, environmentId }, ctx)
    await expect(bind('closed')).rejects.toThrow(/without messages/)
    await expect(bind('s3')).rejects.toThrow(/not in the environment's folder/)
    await expect(bind('s1', 'gone')).rejects.toThrow(/no such environment/)
    started.add('s1')
    await expect(bind('s1')).rejects.toThrow(/without messages/)
    expect(copies.size).toBe(0)
    await bind('s2')
    await bind('s2', null)
    expect(copies.get('s2')).toBeNull()
  })

  it('a save from a session makes a new environment when it has none, and changes that session alone', async () => {
    const { ctx, copies, files } = rig()
    await handleWriteSessionEnvironment({ sessionId: 's1', name: 'dev', env: { A: '1' }, folders: ['D:\\lib'] }, ctx)
    const [entry] = stored(files).environments
    expect(entry).toMatchObject({ name: 'dev', target: { cwd: ROOT, additionalFolders: ['D:\\lib'] }, env: { A: '1' } })
    expect(copies.get('s1')).toEqual({ environmentId: entry.id, name: 'dev', cwd: ROOT, folders: ['D:\\lib'], env: { A: '1' } })
    expect(copies.has('s2')).toBe(false)
  })

  it('a save from a session does not undo what was changed elsewhere since it was bound', async () => {
    const { ctx, copies } = rig()
    const { id } = await handleWriteEnvironment(FIELDS, ctx)
    await handleBindSessionEnvironment({ sessionId: 's1', environmentId: id }, ctx)
    await handleWriteEnvironment({ id, name: 'renamed', env: { A: '9', NEW: 'n' }, folders: [ROOT, '/work/lib', '/work/more'] }, ctx)
    await handleWriteSessionEnvironment({ sessionId: 's1', name: 'dev', env: { A: '1', B: '2' }, folders: ['/work/mine'] }, ctx)
    const saved = await handleEnvironment({ id }, ctx)
    expect(saved).toMatchObject({ name: 'renamed', env: { A: '9', NEW: 'n', B: '2' } })
    expect(saved.folders.map(folder => folder.path)).toEqual([ROOT, '/work/mine', '/work/more'])
    expect(copies.get('s1')).toMatchObject({ name: 'dev', env: { A: '1', B: '2' }, folders: ['/work/mine'] })
  })

  it('a deleted environment leaves the copy; the next save from the session makes a new one', async () => {
    const { ctx, copies } = rig()
    const { id } = await handleWriteEnvironment(FIELDS, ctx)
    await handleBindSessionEnvironment({ sessionId: 's1', environmentId: id }, ctx)
    await handleDeleteEnvironment({ id }, ctx)
    expect(await handleSessionEnvironment({ sessionId: 's1' }, ctx)).toMatchObject({ environmentId: null, name: 'dev', env: { A: '1' } })
    await handleWriteSessionEnvironment({ sessionId: 's1', name: 'dev', env: {}, folders: [] }, ctx)
    const { environments } = await handleEnvironments(ctx)
    expect(environments).toHaveLength(1)
    expect(environments[0]!.id).not.toBe(id)
    expect(copies.get('s1')?.environmentId).toBe(environments[0]!.id)
  })

  it('a save whose session write fails leaves no new environment behind', async () => {
    const { ctx } = rig()
    const failing = { ...ctx, writeSessionEnvironment: async () => Promise.reject(new Error('disk full')) }
    await expect(handleWriteSessionEnvironment({ sessionId: 's1', ...FIELDS, folders: [] }, failing)).rejects.toThrow('disk full')
    expect(await handleEnvironments(ctx)).toEqual({ environments: [] })
  })

  it('several folders without an environment are the session\'s own, in its project folder', async () => {
    const { ctx, copies, files } = rig()
    await handleBindSessionEnvironment({ sessionId: 's1', environmentId: null, folders: ['/work/x', ROOT] }, ctx)
    expect(copies.get('s1')).toMatchObject({ name: '', cwd: ROOT, env: {} })
    expect(copies.get('s1')?.environmentId).toBeUndefined()
    expect(files.has(FILE)).toBe(false)
    await expect(
      handleBindSessionEnvironment({ sessionId: 's1', environmentId: null, folders: ['lib'] }, ctx),
    ).rejects.toThrow(/absolute path/)
  })

  it('a folder of the session alone is marked, and joins the saved environment only when asked', async () => {
    const { ctx, copies } = rig()
    const { id } = await handleWriteEnvironment(FIELDS, ctx)
    await handleBindSessionEnvironment({ sessionId: 's1', environmentId: id }, ctx)
    await handleAddSessionFolders({ sessionId: 's1', folders: ['/work/x'] }, ctx)
    const shown = await handleSessionEnvironment({ sessionId: 's1' }, ctx)
    expect(shown.folders.filter(folder => folder.sessionOnly).map(folder => folder.path)).toEqual(['/work/x'])
    const save = { sessionId: 's1', name: 'dev', env: { A: '1' }, folders: ['/work/lib', '/work/x'] }
    const savedFolders = async () => (await handleEnvironment({ id }, ctx)).folders.map(folder => folder.path)
    await handleWriteSessionEnvironment({ ...save, sessionOnly: ['/work/x'] }, ctx)
    expect(await savedFolders()).toEqual([ROOT, '/work/lib'])
    expect(copies.get('s1')?.folders).toEqual(['/work/lib', '/work/x'])
    await handleWriteSessionEnvironment({ ...save, sessionOnly: [] }, ctx)
    expect(await savedFolders()).toEqual([ROOT, '/work/lib', '/work/x'])
  })

  it('one taken off the recent list stays saved, and an edit does not bring it back', async () => {
    const { ctx } = rig()
    const { id } = await handleWriteEnvironment(FIELDS, ctx)
    const row = async () => (await handleEnvironments(ctx)).environments[0]
    expect((await row())?.lastUsedAt).toBeGreaterThan(0)
    await handleForgetEnvironmentUse({ id }, ctx)
    await handleWriteEnvironment({ id, ...FIELDS }, ctx)
    expect(await row()).toMatchObject({ id, folders: ['/work/lib'], lastUsedAt: 0 })
  })

  it('a folder added to a session stays out of the saved environment', async () => {
    const { ctx, copies, files } = rig()
    await handleAddSessionFolders({ sessionId: 's1', folders: ['/work/x', `${ROOT}/`] }, ctx)
    expect(copies.get('s1')).toEqual({ name: '', cwd: ROOT, folders: ['/work/x'], env: {} })
    expect(files.has(FILE)).toBe(false)
  })

  it('refuses a bad variable name, PATH, a relative folder or no folder, and writes nothing', async () => {
    const { ctx, files } = rig()
    const write = (env: Record<string, string>, folders: string[]) => handleWriteEnvironment({ name: 'x', env, folders }, ctx)
    await expect(write({ 'A;rm': '1' }, [ROOT])).rejects.toThrow(/invalid variable/)
    await expect(write({ Path: 'C:\\tools' }, [ROOT])).rejects.toThrow(/invalid variable/)
    await expect(write({}, ['lib'])).rejects.toThrow(/absolute path/)
    await expect(write({}, [])).rejects.toThrow(/a folder is required/)
    await expect(
      handleWriteSessionEnvironment({ sessionId: 'closed', name: 'x', env: {}, folders: [] }, ctx),
    ).rejects.toThrow(/no project folder/)
    expect(files.size).toBe(0)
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
