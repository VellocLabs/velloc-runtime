/**
 * The last choice of a session type (F-9): a launch by the user starts a new
 * session in the folder and with the environment the last session of its
 * type was set to start with; every other opener takes nothing from it.
 */
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import {
  deleteEnvironment,
  environmentsFilePath,
  readPickedForType,
  rememberPickedForType,
  saveEnvironment,
} from '../settings/projectEnvironment'
import {
  handleBindSessionEnvironment,
  type SessionEnvironmentContext,
} from '../browser/bridge/adapter/memorySessionEnvironment'
import { EnvironmentAtOpen } from '../browser/worker/environmentAtOpen'
import { composeSessionInit } from '../browser/worker/sessionOpenComposer'
import { SessionFrameRouter } from '../browser/worker/SessionFrameRouter'
import { sessionOpenFor } from '../browser/runtimeClient/workerTransportOverConnection'
import { hostEnvironmentOf, sessionOpenBelowFull } from '../browser/runtimeHub/sessionSurface'
import {
  markLastChoiceLaunch,
  noteReusedSession,
  setLastChoiceReapply,
  takeLastChoiceLaunch,
} from '../browser/webview/lastChoiceLaunch'
import { createShellHandleNewSessionFromList } from '../browser/webview/shellSessionsPage'
import { takesLastChoice } from '../utils/conversationStoragePaths'
import type { SessionEnvironment } from '../sessions/sessionEnvironment'

import { createShellHandleLaunchInProject, createShellHandleLaunchThread } from '../browser/webview/shellThreadActions'
import { EMPTY_WORKSPACE_STATE, type WorkspaceState } from '../utils/workspaceState'

const HOME = '/home/u'
const ROOT = '/work/app'

