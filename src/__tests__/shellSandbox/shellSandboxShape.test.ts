/**
 * The confinement shape the runtime chooses (F-44 R39a, R39b): what it sends
 * to a host that lists shapes and to one that does not, the policy of a
 * confined call, the preparations a shape change and each host refusal lead
 * to, and the setting in the user settings file.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BridgeConfinementPolicy,
  BridgeWorkspacePrepareResult,
  BridgeWorkspaceReadiness,
} from '../../browser/bridge/protocol/confinement'
import { WINDOWS_NATIVE_BACKEND, type ConfinementBackend } from '../../permissions/confinementBackend'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../../settings/settingsStore'
import { normalizeSettings } from '../../settings/settingsNormalize'
import {
  backendForShape,
  confinementRequestFor,
  type ConfinementChoice,
  type ConfinementRequest,
} from '../../shellSandbox/confinementShape'
import { bridgeShellSandboxHost, readShellSandboxChoice } from '../../shellSandbox/runtimeShellSandbox'
import { planShellCall, type SandboxView, type ShellCallPlan } from '../../shellSandbox/shellCallConfinement'
import { isSetConfinementPayload } from '../../shellSandbox/shellSandboxProtocol'
import { ShellSandboxService, type ShellSandboxHost, type WorkspaceWait } from '../../shellSandbox/ShellSandboxService'
import { hostRefusedStart, startShellCall, type ShellSandboxCall } from '../../toolkit/builtin/host/shellSandboxCall'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'

const ROOT = 'D:\\work\\project'

/** A host description from before shapes: no `shapes` field. */
const OLD_HOST = {
  id: 'windows-native',
  available: true,
  unavailableReason: '',
  levels: ['workspace-write'],
  unsupportedShells: ['bash'],
  enforcement: 'partial',
  confines: { writes: true, reads: false, network: false },
  preparation: 'persistent',
  gaps: ['hard-links'],
  denialSignatures: ['Access is denied'],
  modelNotes: [],
  tempVariables: ['TMP', 'TEMP'],
}

const SHAPE_HOST = {
  ...OLD_HOST,
  gaps: ['shared-low-trust-folders', 'hard-links', 'edited-permissions-close-workspace'],
  shapes: ['fence', 'relaxed', 'strict'],
  defaultShape: 'fence',
  options: ['deny-local-low'],
  gapsByShape: {
    fence: ['shared-low-trust-folders', 'hard-links', 'edited-permissions-close-workspace'],
    relaxed: ['other-prepared-workspaces', 'shared-low-trust-folders', 'hard-links'],
    strict: ['hard-links'],
  },
  modelNotesByShape: { fence: [], relaxed: [], strict: ['piped-child-processes-fail', 'no-system-management-queries'] },
}

const done = (over: Partial<BridgeWorkspacePrepareResult> = {}): BridgeWorkspacePrepareResult => ({
  ready: true,
  reason: '',
  systemError: 0,
  changed: true,
  objectsDone: 3,
  objectsFailed: 0,
  failedObjects: [],
  ...over,
})

const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function rig(
  options: {
    backend?: unknown
    readiness?: (root: string, request?: ConfinementRequest) => BridgeWorkspaceReadiness
    choice?: ConfinementChoice
  } = {},
) {
  let choice: ConfinementChoice = options.choice ?? { shape: 'fence', options: [] }
  const readinessAsked: Array<ConfinementRequest | undefined> = []
  const prepared: Array<ConfinementRequest | undefined> = []
  const host: ShellSandboxHost = {
    backend: async () => (options.backend ?? SHAPE_HOST) as never,
    readiness: async (root, request) => {
      readinessAsked.push(request)
      return options.readiness?.(root, request) ?? { prepared: false, reason: 'not-prepared', preparedShapes: [] }
    },
    prepare: async (_root, _onProgress, request) => {
      prepared.push(request)
      return done({ shape: request?.shape })
    },
    revoke: async () => done(),
    cancelPrepare: async () => {},
  }
  const service = new ShellSandboxService({
    host,
    readEnabled: async () => true,
    writeEnabled: async () => {},
    readChoice: async () => choice,
    writeChoice: async next => {
      choice = next
    },
    delay: async () => {},
  })
  return { service, readinessAsked, prepared }
}

