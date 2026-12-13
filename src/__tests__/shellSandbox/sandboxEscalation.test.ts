/**
 * The permission gate and the sandbox (F-44): how an allowed shell call is
 * recorded as admitted, which asks the sandbox stands in for in acceptEdits,
 * and what the two escalation arguments do to a verdict.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EXEC_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import { buildNativeHooks } from '../../nativeFeatures'
import { WINDOWS_NATIVE_BACKEND, type ConfinementBackend } from '../../permissions/confinementBackend'
import { isHostedToolReadOnly } from '../../permissions/hostedToolReadOnly'
import { REPOSITORY_CONFIG_REASON, shellDefaultVerdict } from '../../permissions/shellDefaultVerdict'
import { shellToolSelfVerdict } from '../../permissions/shellDirectoryGuard'
import type { WorkingState } from '../../runtime/RuntimeTypes'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../../runtime/testing/noopAdapters'
import {
  forgetSandboxDenialsForTesting,
  rememberSandboxDenial,
  type SandboxScope,
} from '../../shellSandbox/shellCallConfinement'
import { configureShellSandboxService } from '../../shellSandbox/shellSandboxHolder'
import { ShellSandboxService, type WorkspaceStanding } from '../../shellSandbox/ShellSandboxService'
import {
  decideToolPermission,
  sandboxAutoRun,
  sandboxEscalation,
  type ToolPermissionVerdict,
} from '../../toolkit/run/toolPermissionGate'
import type { ToolCallContext } from '../../toolkit/toolCallContext'
import { declareTool, type ToolContract } from '../../toolkit/toolContract'

const PROJ = 'D:\\work\\project'
const SESSION = 'sess-sandbox-gate'
const BACKEND = WINDOWS_NATIVE_BACKEND

type ShellName = 'Bash' | 'PowerShell'

function shellTool(name: ShellName): ToolContract {
  return declareTool({
    name,
    argsSchema: { type: 'object' as const, properties: { command: { type: 'string' } } },
    description: async () => 'runs',
    selfVerdict: (input: Record<string, unknown>, context: ToolCallContext) => shellToolSelfVerdict(name, input, context),
    readsOnly: (input: Record<string, unknown>) => isHostedToolReadOnly(name, false, input),
    call: async () => ({ data: 'ran' }),
  }) as unknown as ToolContract
}

type Lists = { allow?: string[]; deny?: string[]; ask?: string[] }

function contextFor(tool: ToolContract, mode: string, lists: Lists = {}): ToolCallContext {
  const base = createEmptyAppState()
  const appState: WorkingState = {
    ...base,
    permissionRules: {
      ...base.permissionRules,
      mode,
      extraWorkspaceRoots: new Map(),
      ruleLists: { allow: lists.allow ?? [], deny: lists.deny ?? [], ask: lists.ask ?? [] },
    },
  } as WorkingState
  const context = createNoopToolUseContext({
    tools: [tool],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: SESSION,
  })
  context.readAppState = () => appState
  return Object.assign(context, { nativeHooks: buildNativeHooks() })
}

type Call = {
  command?: string
  mode?: string
  allow?: string[]
  deny?: string[]
  ask?: string[]
  name?: ShellName
  extra?: Record<string, unknown>
}

function decide(call: Call = {}): Promise<ToolPermissionVerdict> {
  const tool = shellTool(call.name ?? 'PowerShell')
  return decideToolPermission(
    tool,
    { command: call.command ?? 'mkdir build', ...call.extra },
    contextFor(tool, call.mode ?? 'acceptEdits', call),
  )
}

const ASKING = { unconfined: true, unconfined_reason: 'the build writes to the global cache' }

const NO_CHANGE = { reason: '', systemError: 0, changed: false, objectsDone: 0, objectsFailed: 0, failedObjects: [] }

type Installed = {
  backend?: unknown
  /** What the host answers a preparation with; without it the preparation never ends. */
  prepared?: { ready: boolean; reason?: string }
  /** `false`: no session was built for the project. */
  opened?: boolean
  hostConfines?: boolean
}

/**
 * Installs a loaded service whose setting is `enabled`, on a host that takes
 * a confinement policy, with the test project opened by the test session.
 */
