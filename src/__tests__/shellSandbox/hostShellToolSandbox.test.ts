/**
 * The host shell tools under the sandbox (F-44): what reaches the host and
 * what the model reads, with the setting off and on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EXEC_CONFINEMENT_PRIMITIVE, SPAWN_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import type { HostedToolDefinition } from '../../browser/bridge/protocol/manifest'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import type { ShellAdmission } from '../../permissions/confinementPolicy'
import { forgetSandboxDenialsForTesting, recalledSandboxDenial } from '../../shellSandbox/shellCallConfinement'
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

const PROJECT = 'C:\\Users\\me\\project'
const SESSION = 'sess-host-sandbox'

function shellTool(name: 'Bash' | 'PowerShell' = 'PowerShell') {
  const [tool] = buildHostTools([
    { name, description: 'd', parameters: { type: 'object', properties: {} } } as unknown as HostedToolDefinition,
  ])
  return tool!
}

function contextFor(callTool: (req: unknown) => Promise<unknown>, mode = 'acceptEdits'): ToolCallContext {
  return {
    options: { cwd: PROJECT, projectRoot: PROJECT, sessionId: SESSION, mainLoopModel: 'm', mainLoopProviderId: 'p' },
    readFileState: new Map(),
    platformCapabilities: { browser: { callTool } },
    readAppState: () => ({ permissionRules: { mode } }),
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
  input: Record<string, unknown> = { command: 'mkdir build' },
  name: 'Bash' | 'PowerShell' = 'PowerShell',
  mode = 'acceptEdits',
) {
  return (shellTool(name).call as unknown as CallFn)(input, contextFor(callTool, mode), undefined, undefined, undefined, {
    toolCallId: 'call-1',
    ...(admission ? { shellAdmission: admission } : {}),
  })
}

/**
 * Installs a loaded service with the test project opened by the test session;
 * its backend needs no preparation unless `prepare` is given.
 */
async function installSandbox(
  enabled: boolean,
  options: { prepare?: () => Promise<never>; backend?: Record<string, unknown> } = {},
): Promise<void> {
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
          preparation: options.prepare ? 'persistent' : 'instant',
          gaps: [],
          denialSignatures: ['Access is denied'],
          modelNotes: [],
          tempVariables: ['TMP', 'TEMP'],
          ...options.backend,
        }) as never,
      readiness: async () => ({ prepared: !options.prepare }),
      prepare: options.prepare ?? (() => new Promise<never>(() => {})),
      revoke: () => new Promise<never>(() => {}),
      cancelPrepare: async () => {},
    },
    readEnabled: async () => enabled,
    writeEnabled: async () => {},
  })
  await service.load()
  configureShellSandboxService(service)
  service.projectOpened(PROJECT, SESSION)
  await service.settledSoon(PROJECT, 20)
}

const argsOf = (spy: { mock: { calls: unknown[][] } }): Record<string, unknown> =>
  (spy.mock.calls[0]![0] as { args: Record<string, unknown> }).args

afterEach(() => {
  configureShellSandboxService(null)
  setHostPrimitives(undefined)
  setSubAgentController(null)
  setBackgroundShellSpawner(null)
  setBackgroundShellSink(null)
  forgetSandboxDenialsForTesting()
})

describe('with the setting off', () => {
  it('sends the same call and returns the same result as without the feature', async () => {
    const answer = { output: 'Access is denied', exit_code: 1 }
    const bare = vi.fn(async () => ({ ...answer }))
    const bareResult = await run(bare, 'acceptEditsWrite')

    await installSandbox(false)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE, SPAWN_CONFINEMENT_PRIMITIVE])
    const off = vi.fn(async () => ({ ...answer }))
    const offResult = await run(off, 'acceptEditsWrite')

    expect(off.mock.calls).toEqual(bare.mock.calls)
    expect(offResult).toEqual(bareResult)
    expect(argsOf(off)).not.toHaveProperty('confinement')
    expect(JSON.stringify(offResult)).not.toContain('confinement')
    expect(JSON.stringify(offResult)).not.toContain('[sandbox]')
  })
})

