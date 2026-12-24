/**
 * The host shell tools under the write guard (F-45 G20, G24, G4): which calls
 * reach the host with `guard`, on the shell tool and on a background spawn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EXEC_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import type { HostedToolDefinition } from '../../browser/bridge/protocol/manifest'
import { EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE } from '../../browser/bridge/protocol/shellGuard'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import type { ShellAdmission } from '../../permissions/confinementPolicy'
import { setSessionEnvironmentReader } from '../../sessions/sessionEnvironment'
import { wipeSettingsMemos } from '../../settings/settingsStore'
import { configureGuardEnvironment } from '../../shellGuard/guardEnvironmentHolder'
import { configureShellSandboxService } from '../../shellSandbox/shellSandboxHolder'
import { ShellSandboxService } from '../../shellSandbox/ShellSandboxService'
import { setSubAgentController, type SubAgentController } from '../../team/subAgentController'
import { buildHostTools } from '../../toolkit/builtin/host/hostTools'
import {
  setBackgroundShellSink,
  setBackgroundShellSpawner,
  type BackgroundShellSpawnRequest,
} from '../../toolkit/run/backgroundShellSink'
import type { ToolCallContext } from '../../toolkit/toolCallContext'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'

const PROJECT = 'C:\\Users\\me\\project'
const SESSION = 'sess-host-guard'
const HOME = '/home/u'
const TEMP = 'C:\\Users\\me\\AppData\\Local\\Temp'
const ENV = { TEMP, USERPROFILE: 'C:\\Users\\me' }

let settingsText: string | undefined

const fs = {
  async readFile(path: string) {
    if (settingsText === undefined || !path.replace(/\\/g, '/').endsWith('/.velloc/settings.json')) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    return settingsText
  },
} as unknown as RuntimeFs

function shellTool(name: 'Bash' | 'PowerShell' = 'PowerShell') {
  const [tool] = buildHostTools([
    { name, description: 'd', parameters: { type: 'object', properties: {} } } as unknown as HostedToolDefinition,
  ])
  return tool!
}

function contextFor(callTool: (req: unknown) => Promise<unknown>, mode: string): ToolCallContext {
  return {
    options: {
      cwd: PROJECT,
      projectRoot: PROJECT,
      sessionId: SESSION,
      homeDir: HOME,
      fsOperations: fs,
      mainLoopModel: 'm',
      mainLoopProviderId: 'p',
    },
    readFileState: new Map(),
    platformCapabilities: { browser: { callTool } },
    readAppState: () => ({ permissionRules: { mode, extraWorkspaceRoots: new Map([['D:\\shared', {}]]) } }),
  } as unknown as ToolCallContext
}

type CallFn = (
  input: unknown,
  context: ToolCallContext,
  canUseTool?: unknown,
  parent?: unknown,
  onProgress?: unknown,
  invocation?: { toolCallId: string; shellAdmission?: ShellAdmission },
) => Promise<{ data: unknown }>

function run(
  callTool: (req: unknown) => Promise<unknown>,
  admission: ShellAdmission | undefined,
  input: Record<string, unknown> = { command: 'npm test' },
  mode = 'acceptEdits',
) {
  return (shellTool().call as unknown as CallFn)(input, contextFor(callTool, mode), undefined, undefined, undefined, {
    toolCallId: 'call-1',
    ...(admission ? { shellAdmission: admission } : {}),
  })
}

const argsOf = (spy: { mock: { calls: unknown[][] } }): Record<string, unknown> =>
  (spy.mock.calls[0]![0] as { args: Record<string, unknown> }).args

const answered = () => vi.fn(async () => ({ output: 'ok', exit_code: 0 }))

beforeEach(() => {
  wipeSettingsMemos()
  settingsText = undefined
  setHostPrimitives([EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE])
  configureGuardEnvironment(() => ENV)
})

afterEach(() => {
  wipeSettingsMemos()
  configureGuardEnvironment(null)
  configureShellSandboxService(null)
  setHostPrimitives(undefined)
  setSessionEnvironmentReader(null)
  setSubAgentController(null)
  setBackgroundShellSpawner(null)
  setBackgroundShellSink(null)
})

describe('a call acceptEdits ran without an ask', () => {
  it.each([['acceptEditsWrite'], ['guardAutoRun'], ['sandboxAutoRun']] as Array<[ShellAdmission]>)(
    'reaches the host with the guard when admitted as %s',
    async admission => {
      const spy = answered()
      await run(spy, admission)
      const guard = argsOf(spy).guard as { session_id: string; allow: string[] }
      expect(guard.session_id).toBe(SESSION)
      expect(guard.allow.slice(0, 2)).toEqual([PROJECT, 'D:\\shared'])
      expect(guard.allow).toContain(TEMP)
      expect(argsOf(spy)).not.toHaveProperty('confinement')
    },
  )

  describe('with a folder the person named that does not exist yet', () => {
    const missing = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    const guardedRun = async (environment: Record<string, string>, root: string, folders: string[], existing: string[] = []) => {
      settingsText = JSON.stringify({ version: 1, shellGuard: { allowWrite: folders } })
      configureGuardEnvironment(() => environment)
      const mkdir = vi.fn(async (_path: string) => {})
      const stat = vi.fn(async (path: string) => {
        if (!existing.includes(path)) throw missing
        return {}
      })
      const spy = answered()
      const context = contextFor(spy, 'acceptEdits')
      Object.assign(context.options, { cwd: root, projectRoot: root, fsOperations: { ...fs, stat, mkdir } })
      Object.assign(context, { readAppState: () => ({ permissionRules: { mode: 'acceptEdits', extraWorkspaceRoots: new Map() } }) })
      await (shellTool('Bash').call as unknown as CallFn)({ command: 'make' }, context, undefined, undefined, undefined, {
        toolCallId: 'call-1', shellAdmission: 'acceptEditsWrite',
      })
      expect(argsOf(spy).guard).toBeDefined()
      return mkdir.mock.calls.map(([path]) => path)
    }

    it('makes it on a POSIX host, and none of the generated defaults', async () => {
      expect(await guardedRun({ HOME: '/home/me' }, '/home/me/p', ['/srv/new/out', '/srv/old', '/srv/any-*'], ['/srv/old'])).toEqual(['/srv/new/out'])
    })

    it('makes nothing on a Windows host', async () => {
      expect(await guardedRun(ENV, PROJECT, ['D:\\new'])).toEqual([])
    })
  })

  it('moves a default only by a variable the shell gets (G28)', async () => {
    const NPM = 'C:\\Users\\me\\AppData\\Local\\npm-cache'
    const base = { ...ENV, LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }
    configureGuardEnvironment(() => ({ ...base, npm_config_cache: 'C:\\npm\\cache' }))
    const hostOnly = answered()
    await run(hostOnly, 'acceptEditsWrite')
    expect((argsOf(hostOnly).guard as { allow: string[] }).allow).toContain(NPM)
    expect((argsOf(hostOnly).guard as { allow: string[] }).allow).not.toContain('C:\\npm\\cache')

    configureGuardEnvironment(() => base)
    setSessionEnvironmentReader(async id =>
      id === SESSION ? { name: 'dev', cwd: PROJECT, folders: [], env: { npm_config_cache: 'E:\\npm' } } : undefined)
    setHostPrimitives([EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE, 'exec.sessionEnv'])
    const passed = answered()
    await run(passed, 'acceptEditsWrite')
    expect(argsOf(passed)).toHaveProperty('session_env')
    expect((argsOf(passed).guard as { allow: string[] }).allow).toContain('E:\\npm')
    expect((argsOf(passed).guard as { allow: string[] }).allow).not.toContain(NPM)

    // A host that takes no session environment never gives the shell the variable.
    setHostPrimitives([EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE])
    const dropped = answered()
    await run(dropped, 'acceptEditsWrite')
    expect(argsOf(dropped)).not.toHaveProperty('session_env')
    expect((argsOf(dropped).guard as { allow: string[] }).allow).toContain(NPM)
  })

  it('takes the folders the user settings add', async () => {
    settingsText = JSON.stringify({ version: 1, shellGuard: { allowWrite: ['F:\\builds'] } })
    const spy = answered()
    await run(spy, 'acceptEditsWrite')
    expect((argsOf(spy).guard as { allow: string[] }).allow).toContain('F:\\builds')
  })

  it('runs unguarded with the switch off, on a host without the guard, or with no environment', async () => {
    const cases: Array<() => void> = [
      () => {
        settingsText = JSON.stringify({ version: 1, shellGuard: { enabled: false } })
      },
      () => setHostPrimitives([SPAWN_GUARD_PRIMITIVE]),
      () => configureGuardEnvironment(null),
    ]
    for (const arrange of cases) {
      wipeSettingsMemos()
      arrange()
      const spy = answered()
      const result = await run(spy, 'acceptEditsWrite')
      expect(argsOf(spy)).not.toHaveProperty('guard')
      expect(result.data).toMatchObject({ output: 'ok' })
      settingsText = undefined
      setHostPrimitives([EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE])
      configureGuardEnvironment(() => ENV)
    }
  })
})

describe('every other call', () => {
  it.each([['personApproved'], ['allowRule'], ['readOnly'], ['other'], [undefined]] as Array<[ShellAdmission | undefined]>)(
    'runs unguarded when admitted as %s',
    async admission => {
      const spy = answered()
      await run(spy, admission)
      expect(argsOf(spy)).not.toHaveProperty('guard')
    },
  )

  it.each([['bypassPermissions'], ['dontAsk']])('runs unguarded in %s mode', async mode => {
    const spy = answered()
    await run(spy, 'acceptEditsWrite', { command: 'npm test' }, mode)
    expect(argsOf(spy)).not.toHaveProperty('guard')
  })

  it.each([['default'], ['plan']])('stays guarded after a switch to %s mode', async mode => {
    const spy = answered()
    await run(spy, 'guardAutoRun', { command: 'npm test' }, mode)
    expect((argsOf(spy).guard as { session_id: string }).session_id).toBe(SESSION)
  })

  it('never carries a guard the model wrote', async () => {
    const own = { session_id: 'x', allow: ['C:\\'] }
    const spy = answered()
    await run(spy, 'personApproved', { command: 'npm test', guard: own })
    expect(argsOf(spy)).not.toHaveProperty('guard')
    const held = answered()
    await run(held, 'acceptEditsWrite', { command: 'npm test', guard: own })
    expect((argsOf(held).guard as { session_id: string }).session_id).toBe(SESSION)
  })
})

describe('with the sandbox in effect', () => {
  it('confines the call and sends no guard', async () => {
    const service = new ShellSandboxService({
      host: {
        backend: async () =>
          ({
            id: 'test-backend',
            available: true,
            unavailableReason: '',
            levels: ['workspace-write'],
            unsupportedShells: ['bash'],
            enforcement: 'partial',
            confines: { writes: true, reads: false, network: false },
            preparation: 'instant',
            gaps: [],
            denialSignatures: ['Access is denied'],
            modelNotes: [],
            tempVariables: ['TMP', 'TEMP'],
          }) as never,
        readiness: async () => ({ prepared: true }),
        prepare: () => new Promise<never>(() => {}),
        revoke: () => new Promise<never>(() => {}),
        cancelPrepare: async () => {},
      },
      readEnabled: async () => true,
      writeEnabled: async () => {},
    })
    await service.load()
    configureShellSandboxService(service)
    service.projectOpened(PROJECT, SESSION)
    await service.settledSoon(PROJECT, 20)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE, EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE])
    const spy = answered()
    await run(spy, 'acceptEditsWrite')
    expect(argsOf(spy).confinement).toMatchObject({ level: 'workspace-write' })
    expect(argsOf(spy)).not.toHaveProperty('guard')
  })
})

describe('a command the worker starts in the background', () => {
  const controller = (): SubAgentController =>
    ({
      getSnapshot: () => null,
      waitForCompletion: async () => null,
      stop: () => ({ status: 'not_found' }),
      resume: () => ({ ok: false, reason: 'not_found' }),
      list: () => [],
      acknowledgeResult: () => {},
    }) as unknown as SubAgentController

  function withSpawner() {
    const spawn = vi.fn(async (_req: BackgroundShellSpawnRequest) => ({ shellId: 'persist-1' }))
    setBackgroundShellSpawner({ canSpawn: () => true, spawn })
    setBackgroundShellSink(() => {})
    setSubAgentController(controller())
    return spawn
  }

  it('carries the guard on the spawn', async () => {
    const spawn = withSpawner()
    const callTool = vi.fn(async () => ({ output: 'host must not run it' }))
    await run(callTool, 'acceptEditsWrite', { command: 'npm run build', run_in_background: true })
    expect(callTool).not.toHaveBeenCalled()
    expect(spawn.mock.calls[0]![0].guard).toMatchObject({ session_id: SESSION, allow: expect.arrayContaining([PROJECT]) })
  })

  it('runs the spawn unguarded where the host guards only the shell tool', async () => {
    setHostPrimitives([EXEC_GUARD_PRIMITIVE])
    const spawn = withSpawner()
    await run(vi.fn(), 'acceptEditsWrite', { command: 'npm run build', run_in_background: true })
    expect(spawn.mock.calls[0]![0]).not.toHaveProperty('guard')
  })
})