async function installSandbox(enabled: boolean, over: Installed = {}): Promise<ShellSandboxService> {
  const never = () => new Promise<never>(() => {})
  const { prepared } = over
  const service = new ShellSandboxService({
    host: {
      backend: async () => (over.backend ?? hostBackend(prepared ? { preparation: 'persistent' } : {})) as never,
      readiness: async () => ({ prepared: false }),
      revoke: async () => ({ ...NO_CHANGE, ready: true }),
      prepare: prepared ? async () => ({ ...NO_CHANGE, ...prepared }) : never,
      cancelPrepare: async () => {},
    },
    readEnabled: async () => enabled,
    writeEnabled: async () => {},
  })
  await service.load()
  configureShellSandboxService(service)
  setHostPrimitives(over.hostConfines === false ? [] : [EXEC_CONFINEMENT_PRIMITIVE])
  if (over.opened !== false) {
    service.projectOpened(PROJ, SESSION)
    await service.settledSoon(PROJ, 50)
  }
  return service
}

function hostBackend(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    ...over,
  }
}

afterEach(() => {
  configureShellSandboxService(null)
  setHostPrimitives(undefined)
  forgetSandboxDenialsForTesting()
})

describe('how an allowed shell call is recorded as admitted', () => {
  it('marks only the acceptEdits write step on the shell default verdict', async () => {
    const run = (command: string, mode: string) =>
      shellDefaultVerdict({
        command,
        dialect: 'bash',
        mode,
        pathsStayInside: async () => true,
        pathsInsideWorkingDirs: async () => true,
      })
    expect(await run('mkdir build', 'acceptEdits')).toEqual({ behavior: 'allow', acceptEditsWrite: true })
    expect(await run('ls', 'acceptEdits')).toEqual({ behavior: 'allow' })
    expect(await run('ls && mkdir build', 'acceptEdits')).toEqual({ behavior: 'allow', acceptEditsWrite: true })
    expect(await run('ls', 'default')).toEqual({ behavior: 'allow' })
  })

  it('records a write command acceptEdits ran without asking', async () => {
    expect(await decide()).toMatchObject({ decision: 'allow', admission: 'acceptEditsWrite' })
  })

  it('records an allow rule, also where acceptEdits would have run the line', async () => {
    expect(await decide({ allow: ['PowerShell(mkdir build)'] })).toMatchObject({ decision: 'allow', admission: 'allowRule' })
    expect(await decide({ command: 'npm test', mode: 'default', allow: ['PowerShell(npm test)'] })).toMatchObject({
      decision: 'allow',
      admission: 'allowRule',
    })
  })

  it('records nothing for a read-only line or a bypass mode', async () => {
    expect(await decide({ command: 'Get-ChildItem' })).not.toHaveProperty('admission')
    expect((await decide({ command: 'npm test', mode: 'bypassPermissions' })).decision).toBe('allow')
    expect(await decide({ command: 'npm test', mode: 'bypassPermissions' })).not.toHaveProperty('admission', 'acceptEditsWrite')
  })

  it('records the approval when an allowed ask resumes', async () => {
    const tool = shellTool('PowerShell')
    const context = contextFor(tool, 'acceptEdits')
    const input = { command: 'mkdir build' }
    const resumed = await decideToolPermission(tool, input, context, {
      stage: 'self',
      ruleSet: context.readAppState().permissionRules as never,
      askedInput: input,
    })
    expect(resumed).toMatchObject({ decision: 'allow', admission: 'personApproved' })
  })
})

describe('the escalation arguments with the setting off', () => {
  it('leave every verdict as it is, with no service and with one that is off', async () => {
    expect((await decide({ extra: ASKING })).decision).toBe('allow')
    expect((await decide({ extra: { unconfined: 'yes' } })).decision).toBe('allow')
    await installSandbox(false)
    expect((await decide({ extra: ASKING })).decision).toBe('allow')
    expect((await decide({ extra: { unconfined: 'yes' } })).decision).toBe('allow')
  })
})

