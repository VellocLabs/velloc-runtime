import { describe, expect, it } from 'vitest'

import type { ModelReplyRow, WorkingState } from '../../runtime/RuntimeTypes'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../../runtime/testing/noopAdapters'
import { decideShellCall } from '../../shellSandbox/shellCallConfinement'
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
    sessionId: 'sess-nested',
  })
  context.readAppState = () => appState
  return { context, invocations }
}

const BACKEND: ConfinementBackend = { ...WINDOWS_NATIVE_BACKEND, unsupportedShells: [] }

describe('a shell step a script tool runs', () => {
  it('carries the acceptEdits admission, so the sandbox confines it like the same direct call', async () => {
    const { context, invocations } = world({ behavior: 'allow', acceptEditsWrite: true }, 'acceptEdits')
    const outcome = await runNestedTool('Bash', { command: 'mkdir out' }, context, allow, PARENT)
    expect(outcome.ok).toBe(true)
    expect(invocations).toHaveLength(1)
    expect(invocations[0]?.shellAdmission).toBe('acceptEditsWrite')
    const decision = decideShellCall({ enabled: true, backend: BACKEND }, 'Bash', 'acceptEdits', invocations[0]!.shellAdmission!)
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