describe('the shape and options sent to a host', () => {
  const backend = (raw: unknown) => raw as ConfinementBackend

  it('sends none to a host that lists no shapes', () => {
    expect(confinementRequestFor(WINDOWS_NATIVE_BACKEND, { shape: 'strict', options: ['deny-local-low'] })).toEqual({})
    expect(confinementRequestFor(undefined, { shape: 'fence', options: [] })).toEqual({})
  })

  it('sends the chosen shape, and options only where the shape takes them', () => {
    const host = backend(SHAPE_HOST)
    expect(confinementRequestFor(host, { shape: 'fence', options: ['deny-local-low'] })).toEqual({
      shape: 'fence',
      options: ['deny-local-low'],
    })
    expect(confinementRequestFor(host, { shape: 'relaxed', options: ['deny-local-low'] })).toEqual({
      shape: 'relaxed',
      options: [],
    })
    expect(confinementRequestFor(backend({ ...SHAPE_HOST, options: [] }), { shape: 'fence', options: ['deny-local-low'] })).toEqual({
      shape: 'fence',
      options: [],
    })
  })

  it('asks for the host default in place of a shape the host does not list', () => {
    const host = backend({ ...SHAPE_HOST, shapes: ['fence', 'relaxed'] })
    expect(confinementRequestFor(host, { shape: 'strict', options: [] }).shape).toBe('fence')
  })

  it('reads the gaps and model notes of the chosen shape', () => {
    const host = backend(SHAPE_HOST)
    expect(backendForShape(host, 'relaxed').gaps).toEqual(['other-prepared-workspaces', 'shared-low-trust-folders', 'hard-links'])
    expect(backendForShape(host, 'strict').modelNotes).toEqual(['piped-child-processes-fail', 'no-system-management-queries'])
    expect(backendForShape(host, undefined)).toBe(host)
  })
})

describe('the shape over the bridge', () => {
  function bridge() {
    const requests: Array<{ action: string; payload: Record<string, unknown> }> = []
    let next = 0
    const host = bridgeShellSandboxHost({
      transport: () =>
        ({
          request: async (request: { route: { action: string }; payload: Record<string, unknown> }) => {
            requests.push({ action: request.route.action, payload: request.payload })
            return { ok: true, result: request.route.action === 'readiness' ? { prepared: true } : done() }
          },
          subscribeEvents: () => () => {},
        }) as never,
      manifest: () => ({ capabilities: ['confinement'] }),
      createRequestId: () => `r${next++}`,
    })
    return { host, requests }
  }

  it('sends a shape and options only when the service names them', async () => {
    const { host, requests } = bridge()
    await host.readiness(ROOT)
    await host.readiness(ROOT, {})
    await host.prepare(ROOT, () => {})
    await host.readiness(ROOT, { shape: 'relaxed' })
    await host.prepare(ROOT, () => {}, { shape: 'fence', options: ['deny-local-low'] })
    expect(requests.map(r => r.payload)).toEqual([
      { root: ROOT },
      { root: ROOT },
      { root: ROOT },
      { root: ROOT, shape: 'relaxed' },
      { root: ROOT, shape: 'fence', options: ['deny-local-low'] },
    ])
  })
})