describe('the escalation arguments with the setting on', () => {
  beforeEach(async () => {
    await installSandbox(true)
  })

  it('turn a call that would run confined into one ask that says why', async () => {
    const verdict = await decide({ extra: ASKING })
    expect(verdict).toMatchObject({
      decision: 'ask',
      safety: false,
      resume: { stage: 'self' },
      metadata: { reason: 'sandboxOverride', sandbox: { unconfinedReason: 'the build writes to the global cache' } },
    })
    if (verdict.decision !== 'ask') return
    expect(verdict.requestedInput).toMatchObject({ command: 'mkdir build' })
    expect(verdict.metadata?.sandbox).not.toHaveProperty('deniedLine')
    expect(verdict.message).toBeTruthy()
  })

  it('show the denied line the runtime kept for the same command, and fold the reason onto one line', async () => {
    rememberSandboxDenial(SESSION, 'mkdir build', 'mkdir : Access to the path is denied.')
    const verdict = await decide({ extra: { unconfined: true, unconfined_reason: 'needs\n  the   cache' } })
    expect(verdict).toMatchObject({
      decision: 'ask',
      metadata: { sandbox: { unconfinedReason: 'needs the cache', deniedLine: 'mkdir : Access to the path is denied.' } },
    })
  })

  it('say so when the kept denial named a path inside the project', async () => {
    rememberSandboxDenial(SESSION, 'mkdir build', 'mkdir : Access to the path is denied.', true)
    const verdict = await decide({ extra: { unconfined: true, unconfined_reason: 'needs it' } })
    expect(verdict).toMatchObject({ decision: 'ask', metadata: { sandbox: { insideWorkspace: true } } })
  })

  it('run unconfined once the ask is approved, without a second ask', async () => {
    const tool = shellTool('PowerShell')
    const context = contextFor(tool, 'acceptEdits')
    const input = { command: 'mkdir build', ...ASKING }
    const asked = await decideToolPermission(tool, input, context)
    expect(asked.decision).toBe('ask')
    if (asked.decision !== 'ask') return
    const resumed = await decideToolPermission(tool, input, context, { ...asked.resume, askedInput: asked.requestedInput })
    expect(resumed).toMatchObject({ decision: 'allow', admission: 'personApproved' })
  })

  it('refuse a malformed request without asking anybody', async () => {
    for (const extra of [
      { unconfined: true },
      { unconfined: true, unconfined_reason: '   ' },
      { unconfined_reason: 'because' },
      { unconfined: 'yes', unconfined_reason: 'because' },
      { unconfined: true, unconfined_reason: 7 },
    ]) {
      const verdict = await decide({ extra })
      expect(verdict, JSON.stringify(extra)).toMatchObject({ decision: 'deny' })
      if (verdict.decision === 'deny') expect(verdict.message).toContain('The command did not run.')
    }
    // Also on a call that would ask for its own reason.
    expect(await decide({ command: 'npm test', mode: 'default', extra: { unconfined: true } })).toMatchObject({
      decision: 'deny',
    })
  })

  it('change nothing on a call that runs unconfined anyway', async () => {
    expect(await decide({ allow: ['PowerShell(mkdir build)'], extra: ASKING })).toMatchObject({
      decision: 'allow',
      admission: 'allowRule',
    })
    expect((await decide({ command: 'Get-ChildItem', extra: ASKING })).decision).toBe('allow')
    expect((await decide({ command: 'npm test', mode: 'bypassPermissions', extra: ASKING })).decision).toBe('allow')
  })

  it('leave the ask of a call that asks for another reason as it is', async () => {
    const plain = await decide({ command: 'npm test', mode: 'default' })
    const verdict = await decide({ command: 'npm test', mode: 'default', extra: ASKING })
    expect(plain.decision).toBe('ask')
    expect(verdict.decision).toBe('ask')
    if (verdict.decision !== 'ask' || plain.decision !== 'ask') return
    expect(verdict.metadata?.reason).not.toBe('sandboxOverride')
    expect(verdict.metadata).not.toHaveProperty('sandbox')
    expect(verdict.message).toBe(plain.message)
  })

  it('never turn a deny into an ask', async () => {
    const denied = await decide({ deny: ['PowerShell(mkdir build)'], extra: ASKING })
    expect(denied.decision).toBe('deny')
    expect(await decide({ command: 'mkdir build', mode: 'plan', extra: ASKING })).toMatchObject({ decision: 'deny' })
  })

  it('leave a call without the arguments alone, null values included', async () => {
    const plain = await decide()
    expect(plain).toMatchObject({ decision: 'allow', admission: 'acceptEditsWrite' })
    expect(await decide({ extra: { unconfined: null, unconfined_reason: null } })).toMatchObject({
      decision: 'allow',
      admission: 'acceptEditsWrite',
    })
    expect(await decide({ extra: { unconfined: false } })).toMatchObject({ decision: 'allow' })
  })
})

