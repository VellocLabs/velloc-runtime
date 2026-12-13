/**
 * The shell sandbox as a session's run-time is built (F-44): whether it is in
 * effect for the session, which decides the shell tools the session gets.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { BridgeWorkspacePrepareResult } from '../../browser/bridge/protocol/confinement'
import { EXEC_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import { shellSandboxAtBuild } from '../../shellSandbox/shellSandboxAtBuild'
import { configureShellSandboxService } from '../../shellSandbox/shellSandboxHolder'
import { ShellSandboxService } from '../../shellSandbox/ShellSandboxService'

const ROOT = 'D:\\work\\project'
const SESSION = 'sess-build'

const result = (over: Partial<BridgeWorkspacePrepareResult>): BridgeWorkspacePrepareResult => ({
  ready: true,
  reason: '',
  systemError: 0,
  changed: true,
  objectsDone: 0,
  objectsFailed: 0,
  failedObjects: [],
  ...over,
})

type Rig = {
  enabled?: boolean
  backend?: Record<string, unknown>
  /** The host's answer to a preparation; without it the preparation never ends. */
  prepare?: Partial<BridgeWorkspacePrepareResult>
  hostConfines?: boolean
}

function install(rig: Rig = {}) {
  let enabled = rig.enabled ?? true
  const prepared: string[] = []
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
          preparation: 'persistent',
          gaps: [],
          denialSignatures: [],
          modelNotes: [],
          tempVariables: [],
          ...rig.backend,
        }) as never,
      readiness: async () => ({ prepared: false }),
      prepare: root => {
        prepared.push(root)
        return rig.prepare ? Promise.resolve(result(rig.prepare)) : new Promise<never>(() => {})
      },
      revoke: async () => result({}),
      cancelPrepare: async () => {},
    },
    readEnabled: async () => enabled,
    writeEnabled: async next => {
      enabled = next
    },
    // A build never waits a real second in a test.
    delay: ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 30))),
  })
  configureShellSandboxService(service)
  setHostPrimitives(rig.hostConfines === false ? [] : [EXEC_CONFINEMENT_PRIMITIVE])
  return { service, prepared, setFile: (next: boolean) => (enabled = next) }
}

afterEach(() => {
  configureShellSandboxService(null)
  setHostPrimitives(undefined)
})

describe('shellSandboxAtBuild', () => {
  it('is in effect for a project being prepared, and starts that preparation for the session', async () => {
    const { service, prepared } = install()
    void service.load()
    const view = await shellSandboxAtBuild(ROOT, SESSION)
    expect(view).toMatchObject({ inEffect: true, backend: { id: 'test-backend' } })
    expect(prepared).toEqual([ROOT])
    expect(service.getState().workspaces).toEqual([{ root: ROOT, state: 'preparing', sessions: [SESSION] }])
  })

  it('names the session for its project until the run-time\'s scope ends', async () => {
    const { service } = install({ prepare: { ready: true } })
    await service.load()
    const scope = new AbortController()
    await shellSandboxAtBuild(ROOT, SESSION, scope.signal)
    expect(service.getState().workspaces[0]?.sessions).toEqual([SESSION])
    scope.abort()
    expect(service.getState().workspaces[0]?.sessions).toBeUndefined()

    const ended = new AbortController()
    ended.abort()
    await shellSandboxAtBuild(ROOT, 'late', ended.signal)
    expect(service.getState().workspaces[0]?.sessions).toBeUndefined()
  })

  it('is in effect for a prepared project', async () => {
    const { service } = install({ prepare: { ready: true } })
    await service.load()
    expect(await shellSandboxAtBuild(ROOT, SESSION)).toMatchObject({ inEffect: true })
    expect(service.standing(ROOT)).toBe('ready')
  })

  it.each([['too-wide'], ['state-dir-inside-workspace'], ['record-unavailable']])(
    'is not in effect for a project the host refuses to prepare (%s)',
    async reason => {
      const { service } = install({ prepare: { ready: false, reason } })
      await service.load()
      expect(await shellSandboxAtBuild(ROOT, SESSION)).toBeUndefined()
      // Nor for a later session of the same project.
      expect(await shellSandboxAtBuild(ROOT, 'another')).toBeUndefined()
    },
  )

  it('is not in effect with the setting off, and reads the setting again at each build', async () => {
    const { service, prepared, setFile } = install({ enabled: false })
    await service.load()
    expect(await shellSandboxAtBuild(ROOT, SESSION)).toBeUndefined()
    expect(prepared).toEqual([])
    setFile(true)
    expect(await shellSandboxAtBuild(ROOT, SESSION)).toMatchObject({ inEffect: true })
    expect(prepared).toEqual([ROOT])
  })

  it('is not in effect without a project, a usable backend, or a host that takes the policy', async () => {
    const first = install()
    await first.service.load()
    expect(await shellSandboxAtBuild(undefined, SESSION)).toBeUndefined()

    const unavailable = install({ backend: { available: false, unavailableReason: 'start-refused' } })
    await unavailable.service.load()
    expect(await shellSandboxAtBuild(ROOT, SESSION)).toBeUndefined()
    expect(unavailable.prepared).toEqual([])

    const oldHost = install({ hostConfines: false })
    await oldHost.service.load()
    expect(await shellSandboxAtBuild(ROOT, SESSION)).toBeUndefined()
  })

  it('is not in effect for a project the person revoked, until they prepare it', async () => {
    const { service } = install({ prepare: { ready: true } })
    await service.load()
    await shellSandboxAtBuild(ROOT, SESSION)
    service.revoke(ROOT)
    expect(await shellSandboxAtBuild(ROOT, 'another')).toBeUndefined()
    service.prepare(ROOT)
    expect(await shellSandboxAtBuild(ROOT, 'third')).toMatchObject({ inEffect: true })
  })

  it('is undefined with no service installed', async () => {
    configureShellSandboxService(null)
    expect(await shellSandboxAtBuild(ROOT, SESSION)).toBeUndefined()
  })
})