describe('the service and the shape', () => {
  it('asks an older host for readiness and preparation with no shape', async () => {
    const { service, readinessAsked, prepared } = rig({ backend: OLD_HOST, choice: { shape: 'strict', options: [] } })
    await service.load()
    service.projectOpened(ROOT, 's1')
    expect(await service.whenReady(ROOT)).toEqual({ ready: true })
    expect(readinessAsked).toEqual([{}])
    expect(prepared).toEqual([{}])
    expect(service.confinementRequest()).toEqual({})
  })

  it('asks a shape host for the chosen shape and options', async () => {
    const { service, readinessAsked, prepared } = rig({ choice: { shape: 'fence', options: ['deny-local-low'] } })
    await service.load()
    service.projectOpened(ROOT, 's1')
    expect(await service.whenReady(ROOT)).toEqual({ ready: true })
    expect(readinessAsked).toEqual([{ shape: 'fence' }])
    expect(prepared).toEqual([{ shape: 'fence', options: ['deny-local-low'] }])
    expect(service.backendDescription()?.gaps).toContain('edited-permissions-close-workspace')
  })

  it.each(['workspace-shape-mismatch', 'acl-reordered'] as const)(
    'prepares a root whose readiness is %s, as no first-time change',
    async reason => {
      const { service, prepared } = rig({
        readiness: () => ({ prepared: false, reason, preparedShapes: reason === 'acl-reordered' ? [] : ['relaxed', 'strict'] }),
      })
      const states: boolean[] = []
      service.onStateChange(state => {
        const workspace = state.workspaces[0]
        if (workspace?.state === 'preparing') states.push(workspace.preparedBefore === true)
      })
      await service.load()
      service.projectOpened(ROOT, 's1')
      expect(await service.whenReady(ROOT)).toEqual({ ready: true })
      expect(prepared).toEqual([{ shape: 'fence', options: [] }])
      expect(states).toContain(true)
    },
  )

  it('shows a never-prepared folder as a first-time change', async () => {
    const { service } = rig()
    const seen: Array<boolean | undefined> = []
    service.onStateChange(state => {
      if (state.workspaces[0]?.state === 'preparing') seen.push(state.workspaces[0].preparedBefore)
    })
    await service.load()
    service.projectOpened(ROOT, 's1')
    await service.whenReady(ROOT)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(value => value === undefined)).toBe(true)
  })

  it('prepares an open project once for a new shape, and leaves a declined one alone', async () => {
    let served: string[] = []
    const { service, prepared } = rig({
      readiness: (_root, request) => ({ prepared: served.includes(request?.shape ?? ''), preparedShapes: served as never }),
    })
    await service.load()
    service.projectOpened(ROOT, 's1')
    service.projectOpened('D:\\work\\other', 's2')
    await service.whenReady(ROOT)
    await service.whenReady('D:\\work\\other')
    served = ['fence']
    service.revoke('D:\\work\\other')
    await settle()
    prepared.length = 0

    await service.setConfinement({ shape: 'relaxed', options: [] })
    await service.whenReady(ROOT)
    expect(prepared).toEqual([{ shape: 'relaxed', options: [] }])
    expect(service.standing('D:\\work\\other')).toBe('declined')
    const published = service.getState()
    expect(published.confinement).toEqual({ shape: 'relaxed', effectiveShape: 'relaxed', options: [] })
  })

  it('prepares again when the options in force differ from the chosen ones', async () => {
    const { service, prepared } = rig({ readiness: () => ({ prepared: true, preparedShapes: ['fence'], options: [] }) })
    await service.load()
    service.projectOpened(ROOT, 's1')
    await service.whenReady(ROOT)
    expect(prepared).toEqual([])
    await service.setConfinement({ shape: 'fence', options: ['deny-local-low'] })
    await service.whenReady(ROOT)
    expect(prepared).toEqual([{ shape: 'fence', options: ['deny-local-low'] }])
  })

  it('prepares a ready root again after the host refused a call on it', async () => {
    const { service, prepared } = rig()
    await service.load()
    service.projectOpened(ROOT, 's1')
    await service.whenReady(ROOT)
    prepared.length = 0
    expect(await service.reprepare(ROOT, undefined, 's1')).toEqual({ ready: true })
    expect(prepared).toEqual([{ shape: 'fence', options: [] }])
  })
})

describe('the policy of a confined call', () => {
  function view(shape: 'fence' | 'strict' | undefined): SandboxView {
    return {
      enabled: true,
      backend: WINDOWS_NATIVE_BACKEND,
      hostConfines: true,
      standing: () => 'ready',
      whenReady: async () => ({ ready: true }),
      reprepare: async () => ({ ready: true }),
      callShape: () => shape,
    }
  }
  const query = {
    toolName: 'PowerShell',
    mode: 'acceptEdits',
    admission: 'acceptEditsWrite' as const,
    sessionId: 's1',
    workspaceRoot: ROOT,
    hostTakesPolicy: true,
  }

  it('carries the chosen shape unchanged', async () => {
    const plan = await planShellCall(view('strict'), query)
    expect(plan.kind === 'confined' && plan.policy).toEqual({
      level: 'workspace-write',
      workspace_root: ROOT,
      session_id: 's1',
      shape: 'strict',
    })
  })

  it('carries no shape for a host that lists none', async () => {
    const plan = await planShellCall(view(undefined), query)
    expect(plan.kind === 'confined' && plan.policy).not.toHaveProperty('shape')
  })
})