describe('sandboxEscalation', () => {
  const tool = shellTool('PowerShell')
  const allowed = (admission?: 'acceptEditsWrite' | 'allowRule' | 'sandboxAutoRun'): ToolPermissionVerdict => ({
    decision: 'allow',
    updatedInput: { command: 'mkdir build', ...ASKING },
    permissionResult: undefined,
    ...(admission ? { admission } : {}),
  })
  const scope = (over: Partial<SandboxScope> = {}): SandboxScope => ({
    enabled: true,
    backend: BACKEND,
    hostConfines: true,
    standing: () => 'ready',
    ...over,
  })
  const escalate = (verdict: ToolPermissionVerdict, over: Partial<SandboxScope> = {}, toolUsed = tool) =>
    sandboxEscalation(toolUsed, { command: 'mkdir build', ...ASKING }, contextFor(toolUsed, 'acceptEdits'), verdict, scope(over))

  it('asks on a call that would run confined, and on one the auto-run admitted', () => {
    expect(escalate(allowed('acceptEditsWrite')).decision).toBe('ask')
    expect(escalate(allowed('sandboxAutoRun'))).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'sandboxOverride' },
    })
  })

  it('returns the verdict it was given where the sandbox is not in effect for the call', () => {
    const verdict = allowed('acceptEditsWrite')
    const unavailable: ConfinementBackend = { ...BACKEND, available: false }
    expect(escalate(verdict, { enabled: false })).toBe(verdict)
    expect(escalate(verdict, { backend: undefined })).toBe(verdict)
    expect(escalate(verdict, { backend: unavailable })).toBe(verdict)
    expect(escalate(verdict, { hostConfines: false })).toBe(verdict)
    for (const standing of ['failed', 'declined', 'unknown'] as const) {
      expect(escalate(verdict, { standing: () => standing })).toBe(verdict)
    }
    expect(escalate(verdict, {}, shellTool('Bash'))).toBe(verdict)
  })

  it('does not refuse malformed arguments where the sandbox is not in effect', () => {
    const verdict = allowed('acceptEditsWrite')
    expect(
      sandboxEscalation(tool, { command: 'mkdir build', unconfined: true }, contextFor(tool, 'acceptEdits'), verdict, scope({ enabled: false })),
    ).toBe(verdict)
  })

  it('returns the verdict it was given for another tool, a deny, and an allow rule', () => {
    const verdict = allowed('acceptEditsWrite')
    const other = declareTool({
      name: 'Read',
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => 'reads',
      call: async () => ({ data: '' }),
    }) as unknown as ToolContract
    expect(escalate(verdict, {}, other)).toBe(verdict)
    const deny: ToolPermissionVerdict = { decision: 'deny', message: 'no' }
    expect(escalate(deny)).toBe(deny)
    expect(escalate(allowed('allowRule'))).toEqual(allowed('allowRule'))
  })
})

describe('the auto-run in acceptEdits with the sandbox in effect', () => {
  beforeEach(async () => {
    await installSandbox(true)
  })

  it.each([['npm test'], ['npm install left-pad'], ['node -e "require(\'fs\').writeFileSync(\'a.txt\', \'\')"']])(
    'runs %s without an ask, admitted as confined',
    async command => {
      const verdict = await decide({ command })
      expect(verdict).toMatchObject({ decision: 'allow', admission: 'sandboxAutoRun' })
      if (verdict.decision === 'allow') expect(verdict.updatedInput).toMatchObject({ command })
    },
  )

  it('keeps what acceptEdits already ran and what an allow rule admits as they were', async () => {
    expect(await decide()).toMatchObject({ decision: 'allow', admission: 'acceptEditsWrite' })
    expect(await decide({ command: 'npm test', allow: ['PowerShell(npm test)'] })).toMatchObject({
      decision: 'allow',
      admission: 'allowRule',
    })
    expect(await decide({ command: 'Get-ChildItem' })).not.toHaveProperty('admission')
  })

  it('leaves a deny rule a refusal and an ask rule an ask', async () => {
    expect(await decide({ command: 'npm test', deny: ['PowerShell(npm test)'] })).toMatchObject({ decision: 'deny' })
    expect(await decide({ command: 'npm test', deny: ['PowerShell'] })).toMatchObject({ decision: 'deny' })
    const asked = await decide({ command: 'npm test', ask: ['PowerShell(npm test)'] })
    expect(asked).toMatchObject({ decision: 'ask', resume: { stage: 'rule' } })
  })

  it.each([['default'], ['plan'], ['dontAsk']])('changes nothing in %s mode', async mode => {
    const verdict = await decide({ command: 'npm test', mode })
    expect(verdict.decision).not.toBe('allow')
    await installSandbox(false)
    expect(await decide({ command: 'npm test', mode })).toEqual(verdict)
  })

  it('leaves a read-only command as it was, admitted as nothing', async () => {
    const verdict = await decide({ command: 'npm --version' })
    expect(verdict.decision).toBe('allow')
    expect(verdict).not.toHaveProperty('admission')
  })

  it('asks for a shell the backend cannot confine', async () => {
    expect((await decide({ command: 'npm test', name: 'Bash' })).decision).toBe('ask')
  })

  it('turns the escalation arguments on such a call into the one ask, and runs it unconfined once approved', async () => {
    const tool = shellTool('PowerShell')
    const context = contextFor(tool, 'acceptEdits')
    const input = { command: 'npm test', ...ASKING }
    const asked = await decideToolPermission(tool, input, context)
    expect(asked).toMatchObject({ decision: 'ask', metadata: { reason: 'sandboxOverride' } })
    if (asked.decision !== 'ask') return
    const resumed = await decideToolPermission(tool, input, context, { ...asked.resume, askedInput: asked.requestedInput })
    expect(resumed).toMatchObject({ decision: 'allow', admission: 'personApproved' })
  })

  it('refuses malformed escalation arguments on such a call', async () => {
    expect(await decide({ command: 'npm test', extra: { unconfined: true } })).toMatchObject({ decision: 'deny' })
  })
})

