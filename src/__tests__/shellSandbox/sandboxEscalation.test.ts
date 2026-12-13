/**
 * The permission gate and the sandbox (F-44): how an allowed shell call is
 * recorded as admitted, and what the two escalation arguments do to a verdict.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildNativeHooks } from '../../nativeFeatures'
import { WINDOWS_NATIVE_BACKEND, type ConfinementBackend } from '../../permissions/confinementBackend'
import { isHostedToolReadOnly } from '../../permissions/hostedToolReadOnly'
import { shellDefaultVerdict } from '../../permissions/shellDefaultVerdict'
import { shellToolSelfVerdict } from '../../permissions/shellDirectoryGuard'
import type { WorkingState } from '../../runtime/RuntimeTypes'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../../runtime/testing/noopAdapters'
import { forgetSandboxDenialsForTesting, rememberSandboxDenial } from '../../shellSandbox/shellCallConfinement'
import { configureShellSandboxService } from '../../shellSandbox/shellSandboxHolder'
import { ShellSandboxService } from '../../shellSandbox/ShellSandboxService'
import {
  decideToolPermission,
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

function contextFor(tool: ToolContract, mode: string, lists: { allow?: string[]; deny?: string[] } = {}): ToolCallContext {
  const base = createEmptyAppState()
  const appState: WorkingState = {
    ...base,
    permissionRules: {
      ...base.permissionRules,
      mode,
      extraWorkspaceRoots: new Map(),
      ruleLists: { allow: lists.allow ?? [], deny: lists.deny ?? [], ask: [] },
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

/** Installs a loaded service whose setting is `enabled`. */
async function installSandbox(enabled: boolean, backend: unknown = hostBackend()): Promise<void> {
  const never = () => new Promise<never>(() => {})
  const service = new ShellSandboxService({
    host: {
      backend: async () => backend as never,
      readiness: async () => ({ prepared: true }),
      prepare: never,
      revoke: never,
      cancelPrepare: async () => {},
    },
    readEnabled: async () => enabled,
    writeEnabled: async () => {},
  })
  await service.load()
  configureShellSandboxService(service)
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
  beforeEach(() => installSandbox(true))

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
  const allowed = (admission?: 'acceptEditsWrite' | 'allowRule'): ToolPermissionVerdict => ({
    decision: 'allow',
    updatedInput: { command: 'mkdir build', ...ASKING },
    permissionResult: undefined,
    ...(admission ? { admission } : {}),
  })
  const escalate = (verdict: ToolPermissionVerdict, backend: ConfinementBackend | undefined, toolUsed = tool) =>
    sandboxEscalation(toolUsed, { command: 'mkdir build', ...ASKING }, contextFor(toolUsed, 'acceptEdits'), verdict, {
      enabled: true,
      backend,
    })

  it('asks where the sandbox would refuse the call for want of a backend', () => {
    expect(escalate(allowed('acceptEditsWrite'), undefined).decision).toBe('ask')
    expect(escalate(allowed('acceptEditsWrite'), { ...BACKEND, available: false }).decision).toBe('ask')
    expect(escalate(allowed('acceptEditsWrite'), BACKEND, shellTool('Bash')).decision).toBe('ask')
  })

  it('returns the verdict it was given for another tool, a deny, and the setting off', () => {
    const verdict = allowed('acceptEditsWrite')
    const other = declareTool({
      name: 'Read',
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => 'reads',
      call: async () => ({ data: '' }),
    }) as unknown as ToolContract
    expect(escalate(verdict, BACKEND, other)).toBe(verdict)
    const deny: ToolPermissionVerdict = { decision: 'deny', message: 'no' }
    expect(escalate(deny, BACKEND)).toBe(deny)
    expect(
      sandboxEscalation(tool, { command: 'mkdir build', ...ASKING }, contextFor(tool, 'acceptEdits'), verdict, {
        enabled: false,
        backend: BACKEND,
      }),
    ).toBe(verdict)
    expect(escalate(allowed('allowRule'), BACKEND)).toEqual(allowed('allowRule'))
  })
})
