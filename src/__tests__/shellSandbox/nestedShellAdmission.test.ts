import { afterEach, describe, expect, it } from 'vitest'

import { EXEC_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'

import type { ModelReplyRow, WorkingState } from '../../runtime/RuntimeTypes'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../../runtime/testing/noopAdapters'
import { decideShellCall, type SandboxScope } from '../../shellSandbox/shellCallConfinement'
import { configureShellSandboxService } from '../../shellSandbox/shellSandboxHolder'
import { ShellSandboxService } from '../../shellSandbox/ShellSandboxService'
import { runNestedTool } from '../../toolkit/builtin/exec'
import type { ToolCallContext } from '../../toolkit/toolCallContext'
import { declareTool, type ToolInvocation } from '../../toolkit/toolContract'
import { WINDOWS_NATIVE_BACKEND, type ConfinementBackend } from '../../permissions/confinementBackend'

const PARENT = {
  type: 'assistant',
  uuid: 'assistant-outer',
  message: { role: 'assistant', content: [] },
} as unknown as ModelReplyRow

const allow = async () => ({ behavior: 'allow' as const })
const PROJ = 'D:\\work\\project'
const SESSION = 'sess-nested'

/** A context with one shell tool whose own verdict is `own`; records each call's invocation. */
function world(own: Record<string, unknown>, mode: string, rules: string[] = []) {
  let appState: WorkingState = createEmptyAppState()
  appState = {
    ...appState,
    permissionRules: {
      ...appState.permissionRules,
      mode,
      ...(rules.length > 0 ? { ruleLists: { allow: rules, deny: [], ask: [] } } : {}),
    },
  } as WorkingState
  const invocations: (ToolInvocation | undefined)[] = []
  const tool = declareTool({
    name: 'Bash',
    argsSchema: { type: 'object' as const, properties: {} },
    description: async () => 'Runs a command',
    readsOnly: () => false,
    selfVerdict: async () => own as never,
    call: async (_args: unknown, _context: unknown, _decide: unknown, _row: unknown, _update: unknown, invocation?: ToolInvocation) => {
      invocations.push(invocation)
      return { data: { output: 'ok', exit_code: 0 } }
    },
  } as never)
  const context: ToolCallContext = createNoopToolUseContext({
    tools: [tool as never],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: SESSION,
  })
  context.readAppState = () => appState
  return { context, invocations }
}

const BACKEND: ConfinementBackend = { ...WINDOWS_NATIVE_BACKEND, unsupportedShells: [] }
const IN_EFFECT: SandboxScope = { enabled: true, backend: BACKEND, hostConfines: true, standing: () => 'ready' }

/** Installs a loaded service that confines every shell, with the test project opened. */
async function installSandbox(enabled: boolean): Promise<void> {
  const never = () => new Promise<never>(() => {})
  const service = new ShellSandboxService({
    host: {
      backend: async () =>
        ({
          id: 'test-backend',
          available: true,
          unavailableReason: '',
          levels: ['workspace-write'],
          unsupportedShells: [],
          enforcement: 'partial',
          confines: { writes: true, reads: false, network: false },
          preparation: 'instant',
          gaps: [],
          denialSignatures: [],
          modelNotes: [],
          tempVariables: [],
        }) as never,
      readiness: async () => ({ prepared: false }),
      prepare: never,
      revoke: never,
      cancelPrepare: async () => {},
    },
    readEnabled: async () => enabled,
    writeEnabled: async () => {},
  })
  await service.load()
  configureShellSandboxService(service)
  setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
  service.projectOpened(PROJ, SESSION)
  await service.settledSoon(PROJ, 20)
}

afterEach(() => {
  configureShellSandboxService(null)
  setHostPrimitives(undefined)
})

describe('a shell step a script tool runs', () => {
  it('carries the acceptEdits admission, so the sandbox confines it like the same direct call', async () => {
    const { context, invocations } = world({ behavior: 'allow', acceptEditsWrite: true }, 'acceptEdits')
    const outcome = await runNestedTool('Bash', { command: 'mkdir out' }, context, allow, PARENT)
    expect(outcome.ok).toBe(true)
    expect(invocations).toHaveLength(1)
    expect(invocations[0]?.shellAdmission).toBe('acceptEditsWrite')
    const decision = decideShellCall(IN_EFFECT, 'Bash', 'acceptEdits', invocations[0]!.shellAdmission!, PROJ)
    expect(decision).toMatchObject({ kind: 'run', level: 'workspace-write' })
  })

  it('carries none when the tool allowed it for another reason', async () => {
    const { context, invocations } = world({ behavior: 'allow' }, 'acceptEdits')
    await runNestedTool('Bash', { command: 'git status' }, context, allow, PARENT)
    expect(invocations).toEqual([undefined])
  })

  it('carries the allow rule that admitted it', async () => {
    const { context, invocations } = world({ behavior: 'ask', message: 'ask' }, 'acceptEdits', ['Bash(mkdir:*)'])
    const outcome = await runNestedTool('Bash', { command: 'mkdir out' }, context, allow, PARENT)
    expect(outcome.ok).toBe(true)
    expect(invocations[0]?.shellAdmission).toBe('allowRule')
  })
})

describe('a shell step a script tool runs, with the sandbox in effect', () => {
  const refuse = async () => ({ behavior: 'deny' as const, message: 'not asked' })

  it('runs a step the shell tool would ask about without an ask, admitted as confined', async () => {
    await installSandbox(true)
    const { context, invocations } = world({ behavior: 'ask', message: 'ask' }, 'acceptEdits')
    const outcome = await runNestedTool('Bash', { command: 'npm test' }, context, refuse, PARENT)
    expect(outcome.ok).toBe(true)
    expect(invocations[0]?.shellAdmission).toBe('sandboxAutoRun')
  })

  it('still asks about a git run after a directory change', async () => {
    await installSandbox(true)
    const own = { behavior: 'ask', message: 'ask', verdictReason: { type: 'other', reason: 'repository-config' } }
    const { context, invocations } = world(own, 'acceptEdits')
    const outcome = await runNestedTool('Bash', { command: 'cd $dir; git status' }, context, refuse, PARENT)
    expect(outcome.ok).toBe(false)
    expect(invocations).toEqual([])
  })

  it('still asks in default mode, and with the setting off', async () => {
    await installSandbox(true)
    const inDefault = world({ behavior: 'ask', message: 'ask' }, 'default')
    expect((await runNestedTool('Bash', { command: 'npm test' }, inDefault.context, refuse, PARENT)).ok).toBe(false)
    expect(inDefault.invocations).toEqual([])

    await installSandbox(false)
    const off = world({ behavior: 'ask', message: 'ask' }, 'acceptEdits')
    expect((await runNestedTool('Bash', { command: 'npm test' }, off.context, refuse, PARENT)).ok).toBe(false)
    expect(off.invocations).toEqual([])
  })

  it('keeps the admission of a step an allow rule admits', async () => {
    await installSandbox(true)
    const { context, invocations } = world({ behavior: 'ask', message: 'ask' }, 'acceptEdits', ['Bash(npm test)'])
    await runNestedTool('Bash', { command: 'npm test' }, context, refuse, PARENT)
    expect(invocations[0]?.shellAdmission).toBe('allowRule')
  })
})