describe('a confined start the host refuses as not prepared for its shape', () => {
  function call(reprepare: () => Promise<WorkspaceWait>) {
    const reprepared: string[] = []
    const sandbox: SandboxView = {
      enabled: true,
      backend: WINDOWS_NATIVE_BACKEND,
      hostConfines: true,
      standing: () => 'ready',
      whenReady: async () => ({ ready: true }),
      reprepare: async root => {
        reprepared.push(root)
        return reprepare()
      },
      callShape: () => 'fence',
    }
    const shellCall: ShellSandboxCall = {
      view: sandbox,
      toolName: 'PowerShell',
      mode: 'acceptEdits',
      admission: 'acceptEditsWrite',
      sessionId: 's1',
      workspaceRoot: ROOT,
      viaSpawn: false,
      hostServes: () => true,
    }
    return { shellCall, reprepared }
  }
  const confined: ShellCallPlan = {
    kind: 'confined',
    policy: { level: 'workspace-write', workspace_root: ROOT, session_id: 's1', shape: 'fence' },
    facts: { level: 'workspace-write', denied: false, setupFailed: false },
  }
  const answer = (raw: unknown) => raw

  it.each([
    ['an answer', 'WORKSPACE_SHAPE_MISMATCH', false],
    ['an answer', 'WORKSPACE_NOT_PREPARED', false],
    ['a thrown error', 'WORKSPACE_SHAPE_MISMATCH', true],
  ])('is prepared again and started once more after %s with %s', async (_how, code, thrown) => {
    const { shellCall, reprepared } = call(async () => ({ ready: true }))
    const policies: Array<BridgeConfinementPolicy | undefined> = []
    const start = vi.fn(async (policy: BridgeConfinementPolicy | undefined) => {
      policies.push(policy)
      if (policies.length === 1) {
        if (thrown) throw new Error(`${code}: the workspace is prepared for another shape`)
        return { code }
      }
      return { exit_code: 0, output: 'ok' }
    })
    const started = await startShellCall(shellCall, confined, start, answer)
    expect(reprepared).toEqual([ROOT])
    expect(start).toHaveBeenCalledTimes(2)
    expect(policies[1]).toEqual(confined.policy)
    expect(started).toEqual({ plan: expect.objectContaining({ kind: 'confined' }), raw: { exit_code: 0, output: 'ok' } })
  })

  it('ends refused, never unconfined, when the root cannot be prepared', async () => {
    const { shellCall } = call(async () => ({ ready: false, reason: 'too-wide' }))
    const start = vi.fn(async () => ({ code: 'WORKSPACE_SHAPE_MISMATCH' }))
    const started = await startShellCall(shellCall, confined, start, answer)
    expect(start).toHaveBeenCalledTimes(1)
    expect(started).toMatchObject({ refused: { exit_code: 1, confinement: { setupFailed: true } } })
  })

  it('ends refused when the second start is refused as well', async () => {
    const { shellCall } = call(async () => ({ ready: true }))
    const start = vi.fn(async () => {
      throw new Error('WORKSPACE_SHAPE_MISMATCH: still another shape')
    })
    const started = await startShellCall(shellCall, confined, start, answer)
    expect(start).toHaveBeenCalledTimes(2)
    expect(started).toMatchObject({ refused: { confinement: { setupFailed: true } } })
  })

  it('hands a second refusal that comes as an answer back under the fresh plan, for the caller to refuse', async () => {
    const { shellCall } = call(async () => ({ ready: true }))
    const start = vi.fn(async () => ({ code: 'WORKSPACE_SHAPE_MISMATCH' }))
    const started = await startShellCall(shellCall, confined, start, answer)
    expect(start).toHaveBeenCalledTimes(2)
    if (!('plan' in started)) throw new Error('expected a started call')
    expect(hostRefusedStart(started.plan, started.raw)).toMatchObject({ exit_code: 1, confinement: { setupFailed: true } })
  })

  it('leaves other failures and unconfined calls to the caller', async () => {
    const { shellCall, reprepared } = call(async () => ({ ready: true }))
    await expect(
      startShellCall(shellCall, confined, async () => {
        throw new Error('HOST_GONE: no host')
      }, answer),
    ).rejects.toThrow('HOST_GONE')
    const unconfined: ShellCallPlan = { kind: 'unconfined' }
    await expect(
      startShellCall(shellCall, unconfined, async () => {
        throw new Error('WORKSPACE_SHAPE_MISMATCH: printed by the command')
      }, answer),
    ).rejects.toThrow('WORKSPACE_SHAPE_MISMATCH')
    expect(reprepared).toEqual([])
  })
})