describe('with the setting on', () => {
  it('runs a command acceptEdits admitted with the policy, and records the facts', async () => {
    await installSandbox(true)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
    const spy = vi.fn(async () => ({ output: 'made', exit_code: 0 }))
    const result = await run(spy, 'acceptEditsWrite')
    expect(argsOf(spy).confinement).toEqual({
      level: 'workspace-write',
      workspace_root: PROJECT,
      session_id: SESSION,
    })
    expect(result.data).toMatchObject({
      output: 'made',
      exit_code: 0,
      confinement: { level: 'workspace-write', denied: false, setupFailed: false },
    })
  })

  it.each<[ShellAdmission | undefined]>([['personApproved'], ['allowRule'], ['readOnly'], [undefined]])(
    'runs a call admitted as %s without a policy, at level none',
    async admission => {
      await installSandbox(true)
      setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
      const spy = vi.fn(async () => ({ output: 'Access is denied', exit_code: 1 }))
      const result = await run(spy, admission)
      expect(argsOf(spy)).not.toHaveProperty('confinement')
      expect(result.data).toEqual({
        output: 'Access is denied',
        exit_code: 1,
        confinement: { level: 'none', denied: false, setupFailed: false },
      })
    },
  )

  it('never sends the escalation arguments, or a policy the model wrote, to the host', async () => {
    await installSandbox(true)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
    const spy = vi.fn(async () => ({ output: 'ok', exit_code: 0 }))
    await run(spy, 'personApproved', {
      command: 'npm ci',
      unconfined: true,
      unconfined_reason: 'needs the global cache',
      confinement: { level: 'none' },
    })
    expect(argsOf(spy)).toMatchObject({ command: 'npm ci' })
    expect(argsOf(spy)).not.toHaveProperty('unconfined')
    expect(argsOf(spy)).not.toHaveProperty('unconfined_reason')
    expect(argsOf(spy)).not.toHaveProperty('confinement')
  })

  it('appends the note to a sandbox-denied result and keeps the denied line', async () => {
    await installSandbox(true)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
    const spy = vi.fn(async () => ({ output: 'mkdir : Access is denied', exit_code: 1 }))
    const { data } = (await run(spy, 'acceptEditsWrite', { command: 'mkdir C:\\other' })) as {
      data: { output: string; confinement: unknown }
    }
    expect(data.output.startsWith('mkdir : Access is denied\n\n[sandbox] ')).toBe(true)
    expect(data.confinement).toEqual({ level: 'workspace-write', denied: true, setupFailed: false })
    expect(recalledSandboxDenial(SESSION, 'mkdir C:\\other')).toBe('mkdir : Access is denied')
  })

  it('runs a command the auto-run admitted with the policy', async () => {
    await installSandbox(true)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
    const spy = vi.fn(async () => ({ output: '10.9.0', exit_code: 0 }))
    const result = await run(spy, 'sandboxAutoRun', { command: 'npm --version' })
    expect(argsOf(spy).confinement).toEqual({
      level: 'workspace-write',
      workspace_root: PROJECT,
      session_id: SESSION,
    })
    expect(result.data).toMatchObject({
      output: '10.9.0',
      confinement: { level: 'workspace-write', denied: false, setupFailed: false },
    })
  })

  const notInEffect: Array<[string, () => Promise<void>]> = [
    ['a host that takes no policy', async () => installSandbox(true)],
    [
      'a backend that is not available',
      async () => {
        await installSandbox(true, { backend: { available: false, unavailableReason: 'integrity-unsupported' } })
        setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
      },
    ],
  ]

  it.each(notInEffect)('runs what acceptEdits admitted as with the setting off with %s', async (_name, arrange) => {
    const answer = { output: 'Access is denied', exit_code: 1 }
    const bare = vi.fn(async () => ({ ...answer }))
    const bareResult = await run(bare, 'acceptEditsWrite')
    await arrange()
    const spy = vi.fn(async () => ({ ...answer }))
    const result = await run(spy, 'acceptEditsWrite')
    expect(spy.mock.calls).toEqual(bare.mock.calls)
    expect(result).toEqual(bareResult)
    expect(JSON.stringify(result)).not.toContain('confinement')
  })

  it.each(notInEffect)('does not run a command the auto-run admitted with %s', async (_name, arrange) => {
    await arrange()
    const spy = vi.fn(async () => ({ output: 'ran unconfined', exit_code: 0 }))
    const result = await run(spy, 'sandboxAutoRun', { command: 'npm test' })
    expect(spy).not.toHaveBeenCalled()
    expect(result.data).toMatchObject({
      exit_code: 1,
      confinement: { level: 'workspace-write', denied: false, setupFailed: true },
    })
    expect((result.data as { output: string }).output).toContain('[sandbox] The command was not run.')
  })

  it('runs a call through a shell the backend cannot confine without a policy, and refuses it from the auto-run', async () => {
    await installSandbox(true)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
    const spy = vi.fn(async () => ({ output: 'made', exit_code: 0 }))
    const ran = await run(spy, 'acceptEditsWrite', { command: 'mkdir build' }, 'Bash')
    expect(argsOf(spy)).not.toHaveProperty('confinement')
    expect(ran.data).toMatchObject({ output: 'made', confinement: { level: 'none', denied: false, setupFailed: false } })

    const refusedSpy = vi.fn(async () => ({ output: 'ran unconfined', exit_code: 0 }))
    const refused = await run(refusedSpy, 'sandboxAutoRun', { command: 'npm test' }, 'Bash')
    expect(refusedSpy).not.toHaveBeenCalled()
    expect((refused.data as { output: string }).output).toContain('cannot confine this shell')
  })

  it('reports a start the host refused as a setup failure, from a thrown error or an answer', async () => {
    await installSandbox(true)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
    const thrown = await run(
      vi.fn(async () => {
        throw new Error('WORKSPACE_NOT_PREPARED: the root is not prepared')
      }),
      'acceptEditsWrite',
    )
    expect(thrown.data).toMatchObject({ exit_code: 1, confinement: { setupFailed: true } })
    const answered = await run(
      vi.fn(async () => ({ ok: false, error: { code: 'CONFINEMENT_SETUP_FAILED', message: 'no token' } })),
      'acceptEditsWrite',
    )
    expect(answered.data).toMatchObject({ exit_code: 1, confinement: { setupFailed: true } })
  })

  it('still throws a failure that is not the sandbox', async () => {
    await installSandbox(true)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
    await expect(
      run(
        vi.fn(async () => {
          throw new Error('host went away')
        }),
        'acceptEditsWrite',
      ),
    ).rejects.toThrow('host went away')
  })

  it('holds a confined command until its workspace is ready, and refuses it when the wait is stopped', async () => {
    await installSandbox(true, { prepare: () => new Promise<never>(() => {}) })
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
    const spy = vi.fn(async () => ({ output: 'ran', exit_code: 0 }))
    const stop = new AbortController()
    const context = contextFor(spy)
    ;(context as unknown as { cancelSource: AbortController }).cancelSource = stop
    const pending = (shellTool().call as unknown as CallFn)({ command: 'mkdir build' }, context, undefined, undefined, undefined, {
      toolCallId: 'call-1',
      shellAdmission: 'acceptEditsWrite',
    })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(spy).not.toHaveBeenCalled()
    stop.abort()
    const result = await pending
    expect(spy).not.toHaveBeenCalled()
    expect(result.data).toMatchObject({ exit_code: 1, confinement: { setupFailed: true } })
    expect((result.data as { output: string }).output).toContain('was stopped')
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

  it('carries the policy on the spawn when the host takes one there', async () => {
    await installSandbox(true)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE, SPAWN_CONFINEMENT_PRIMITIVE])
    const spawn = withSpawner()
    const callTool = vi.fn(async () => ({ output: 'host must not run it' }))
    await run(callTool, 'acceptEditsWrite', { command: 'npm run build', run_in_background: true })
    expect(callTool).not.toHaveBeenCalled()
    expect(spawn.mock.calls[0]![0].confinement).toEqual({
      level: 'workspace-write',
      workspace_root: PROJECT,
      session_id: SESSION,
    })
  })

  it('is refused when only the other path takes a policy', async () => {
    await installSandbox(true)
    setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
    const spawn = withSpawner()
    const callTool = vi.fn(async () => ({ output: 'host must not run it' }))
    const result = await run(callTool, 'acceptEditsWrite', { command: 'npm run build', run_in_background: true })
    expect(spawn).not.toHaveBeenCalled()
    expect(callTool).not.toHaveBeenCalled()
    expect(result.data).toMatchObject({ exit_code: 1, confinement: { setupFailed: true } })
  })

  it('carries no policy with the setting off', async () => {
    await installSandbox(false)
    setHostPrimitives([SPAWN_CONFINEMENT_PRIMITIVE])
    const spawn = withSpawner()
    await run(vi.fn(async () => ({})), 'acceptEditsWrite', { command: 'npm run build', run_in_background: true })
    expect(spawn.mock.calls[0]![0]).not.toHaveProperty('confinement')
  })
})