function makeFs() {
  const files = new Map<string, string>()
  const fs: Partial<RuntimeFs> = {
    readFile: vi.fn(async (path: string) => {
      const content = files.get(path)
      if (content === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return content
    }),
    writeFile: vi.fn(async (path: string, data: string | Uint8Array) => {
      files.set(path, typeof data === 'string' ? data : new TextDecoder().decode(data))
    }),
    mkdir: vi.fn(async () => {}),
  }
  return { fs: fs as RuntimeFs, files }
}

const draft = (name: string, cwd = ROOT) => () => ({ name, cwd, env: { A: name }, additionalFolders: [] })
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('the environment picked per type', () => {
  it('is kept with the saved ones, per type, and forgotten on null or when it is deleted', async () => {
    const { fs, files } = makeFs()
    const dev = await saveEnvironment(fs, HOME, undefined, draft('dev'))
    const ops = await saveEnvironment(fs, HOME, undefined, draft('ops'))
    await rememberPickedForType(fs, HOME, 'code', dev.id)
    await rememberPickedForType(fs, HOME, 'agent', ops.id)
    expect((await readPickedForType(fs, HOME, 'code'))?.name).toBe('dev')
    expect((await readPickedForType(fs, HOME, 'agent'))?.name).toBe('ops')
    expect(await readPickedForType(fs, HOME, 'team')).toBeUndefined()
    // A save keeps the record.
    await saveEnvironment(fs, HOME, dev.id, draft('dev2'))
    expect((await readPickedForType(fs, HOME, 'code'))?.name).toBe('dev2')
    await rememberPickedForType(fs, HOME, 'agent', null)
    expect(await readPickedForType(fs, HOME, 'agent')).toBeUndefined()
    await deleteEnvironment(fs, HOME, dev.id)
    expect(await readPickedForType(fs, HOME, 'code')).toBeUndefined()
    expect(JSON.parse(files.get(environmentsFilePath(HOME))!).environments).toHaveLength(1)
  })

  it('a bind records it for the type the session was opened as; chat and an unknown type record nothing', async () => {
    const { fs } = makeFs()
    const dev = await saveEnvironment(fs, HOME, undefined, draft('dev'))
    const types = new Map([['s1', 'agent'], ['s2', 'chat'], ['s3', undefined]])
    const ctx: SessionEnvironmentContext = {
      fs,
      homeDir: HOME,
      sessionProjectRoot: () => ROOT,
      writeSessionEnvironment: async () => {},
      sessionHasMessages: () => false,
      sessionTemplateType: id => types.get(id),
    }
    await handleBindSessionEnvironment({ sessionId: 's2', environmentId: dev.id }, ctx)
    await handleBindSessionEnvironment({ sessionId: 's3', environmentId: dev.id }, ctx)
    expect(await readPickedForType(fs, HOME, 'chat')).toBeUndefined()
    expect(await readPickedForType(fs, HOME, 'agent')).toBeUndefined()
    await handleBindSessionEnvironment({ sessionId: 's1', environmentId: dev.id }, ctx)
    expect((await readPickedForType(fs, HOME, 'agent'))?.id).toBe(dev.id)
    // A plain folder picked after it is the choice now.
    await handleBindSessionEnvironment({ sessionId: 's1', environmentId: null }, ctx)
    expect(await readPickedForType(fs, HOME, 'agent')).toBeUndefined()
  })
})

describe('a new session takes the picked environment', () => {
  async function rig(options: { root?: string; messages?: boolean } = {}) {
    const { fs } = makeFs()
    const dev = await saveEnvironment(fs, HOME, undefined, draft('dev'))
    await rememberPickedForType(fs, HOME, 'code', dev.id)
    let started = () => {}
    const init = new Promise<void>(resolve => (started = resolve))
    const written: Array<[string, SessionEnvironment | null]> = []
    const noted: string[] = []
    const atOpen = new EnvironmentAtOpen({
      fs: () => fs,
      homeDir: () => HOME,
      waitForInit: () => init,
      projectRoot: () => options.root ?? `${ROOT}\\`,
      hasMessages: () => options.messages ?? false,
      write: async (id, copy) => void written.push([id, copy]),
      noteFolder: async path => void noted.push(path),
    })
    return { fs, dev, atOpen, started, written, noted }
  }

  it('once the session runs in its folder, and readers wait for the copy', async () => {
    const { dev, atOpen, started, written } = await rig()
    atOpen.start('s1', 'code')
    let settled = false
    void atOpen.settled('s1').then(() => (settled = true))
    await flush()
    expect(settled).toBe(false)
    started()
    await atOpen.settled('s1')
    expect(written).toEqual([['s1', { environmentId: dev.id, name: 'dev', cwd: ROOT, folders: [], env: { A: 'dev' } }]])
    await expect(atOpen.settled('other')).resolves.toBeUndefined()
  })

  it('a launch that takes none makes its folder recent; one that takes the pick does not', async () => {
    for (const [type, expected] of [['agent', [`${ROOT}\\`]], ['code', []]] as const) {
      const { atOpen, started, noted } = await rig()
      atOpen.start('s1', type)
      started()
      await atOpen.settled('s1')
      expect(noted).toEqual(expected)
    }
  })

  it('takes a pick that reached the file while the session was starting', async () => {
    const { fs, dev, atOpen, started, written } = await rig()
    atOpen.start('s1', 'agent')
    await flush()
    await rememberPickedForType(fs, HOME, 'agent', dev.id)
    started()
    await atOpen.settled('s1')
    expect(written.map(([, copy]) => copy?.environmentId)).toEqual([dev.id])
  })

  it('waits for the session to be built before it looks at its folder', async () => {
    const { dev, atOpen, started, written } = await rig()
    let built = () => {}
    atOpen.start('s1', 'code', false, new Promise<void>(resolve => (built = resolve)))
    started()
    await flush()
    expect(written).toEqual([])
    built()
    await atOpen.settled('s1')
    expect(written.map(([, copy]) => copy?.environmentId)).toEqual([dev.id])
  })

  it('a reused session drops the copy it has when there is none to give', async () => {
    for (const [options, type] of [[{ root: '/work/else' }, 'code'], [{}, 'agent']] as const) {
      const { atOpen, started, written } = await rig(options)
      atOpen.start('s1', type, true)
      started()
      await atOpen.settled('s1')
      expect(written).toEqual([['s1', null]])
    }
    const { atOpen, started, written } = await rig({ messages: true })
    atOpen.start('s1', 'code', true)
    started()
    await atOpen.settled('s1')
    expect(written).toEqual([])
  })

  it('not in another folder, not once it has messages, and not for a type with no pick', async () => {
    for (const options of [{ root: '/work/else' }, { messages: true }]) {
      const { atOpen, started, written } = await rig(options)
      atOpen.start('s1', 'code')
      started()
      await atOpen.settled('s1')
      expect(written).toEqual([])
    }
    const { atOpen, started, written } = await rig()
    atOpen.start('s1', 'agent')
    started()
    await atOpen.settled('s1')
    expect(written).toEqual([])
  })
})

describe('the early read of a session still starting', () => {
  async function rig(options: { root?: string; messages?: boolean } = {}) {
    const { fs } = makeFs()
    const dev = await saveEnvironment(fs, HOME, undefined, draft('dev'))
    await rememberPickedForType(fs, HOME, 'code', dev.id)
    let started = () => {}
    const init = new Promise<void>(resolve => (started = resolve))
    const atOpen = new EnvironmentAtOpen({
      fs: () => fs,
      homeDir: () => HOME,
      waitForInit: () => init,
      projectRoot: () => options.root ?? ROOT,
      hasMessages: () => options.messages ?? false,
      write: async () => {},
    })
    return { dev, atOpen, started }
  }

  it('names the picked environment before the session has started', async () => {
    const { dev, atOpen, started } = await rig()
    atOpen.start('s1', 'code')
    let settled = false
    void atOpen.settled('s1').then(() => (settled = true))
    const coming = await atOpen.preview('s1')
    expect(settled).toBe(false)
    expect(coming?.environmentId).toBe(dev.id)
    expect(coming?.name).toBe('dev')
    started()
    await atOpen.settled('s1')
    await expect(atOpen.preview('s1')).resolves.toBeUndefined()
  })

  it('names none for another folder, a session with messages, a type with no pick, or no copy being made', async () => {
    for (const options of [{ root: '/work/else' }, { messages: true }]) {
      const { atOpen } = await rig(options)
      atOpen.start('s1', 'code')
      await expect(atOpen.preview('s1')).resolves.toBeUndefined()
    }
    const { atOpen } = await rig()
    atOpen.start('s1', 'agent')
    await expect(atOpen.preview('s1')).resolves.toBeUndefined()
    await expect(atOpen.preview('other')).resolves.toBeUndefined()
  })
})

describe('session.open for a launch by the user', () => {
  const HOST = { cwd: '/nexus', locale: 'en', hostMode: 'nexus' }
  const compose = (open: Parameters<typeof composeSessionInit>[0]['open']) =>
    composeSessionInit({ open, hostEnvironment: HOST as never, lastInitTemplate: null })

  it('takes the last folder of any type but chat, and the type whose pick it copies', () => {
    expect(compose({ sessionId: 's', templateType: 'agent', lastChoice: true }))
      .toMatchObject({ needsLastFolderFor: 'agent', lastChoiceFor: 'agent' })
    // The launcher's agent names no type: the runtime builds the default one.
    expect(compose({ sessionId: 's', lastChoice: true }))
      .toMatchObject({ needsLastFolderFor: 'agent', lastChoiceFor: 'agent' })
    expect(compose({ sessionId: 's', templateType: 'agent' }))
      .toMatchObject({ needsLastFolderFor: null, lastChoiceFor: null })
    expect(compose({ sessionId: 's', templateType: 'chat', lastChoice: true }))
      .toMatchObject({ needsLastFolderFor: null, lastChoiceFor: null })
    // A launch from a project keeps its folder and may still take the pick.
    expect(compose({ sessionId: 's', templateType: 'agent', lastChoice: true, projectRoot: ROOT }))
      .toMatchObject({ payload: { projectRoot: ROOT }, needsLastFolderFor: null, lastChoiceFor: 'agent' })
    expect(takesLastChoice('team')).toBe(true)
    expect(takesLastChoice(undefined)).toBe(false)
  })

  it('moves a reused session from the folder it has to the last one', () => {
    const composed = composeSessionInit({
      open: { sessionId: 's', templateType: 'agent', lastChoice: true, reinit: true },
      hostEnvironment: HOST as never,
      lastInitTemplate: null,
      persisted: { projectRoot: '/work/old' },
    })
    expect(composed).toMatchObject({ needsLastFolderFor: 'agent', lastChoiceFor: 'agent' })
    expect((composed.payload as { projectRoot?: string }).projectRoot).toBeUndefined()
  })

  it('below full scope the last choice is dropped and a named folder must be known', async () => {
    const known = async () => [ROOT]
    await expect(sessionOpenBelowFull({ sessionId: 's', lastChoice: true }, known)).resolves.toEqual({ sessionId: 's' })
    await expect(sessionOpenBelowFull({ sessionId: 's', projectRoot: `${ROOT}/` }, known))
      .resolves.toEqual({ sessionId: 's', projectRoot: ROOT })
    await expect(sessionOpenBelowFull({ sessionId: 's', projectRoot: '/etc' }, known)).rejects.toMatchObject({ code: 'forbidden_scope' })
  })

  it('the flag rides session.open, never the host environment', () => {
    const open = sessionOpenFor({ welcome: undefined } as never, { sessionId: 's', templateType: 'code', startFromLastChoice: true } as never)
    expect(open).toMatchObject({ lastChoice: true })
    expect(hostEnvironmentOf({ cwd: '/nexus', startFromLastChoice: true } as never)).toEqual({ cwd: '/nexus' })
  })

  function routerRig(options: { exists?: boolean } = {}) {
    const start = vi.fn()
    const handled: unknown[] = []
    const summaries = new Map([['stored', { projectRoot: ROOT }]])
    let workspace: WorkspaceState = { ...EMPTY_WORKSPACE_STATE, lastFolderByType: { agent: ROOT } }
    const router = new SessionFrameRouter({
      panelOfSession: new Map(),
      runtimeHub: {
        workspace: {
          current: async () => workspace,
          update: async (transition: (state: WorkspaceState) => WorkspaceState) => (workspace = transition(workspace)),
        },
      },
      getFsSummaries: () => ({ peek: (id: string) => summaries.get(id) }),
      getHostEnvironment: () => HOST,
      getLastInitTemplate: () => null,
      getInitOrchestrator: () => ({ handle: (_port: unknown, message: unknown) => void handled.push(message) }),
      startEnvironmentAtOpen: start,
      folderExists: async () => options.exists ?? true,
    } as unknown as ConstructorParameters<typeof SessionFrameRouter>[0])
    return { router, start, handled, last: () => workspace.lastFolderByType }
  }
  const port = {} as MessagePort

  it('copies the pick into a launched session once it is built, replacing what a reused one has', async () => {
    const { router, start, handled } = routerRig()
    await router.openSession(port, { sessionId: 'new', templateType: 'agent', lastChoice: true })
    await router.openSession(port, { sessionId: 'plain', templateType: 'agent' })
    await router.openSession(port, { sessionId: 'stored', templateType: 'agent', lastChoice: true })
    await router.openSession(port, { sessionId: 'again', templateType: 'agent', lastChoice: true, restored: true })
    await router.openSession(port, { sessionId: 'reused', templateType: 'agent', lastChoice: true, reinit: true })
    const built = expect.any(Promise)
    expect(start.mock.calls).toEqual([
      ['new', 'agent', false, built],
      ['stored', 'agent', true, built],
      ['reused', 'agent', true, built],
    ])
    expect(handled[0]).toMatchObject({ payload: { projectRoot: ROOT } })
    expect((handled[1] as { payload: { projectRoot?: string } }).payload.projectRoot).toBeUndefined()
  })

  it('passes over a last folder that is no longer there', async () => {
    const { router, handled } = routerRig({ exists: false })
    await router.openSession(port, { sessionId: 'new', templateType: 'agent', lastChoice: true })
    expect((handled[0] as { payload: { projectRoot?: string } }).payload.projectRoot).toBeUndefined()
  })
})

describe('the folder a launch starts in', () => {
  const port = {} as MessagePort
  it('is recorded from a rebind or a launch in a project, for the type the runtime builds; never for chat', async () => {
    const workspace = { current: async () => EMPTY_WORKSPACE_STATE, update: vi.fn(async (_transition: (state: WorkspaceState) => WorkspaceState) => EMPTY_WORKSPACE_STATE) }
    const router = new SessionFrameRouter({
      panelOfSession: new Map(),
      runtimeHub: { workspace },
      getFsSummaries: () => ({ peek: () => undefined }),
      getHostEnvironment: () => ({ cwd: '/nexus', hostMode: 'nexus' }),
      getLastInitTemplate: () => null,
      getInitOrchestrator: () => ({ handle: () => {} }),
    } as unknown as ConstructorParameters<typeof SessionFrameRouter>[0])
    const recorded = () => workspace.update.mock.calls.map(([transition]) => transition(EMPTY_WORKSPACE_STATE).lastFolderByType)
    await router.openSession(port, { sessionId: 'a', reinit: true, projectRoot: ROOT })
    await router.openSession(port, { sessionId: 'b', templateType: 'code', lastChoice: true, projectRoot: '/work/b' })
    await router.openSession(port, { sessionId: 'c', templateType: 'chat', reinit: true, projectRoot: ROOT })
    await router.openSession(port, { sessionId: 'd', templateType: 'code', projectRoot: ROOT })
    await router.openSession(port, { sessionId: 'e', templateType: 'agent', lastChoice: true })
    expect(recorded()).toEqual([{ agent: ROOT }, { code: '/work/b' }])
  })
})

describe('the page', () => {
  it('marks a launch from the launcher or a project, never a CLI one or a plain open', () => {
    const ids = ['a', 'b', 'c']
    const openNewSession = vi.fn(() => ids.shift()!)
    createShellHandleLaunchThread(vi.fn(), openNewSession)('agent')
    createShellHandleLaunchInProject(openNewSession)(ROOT, 'code')
    expect(takeLastChoiceLaunch('a')).toBe(true)
    expect(takeLastChoiceLaunch('a')).toBe(false)
    expect(takeLastChoiceLaunch('b')).toBe(true)
    expect(takeLastChoiceLaunch('c')).toBe(false)
    markLastChoiceLaunch('d')
    expect(takeLastChoiceLaunch('d')).toBe(true)
  })

  it('marks the sidebar new session, which is the Agent launcher', () => {
    createShellHandleNewSessionFromList(vi.fn(), () => 'n')()
    expect(takeLastChoiceLaunch('n')).toBe(true)
  })

  it('re-inits a reused empty session from the last choice instead of marking it', () => {
    const reapply = vi.fn((id: string) => id !== 'cold')
    setLastChoiceReapply(reapply)
    try {
      noteReusedSession('warm')
      markLastChoiceLaunch('warm')
      expect(reapply).toHaveBeenCalledWith('warm')
      expect(takeLastChoiceLaunch('warm')).toBe(false)
      // A reused session with no client yet takes it from its first init payload.
      noteReusedSession('cold')
      markLastChoiceLaunch('cold')
      expect(takeLastChoiceLaunch('cold')).toBe(true)
      // A note is for the launch that follows it only.
      noteReusedSession('stale')
      markLastChoiceLaunch('other')
      markLastChoiceLaunch('stale')
      expect(reapply).toHaveBeenCalledTimes(2)
      expect(takeLastChoiceLaunch('stale')).toBe(true)
    } finally {
      setLastChoiceReapply(null)
    }
  })
})