describe('the shape setting', () => {
  const HOME = '/home/test'
  const user = `${HOME}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`
  const fsOf = (files: Record<string, string>): RuntimeFs =>
    ({
      readFile: vi.fn(async (path: string) => {
        const content = files[path]
        if (content === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
        return content
      }),
    }) as unknown as RuntimeFs

  beforeEach(() => wipeSettingsMemos())

  it('keeps the shape and options in the settings section', () => {
    expect(
      normalizeSettings({ shellSandbox: { enabled: true, shape: 'relaxed', options: ['deny-local-low', 3] } } as never)
        .shellSandbox,
    ).toEqual({ enabled: true, shape: 'relaxed', options: ['deny-local-low'] })
  })

  it('is fence with LocalLow closed unless the user settings file names known ids', async () => {
    expect(await readShellSandboxChoice(HOME, fsOf({}))).toEqual({ shape: 'fence', options: ['deny-local-low'] })
    expect(
      await readShellSandboxChoice(HOME, fsOf({ [user]: '{"version":1,"shellSandbox":{"enabled":true}}' })),
    ).toEqual({ shape: 'fence', options: ['deny-local-low'] })
    expect(
      await readShellSandboxChoice(HOME, fsOf({ [user]: '{"version":1,"shellSandbox":{"shape":"fence","options":[]}}' })),
    ).toEqual({ shape: 'fence', options: [] })
    expect(
      await readShellSandboxChoice(
        HOME,
        fsOf({ [user]: '{"version":1,"shellSandbox":{"shape":"fence","options":["future-option"]}}' }),
      ),
    ).toEqual({ shape: 'fence', options: ['deny-local-low'] })
    expect(
      await readShellSandboxChoice(
        HOME,
        fsOf({ [user]: '{"version":1,"shellSandbox":{"shape":"fence","options":[3]}}' }),
      ),
    ).toEqual({ shape: 'fence', options: ['deny-local-low'] })
    expect(
      await readShellSandboxChoice(
        HOME,
        fsOf({ [user]: '{"version":1,"shellSandbox":{"shape":"strict","options":["deny-local-low","other"]}}' }),
      ),
    ).toEqual({ shape: 'strict', options: ['deny-local-low'] })
    expect(
      await readShellSandboxChoice(HOME, fsOf({ [user]: '{"version":1,"shellSandbox":{"shape":"open"}}' })),
    ).toEqual({ shape: 'fence', options: ['deny-local-low'] })
  })

  it('takes a known shape and known options, each once, and nothing else on the protocol', () => {
    expect(isSetConfinementPayload({ shape: 'relaxed', options: [] })).toBe(true)
    expect(isSetConfinementPayload({ shape: 'fence', options: ['deny-local-low'] })).toBe(true)
    expect(isSetConfinementPayload({ shape: 'open', options: [] })).toBe(false)
    expect(isSetConfinementPayload({ shape: 'fence', options: ['deny-local-low', 'deny-local-low'] })).toBe(false)
    expect(isSetConfinementPayload({ shape: 'fence', options: ['rule'] })).toBe(false)
    expect(isSetConfinementPayload({ shape: 'fence', options: [], root: 'C:\\' })).toBe(false)
  })
})