describe('the auto-run where the sandbox is not in effect', () => {
  const cases: Array<[string, boolean, Installed]> = [
    ['the setting off', false, {}],
    ['a backend that is not available', true, { backend: hostBackend({ available: false, unavailableReason: 'start-refused' }) }],
    ['a backend without the level', true, { backend: hostBackend({ levels: [] }) }],
    ['a host that takes no policy', true, { hostConfines: false }],
    ['a project no session was built for', true, { opened: false }],
    ['a project that cannot be prepared', true, { prepared: { ready: false, reason: 'too-wide' } }],
    ['a project whose preparation the person cancelled', true, { prepared: { ready: false, reason: 'cancelled' } }],
  ]

  it.each(cases)('asks as with the setting off with %s', async (_name, enabled, over) => {
    await installSandbox(enabled, over)
    const verdict = await decide({ command: 'npm test' })
    expect(verdict).toMatchObject({ decision: 'ask', resume: { stage: 'self' } })
    expect(await decide()).toMatchObject({ decision: 'allow', admission: 'acceptEditsWrite' })
    // The escalation arguments mean nothing there, malformed or not.
    expect((await decide({ extra: { unconfined: 'yes' } })).decision).toBe('allow')
  })

  it('asks with no service at all', async () => {
    expect((await decide({ command: 'npm test' })).decision).toBe('ask')
  })

  it('asks again after the person revokes the project, and runs again once they prepare it', async () => {
    const service = await installSandbox(true, { prepared: { ready: true } })
    expect(await decide({ command: 'npm test' })).toMatchObject({ decision: 'allow', admission: 'sandboxAutoRun' })
    service.revoke(PROJ)
    expect((await decide({ command: 'npm test' })).decision).toBe('ask')
    await service.settledSoon(PROJ, 50)
    expect((await decide({ command: 'npm test' })).decision).toBe('ask')
    service.prepare(PROJ)
    await service.settledSoon(PROJ, 50)
    expect(await decide({ command: 'npm test' })).toMatchObject({ decision: 'allow', admission: 'sandboxAutoRun' })
  })
})

