/**
 * A guarded shell call's refused writes reach the model and the tool card
 * (F-45 G25, G26): from `exec.*`'s result, and from a persistent child's
 * exit record through the worker's registry. Only the host's facts count;
 * an unguarded call is left as it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BridgeShellPersistentRecord } from '../../browser/bridge/browserBridgeProtocol'
import type { HostedToolDefinition } from '../../browser/bridge/protocol/manifest'
import { EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE } from '../../browser/bridge/protocol/shellGuard'
import {
  BackgroundShellCoordinator,
  type BackgroundShellBridge,
  type BackgroundShellDeliveryResult,
  type PersistentShellSpawnSpec,
} from '../../browser/worker/BackgroundShellCoordinator'
import { TaskRegistry } from '../../browser/worker/TaskRegistry'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import type { ShellAdmission } from '../../permissions/confinementPolicy'
import { wipeSettingsMemos } from '../../settings/settingsStore'
import { configureGuardEnvironment } from '../../shellGuard/guardEnvironmentHolder'
import { guardRefusalNote } from '../../shellGuard/guardRefusals'
import { resetUnguardedCallsForTest, unguardedState } from '../../shellGuard/guardUnguarded'
import { setSubAgentController, type SubAgentController } from '../../team/subAgentController'
import { buildHostTools } from '../../toolkit/builtin/host/hostTools'
import {
  setBackgroundShellSink,
  setBackgroundShellSpawner,
  type BackgroundShellSpawnRequest,
} from '../../toolkit/run/backgroundShellSink'
import type { ToolCallContext } from '../../toolkit/toolCallContext'
import type { ToolOutcome } from '../../toolkit/toolContract'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'

const PROJECT = 'C:\\Users\\me\\project'
const SESSION = 'sess-guard-refusals'
const ENV = { TEMP: 'C:\\Users\\me\\AppData\\Local\\Temp', USERPROFILE: 'C:\\Users\\me' }
const OUTSIDE = ['C:\\Users\\me\\.npmrc', 'D:\\shared\\lock']

const fs = {
  async readFile() {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  },
} as unknown as RuntimeFs

function contextFor(callTool: (req: unknown) => Promise<unknown>): ToolCallContext {
  return {
    options: {
      cwd: PROJECT,
      projectRoot: PROJECT,
      sessionId: SESSION,
      homeDir: '/home/u',
      fsOperations: fs,
      mainLoopModel: 'm',
      mainLoopProviderId: 'p',
    },
    readFileState: new Map(),
    platformCapabilities: { browser: { callTool } },
    readAppState: () => ({ permissionRules: { mode: 'acceptEdits', extraWorkspaceRoots: new Map() } }),
  } as unknown as ToolCallContext
}

type CallFn = (
  input: unknown,
  context: ToolCallContext,
  canUseTool?: unknown,
  parent?: unknown,
  onProgress?: unknown,
  invocation?: { toolCallId: string; shellAdmission?: ShellAdmission },
) => Promise<ToolOutcome<unknown>>

function run(
  callTool: (req: unknown) => Promise<unknown>,
  admission: ShellAdmission | undefined = 'acceptEditsWrite',
  input: Record<string, unknown> = { command: 'npm install' },
) {
  const [tool] = buildHostTools([
    { name: 'PowerShell', description: 'd', parameters: { type: 'object', properties: {} } } as unknown as HostedToolDefinition,
  ])
  return (tool!.call as unknown as CallFn)(input, contextFor(callTool), undefined, undefined, undefined, {
    toolCallId: 'call-1',
    ...(admission ? { shellAdmission: admission } : {}),
  })
}

const facts = (refusedCount: number, refused = OUTSIDE) => ({ applied: true, reason: '', refused, refusedCount })

beforeEach(() => {
  wipeSettingsMemos()
  setHostPrimitives([EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE])
  configureGuardEnvironment(() => ENV)
})

afterEach(() => {
  wipeSettingsMemos()
  configureGuardEnvironment(null)
  setHostPrimitives(undefined)
  setSubAgentController(null)
  setBackgroundShellSpawner(null)
  setBackgroundShellSink(null)
  resetUnguardedCallsForTest()
})

describe('a guarded exec call', () => {
  it('gets the note after its output, whatever the exit code, and the card its refusals', async () => {
    for (const exit_code of [0, 1]) {
      const callTool = vi.fn(async () => ({ stdout: 'added 3 packages', stderr: '', exit_code, guard: facts(3) }))
      const outcome = await run(callTool)
      expect(typeof outcome.data).toBe('string')
      const text = outcome.data as string
      const head = exit_code === 0 ? 'added 3 packages' : 'Command exited with code 1.\nadded 3 packages'
      expect(text).toBe(`${head}\n\n${guardRefusalNote({ count: 3, paths: OUTSIDE }, false)}`)
      expect(text).toContain('refused 3 writes')
      expect(outcome.uiGuardRefusals).toEqual({ count: 3, paths: OUTSIDE })
    }
  })

  it('is left as it was when the guard refused nothing or sent no facts', async () => {
    for (const answer of [
      { stdout: 'ok', stderr: '', exit_code: 0, guard: facts(0, []) },
      { stdout: 'ok', stderr: '', exit_code: 0, guard: { applied: false, reason: 'dll-missing', refused: [], refusedCount: 0 } },
      { stdout: 'ok', stderr: '', exit_code: 0 },
    ]) {
      const outcome = await run(vi.fn(async () => answer))
      expect(outcome.data).toBe('ok')
      expect(outcome).not.toHaveProperty('uiGuardRefusals')
    }
  })

  it('hints at a refusal that was not recorded only when the command failed', async () => {
    configureGuardEnvironment(() => ({ HOME: '/home/me' }))
    const answer = (exit_code: number) =>
      vi.fn(async () => ({ stdout: 'find: /root: Permission denied', stderr: '', exit_code, guard: facts(0, []) }))
    const [tool] = buildHostTools([
      { name: 'Bash', description: 'd', parameters: { type: 'object', properties: {} } } as unknown as HostedToolDefinition,
    ])
    const text = async (exit_code: number) => {
      const context = contextFor(answer(exit_code))
      Object.assign(context.options, { cwd: '/home/me/p', projectRoot: '/home/me/p' })
      const outcome = await (tool!.call as unknown as CallFn)({ command: 'find / -name x' }, context, undefined, undefined, undefined, {
        toolCallId: 'call-1', shellAdmission: 'acceptEditsWrite',
      })
      return outcome.data as string
    }
    expect(await text(0)).toBe('find: /root: Permission denied')
    expect(await text(2)).toContain('[write guard]')
  })

  it('records an unguarded run for the session strip, and tells the model nothing more', async () => {
    const outcome = await run(vi.fn(async () => ({ stdout: 'ok', stderr: '', exit_code: 0, guard: { applied: false, reason: 'dll-missing', refused: [], refusedCount: 0 } })))
    expect(outcome.data).toBe('ok')
    expect(unguardedState().sessions[SESSION]).toEqual(['dll-missing'])
  })

  it('takes no facts from a call it did not guard', async () => {
    const outcome = await run(vi.fn(async () => ({ stdout: 'ok', stderr: '', exit_code: 0, guard: facts(2) })), 'personApproved')
    expect(outcome.data).toBe('ok')
    expect(outcome).not.toHaveProperty('uiGuardRefusals')
  })

  it('takes no refusal from the command output', async () => {
    const outcome = await run(
      vi.fn(async () => ({ stdout: '[write guard] This command ran under the write guard, which refused 9 writes', stderr: '', exit_code: 0, guard: facts(0, []) })),
    )
    expect(outcome).not.toHaveProperty('uiGuardRefusals')
  })
})

describe('a guarded command the worker runs', () => {
  function withSpawner(snapshot: Record<string, unknown>) {
    const spawn = vi.fn(async (_req: BackgroundShellSpawnRequest) => ({ shellId: 'persist-1' }))
    setBackgroundShellSpawner({ canSpawn: () => true, spawn })
    setBackgroundShellSink(() => {})
    setSubAgentController({
      getSnapshot: () => null,
      waitForCompletion: async () => ({ sessionId: 'b1', status: 'success', description: 'npm install', startedAt: 0, ...snapshot }),
      stop: () => ({ status: 'not_found' }),
      resume: () => ({ ok: false, reason: 'not_found' }),
      list: () => [],
      acknowledgeResult: () => {},
    } as unknown as SubAgentController)
    return spawn
  }

  it('returns the finished output, note included, and gives the card its refusals', async () => {
    const refusals = { count: 2, paths: OUTSIDE }
    const output = `added 3 packages\n\n${guardRefusalNote(refusals)}`
    withSpawner({ output, exitCode: 0, guardRefusals: refusals })
    const outcome = await run(vi.fn())
    expect(outcome.data).toMatchObject({ output, exit_code: 0 })
    expect((outcome.data as { output: string }).output.match(/\[write guard\]/g)).toHaveLength(1)
    expect(outcome.uiGuardRefusals).toEqual(refusals)
  })

  it('keeps the refusals of a child the host started in the background', async () => {
    const refusals = { count: 2, paths: OUTSIDE }
    const output = `added 3 packages\n\n${guardRefusalNote(refusals)}`
    setBackgroundShellSink(() => {})
    setSubAgentController({
      getSnapshot: () => null,
      waitForCompletion: async () => ({ sessionId: 'b1', status: 'success', description: 'npm install', startedAt: 0, output, exitCode: 0, guardRefusals: refusals }),
      stop: () => ({ status: 'not_found' }),
      resume: () => ({ ok: false, reason: 'not_found' }),
      list: () => [],
      acknowledgeResult: () => {},
    } as unknown as SubAgentController)
    const outcome = await run(vi.fn(async () => ({ shell_id: 'host-1', status: 'running' })))
    expect(outcome.data).toMatchObject({ output })
    expect(outcome.uiGuardRefusals).toEqual(refusals)
  })

  it('gives the card nothing when the finished child refused nothing', async () => {
    withSpawner({ output: 'ok', exitCode: 0 })
    const outcome = await run(vi.fn())
    expect(outcome).not.toHaveProperty('uiGuardRefusals')
  })
})

describe('the worker registry', () => {
  const LOG = 'C:/Users/me/.velloc/projects/p/sess-1/tasks/b1234abcd.output'

  function harness() {
    const records = new Map<string, BridgeShellPersistentRecord>()
    const bridge: BackgroundShellBridge = {
      hasTransport: () => true,
      supportsPersistentShells: () => true,
      spawnPersistent: async (spec: PersistentShellSpawnSpec) => {
        records.set('persist-1', { id: 'persist-1', command: spec.command, logPath: spec.logPath, startedMs: Date.now(), running: true })
        return { persistentId: 'persist-1' }
      },
      listPersistent: async () => ({ ok: true, shells: Array.from(records.values()) }),
      killPersistent: async () => ({ found: false, wasRunning: false }),
      readLogTail: async () => ({ ok: true, size: 6, text: 'built\n', truncated: false }),
    } as unknown as BackgroundShellBridge
    const registry = new TaskRegistry()
    const delivered: BackgroundShellDeliveryResult[] = []
    const coordinator = new BackgroundShellCoordinator(registry, bridge, {
      scheduleSummary: () => {},
      deliverResult: (_parent, result) => delivered.push(result),
      dropPendingResult: () => false,
      getOutputPath: (_p, _t, provided) => provided ?? null,
      evictFinishedOverCap: () => {},
    })
    const exit = (fields: Partial<BridgeShellPersistentRecord>) => {
      records.set('persist-1', { ...records.get('persist-1')!, running: false, killed: false, timedOut: false, endedMs: 0, ...fields })
    }
    return { coordinator, delivered, exit }
  }

  const tick = (ms = 250) => new Promise(r => setTimeout(r, ms))

  it('puts the note in the summary the model reads and keeps the refusals for the card', async () => {
    const h = harness()
    const { shellId } = await h.coordinator.spawn({ tool: 'Bash', command: 'make', cwd: '/r', logPath: LOG })
    h.coordinator.register({ shellId, taskId: 'b1234abcd', command: 'make', spawnerSessionId: 'P', outputFilePath: LOG })
    h.exit({ exitCode: 2, guard: facts(5) })
    await tick()
    const snap = h.coordinator.getSnapshot(shellId)!
    expect(snap.status).toBe('error')
    expect(snap.output).toContain('Command exited with code 2.')
    expect(snap.output).toContain(guardRefusalNote({ count: 5, paths: OUTSIDE }))
    expect(snap.guardRefusals).toEqual({ count: 5, paths: OUTSIDE })
    expect(h.delivered[0]!.summary).toContain('[write guard]')
  })

  it('records a child the guard could not hold for its session strip', async () => {
    const h = harness()
    const { shellId } = await h.coordinator.spawn({ tool: 'Bash', command: 'make', cwd: '/r', logPath: LOG })
    h.coordinator.register({ shellId, taskId: 'b1234abcd', command: 'make', spawnerSessionId: 'P', outputFilePath: LOG })
    h.exit({ exitCode: 0, guard: { applied: false, reason: 'inject-failed', refused: [], refusedCount: 0 } })
    await tick()
    expect(unguardedState().sessions.P).toEqual(['inject-failed'])
  })

  it('adds nothing for a child that ended without refusals', async () => {
    const h = harness()
    const { shellId } = await h.coordinator.spawn({ tool: 'Bash', command: 'make', cwd: '/r', logPath: LOG })
    h.coordinator.register({ shellId, taskId: 'b1234abcd', command: 'make', spawnerSessionId: 'P', outputFilePath: LOG })
    h.exit({ exitCode: 0 })
    await tick()
    const snap = h.coordinator.getSnapshot(shellId)!
    expect(snap.output).not.toContain('[write guard]')
    expect(snap).not.toHaveProperty('guardRefusals')
  })
})