describe('sandboxAutoRun', () => {
  const tool = shellTool('PowerShell')
  const INPUT = { command: 'npm test' }
  type Ask = Extract<ToolPermissionVerdict, { decision: 'ask' }>
  const scope = (standing: WorkspaceStanding = 'ready'): SandboxScope => ({
    enabled: true,
    backend: BACKEND,
    hostConfines: true,
    standing: () => standing,
  })
  const ask = (over: Partial<Ask> = {}, causes?: string[]): Ask =>
    ({
      decision: 'ask',
      requestedInput: INPUT,
      metadata: causes ? { causes: causes.map(kind => ({ kind })) } : {},
      safety: false,
      resume: { stage: 'self', ruleSet: {} },
      reason: 'asks',
      ...over,
    }) as Ask
  const run = (verdict: ToolPermissionVerdict, mode = 'acceptEdits', toolUsed = tool, view = scope()) =>
    sandboxAutoRun(toolUsed, contextFor(toolUsed, mode), verdict, view)
  const hook = { resume: { stage: 'hook', ruleSet: {} } } as Partial<Ask>

  it('admits the shell tool\'s own ask as confined, with the input the ask carried', () => {
    expect(run(ask())).toEqual({
      decision: 'allow',
      updatedInput: INPUT,
      permissionResult: { behavior: 'allow', updatedInput: INPUT },
      admission: 'sandboxAutoRun',
    })
  })

  it.each([[['nested-line']], [['runtime-paths']], [['writes-after-cd']], [['nested-line', 'writes-after-cd']]])(
    'admits a path-check ask whose only findings are %j',
    causes => {
      expect(run(ask(hook, causes))).toMatchObject({ decision: 'allow', admission: 'sandboxAutoRun' })
      expect(run(ask({}, causes))).toMatchObject({ decision: 'allow', admission: 'sandboxAutoRun' })
    },
  )

  it.each([[['outside-paths']], [['relative-read-after-cd']], [['nested-line', 'outside-paths']], [['rule']]])(
    'leaves a path-check ask that names %j',
    causes => {
      const verdict = ask(hook, causes)
      expect(run(verdict)).toBe(verdict)
      const own = ask({}, causes)
      expect(run(own)).toBe(own)
    },
  )

  it('leaves the ask for a git run after a directory change, with or without a finding', () => {
    const metadata = { reason: REPOSITORY_CONFIG_REASON, allowRulesOffered: false }
    const own = ask({ metadata } as Partial<Ask>)
    expect(run(own)).toBe(own)
    const folded = ask({ metadata: { ...metadata, causes: [{ kind: 'runtime-paths', names: ['$dir'] }] } } as Partial<Ask>)
    expect(run(folded)).toBe(folded)
  })

  it('leaves an ask made past the tool\'s own stage that names no finding', () => {
    const verdict = ask(hook)
    expect(run(verdict)).toBe(verdict)
  })

  it('leaves a safety ask, an ask only the person can allow, an extension\'s ask and an ask rule\'s ask', () => {
    for (const over of [
      { safety: true },
      { userOnly: true },
      { plugin: 'some-plugin' },
      { resume: { stage: 'rule', ruleSet: {} } },
      { resume: { stage: 'file', ruleSet: {} } },
    ] as Array<Partial<Ask>>) {
      const verdict = ask(over)
      expect(run(verdict), JSON.stringify(over)).toBe(verdict)
    }
  })

  it('leaves an allow and a deny', () => {
    const allow: ToolPermissionVerdict = { decision: 'allow', updatedInput: INPUT, permissionResult: undefined }
    const deny: ToolPermissionVerdict = { decision: 'deny', message: 'no' }
    expect(run(allow)).toBe(allow)
    expect(run(deny)).toBe(deny)
  })

  it.each([['default'], ['plan'], ['bypassPermissions'], ['dontAsk']])('leaves the ask in %s mode', mode => {
    const verdict = ask()
    expect(run(verdict, mode)).toBe(verdict)
  })

  it('leaves the ask of another tool and of a shell the backend cannot confine', () => {
    const other = declareTool({
      name: 'Read',
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => 'reads',
      call: async () => ({ data: '' }),
    }) as unknown as ToolContract
    const verdict = ask()
    expect(run(verdict, 'acceptEdits', other)).toBe(verdict)
    expect(run(verdict, 'acceptEdits', shellTool('Bash'))).toBe(verdict)
  })

  it.each<[WorkspaceStanding, boolean]>([
    ['ready', true],
    ['preparing', true],
    ['pending', true],
    ['failed', false],
    ['declined', false],
    ['unknown', false],
  ])('for a project that is %s admits: %s', (standing, admits) => {
    const verdict = ask()
    const out = run(verdict, 'acceptEdits', tool, scope(standing))
    if (admits) expect(out).toMatchObject({ decision: 'allow', admission: 'sandboxAutoRun' })
    else expect(out).toBe(verdict)
  })

  it('leaves the ask with the setting off, without a backend, and on a host that takes no policy', () => {
    const verdict = ask()
    for (const over of [{ enabled: false }, { backend: undefined }, { hostConfines: false }] as Array<Partial<SandboxScope>>) {
      expect(run(verdict, 'acceptEdits', tool, { ...scope(), ...over })).toBe(verdict)
    }
  })
})
