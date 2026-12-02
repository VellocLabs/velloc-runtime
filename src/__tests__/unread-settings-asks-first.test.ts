/**
 * A session that started with a settings file it could not read asks before
 * every call that is not read-only: no allow rule, mode or tool answer runs
 * it unasked, and where nobody can be asked the call is refused.
 */
import { describe, expect, it } from 'vitest'
import type { ModelReplyRow, WorkingState } from '../runtime/RuntimeTypes'
import type { QueryRuntimeDeps, QueryToolUseBlock } from '../runtime/interfaces/QueryRuntimeDeps'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import {
  askFirstWhileSettingsUnread,
  askStage,
  decideToolPermission,
  verdictStage,
  UNREAD_SETTINGS_ASK_REASON,
} from '../toolkit/run/toolPermissionGate'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'

const PROJ = '/work/project'
const UNREAD = [{ path: '/home/u/.velloc/settings.json', reason: 'malformed' as const }]

function makeTool(
  name: string,
  extra: { readsOnly?: boolean; haltsForUser?: boolean; selfDenies?: boolean } = {},
): ToolContract {
  return declareTool({
    name,
    argsSchema: { type: 'object' as const, properties: {} },
    description: async () => `${name} test tool`,
    call: async () => ({ data: { ok: true } }),
    readsOnly: () => extra.readsOnly === true,
    ...(extra.haltsForUser ? { haltsForUser: () => true } : {}),
    ...(extra.selfDenies ? { selfVerdict: async () => ({ behavior: 'deny' as const, message: 'no' }) } : {}),
  }) as unknown as ToolContract
}

/** Runs the verdict and the ask for one call; the updates the ask stage gave and how it ended. */
async function settle(tool: ToolContract, ctx: ReturnType<typeof contextFor>, id: string) {
  const run = {
    tool,
    rawInput: { command: 'touch x' },
    callContext: ctx,
    block: { type: 'tool-call', toolCallId: id, toolName: tool.name, args: {} } as unknown as QueryToolUseBlock,
    modelReply: { type: 'assistant', uuid: 'a', message: { content: [] } } as unknown as ModelReplyRow,
    deps: { uuid: () => 'u' } as QueryRuntimeDeps,
  } as never
  await verdictStage(run).next()
  const stage = askStage(run)
  const updates: Array<Record<string, unknown>> = []
  let step = await stage.next()
  while (!step.done) {
    updates.push(step.value as Record<string, unknown>)
    step = await stage.next()
  }
  return { updates, ended: step.value }
}

function contextFor(rules: Partial<WorkingState['permissionRules']>, tools: ToolContract[]) {
  const appState: WorkingState = {
    ...createEmptyAppState(),
    permissionRules: { mode: 'default', extraWorkspaceRoots: new Map(), ...rules },
  }
  const context = createNoopToolUseContext({
    tools,
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: 'sess-unread',
  })
  context.readAppState = () => appState
  return context
}

describe('a session with an unread settings file', () => {
  it('asks before a call that is not read-only, and runs it once the person allows', async () => {
    const tool = makeTool('Shell')
    const ctx = contextFor({ unreadSettings: UNREAD }, [tool])

    const verdict = await decideToolPermission(tool, { command: 'touch x' }, ctx)
    expect(verdict).toMatchObject({
      decision: 'ask',
      safety: true,
      userOnly: true,
      reason: UNREAD_SETTINGS_ASK_REASON,
    })
    if (verdict.decision !== 'ask') return

    const resumed = await decideToolPermission(tool, { command: 'touch x' }, ctx, {
      ...verdict.resume,
      askedInput: verdict.requestedInput,
    })
    expect(resumed).toMatchObject({ decision: 'allow', updatedInput: { command: 'touch x' } })
  })

  it('asks in spite of an allow rule added in the session', async () => {
    // The tool itself refuses, so only the rule can allow the call.
    const tool = makeTool('Shell', { selfDenies: true })
    const rules = { ruleLists: { allow: ['Shell'], deny: [], ask: [] }, allowRuleBook: { session: ['Shell'] } }
    const healthy = await decideToolPermission(tool, { command: 'touch x' }, contextFor(rules, [tool]))
    expect(healthy.decision).toBe('allow')

    const verdict = await decideToolPermission(
      tool,
      { command: 'touch x' },
      contextFor({ ...rules, unreadSettings: UNREAD }, [tool]),
    )
    expect(verdict.decision).toBe('ask')
  })

  it('asks for an edit in the accept-edits mode', async () => {
    const tool = makeTool('Write')
    const input = { file_path: `${PROJ}/src/a.ts`, content: 'x' }
    const healthy = await decideToolPermission(tool, input, contextFor({ mode: 'acceptEdits' }, [tool]))
    expect(healthy.decision).toBe('allow')

    const verdict = await decideToolPermission(
      tool,
      input,
      contextFor({ mode: 'acceptEdits', unreadSettings: UNREAD }, [tool]),
    )
    expect(verdict.decision).toBe('ask')
  })

  it('offers to keep a rule for this call, never for the whole tool', async () => {
    const tool = makeTool('Bash')
    const verdict = await decideToolPermission(
      tool,
      { command: 'touch x' },
      contextFor({ unreadSettings: UNREAD }, [tool]),
    )
    expect(verdict.decision).toBe('ask')
    if (verdict.decision !== 'ask') return
    expect(verdict.metadata?.suggestedRule).toBeDefined()
    expect(verdict.metadata?.suggestedRule).not.toBe('Bash')
  })

  it('an allow an extension gave over a refusal becomes an ask, and its ask one only the person allows', () => {
    const tool = makeTool('Shell')
    const ctx = contextFor({ unreadSettings: UNREAD }, [tool])
    const lifted = askFirstWhileSettingsUnread(tool, {}, ctx, {
      decision: 'allow',
      updatedInput: {},
      permissionResult: { behavior: 'allow', updatedInput: {} },
    })
    expect(lifted).toMatchObject({ decision: 'ask', safety: true, userOnly: true })

    const asked = askFirstWhileSettingsUnread(tool, {}, ctx, {
      decision: 'ask',
      requestedInput: {},
      safety: false,
      resume: { stage: 'hook', ruleSet: undefined as never },
    })
    expect(asked).toMatchObject({ decision: 'ask', safety: true, userOnly: true, resume: { stage: 'hook' } })

    const healthy = contextFor({}, [tool])
    const allow = { decision: 'allow' as const, updatedInput: {}, permissionResult: undefined }
    expect(askFirstWhileSettingsUnread(tool, {}, healthy, allow)).toBe(allow)
  })

  it('keeps an ask that a rule made, as one no extension lifts', async () => {
    const tool = makeTool('Shell')
    const rules = { unreadSettings: UNREAD, ruleLists: { allow: [], deny: [], ask: ['Shell'] } }
    const verdict = await decideToolPermission(tool, {}, contextFor(rules, [tool]))
    expect(verdict).toMatchObject({ decision: 'ask', safety: true, userOnly: true, resume: { stage: 'rule' } })
  })

  it('asks for a tool that cannot say whether its call is read-only', async () => {
    const tool = declareTool({
      name: 'Odd',
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => 'odd',
      call: async () => ({ data: null }),
      readsOnly: () => {
        throw new Error('no answer')
      },
    }) as unknown as ToolContract
    const verdict = await decideToolPermission(tool, {}, contextFor({ unreadSettings: UNREAD }, [tool]))
    expect(verdict.decision).toBe('ask')
  })

  it('still refuses what a deny rule names', async () => {
    const tool = makeTool('Shell')
    const rules = { unreadSettings: UNREAD, ruleLists: { allow: [], deny: ['Shell'], ask: [] } }
    const verdict = await decideToolPermission(tool, {}, contextFor(rules, [tool]))
    expect(verdict.decision).toBe('deny')
  })

  it('does not ask for a read-only call, nor for a tool that asks the person itself', async () => {
    const reader = makeTool('Lookup', { readsOnly: true })
    const asker = makeTool('Question', { haltsForUser: true })
    const ctx = contextFor({ unreadSettings: UNREAD }, [reader, asker])
    expect((await decideToolPermission(reader, {}, ctx)).decision).toBe('allow')
    expect((await decideToolPermission(asker, {}, ctx)).decision).toBe('allow')
  })

  it('refuses the call in a session that cannot ask: a refusal row, nothing left pending', async () => {
    const tool = makeTool('Shell')
    const settled = await settle(tool, contextFor({ unreadSettings: UNREAD, suppressAsks: true }, [tool]), 'c1')
    expect(settled.ended).toBe('stop')
    expect(settled.updates).toHaveLength(1)
    expect(settled.updates[0]).toHaveProperty('message')
    expect(settled.updates[0]).not.toHaveProperty('pendingToolUse')
  })

  it('refuses the call in the mode that never asks', async () => {
    const tool = makeTool('Shell')
    const settled = await settle(tool, contextFor({ mode: 'dontAsk', unreadSettings: UNREAD }, [tool]), 'c2')
    expect(settled.ended).toBe('stop')
    expect(settled.updates[0]).toHaveProperty('message')
    expect(settled.updates[0]).not.toHaveProperty('pendingToolUse')
  })

  it('refuses the call in a run with no dialog, where an ordinary ask would be left pending', async () => {
    const tool = makeTool('Shell')
    const unread = contextFor({ unreadSettings: UNREAD }, [tool])
    unread.requestToolUseConfirm = undefined
    const refused = await settle(tool, unread, 'c3')
    expect(refused.updates[0]).toHaveProperty('message')
    expect(refused.updates[0]).not.toHaveProperty('pendingToolUse')

    const healthy = contextFor({ ruleLists: { allow: [], deny: [], ask: ['Shell'] } }, [tool])
    healthy.requestToolUseConfirm = undefined
    const pending = await settle(tool, healthy, 'c4')
    expect(pending.updates[0]).toHaveProperty('pendingToolUse')
  })
})

describe('a session whose settings all read', () => {
  it('runs a call with no rule unasked', async () => {
    const tool = makeTool('Shell')
    const verdict = await decideToolPermission(tool, {}, contextFor({}, [tool]))
    expect(verdict.decision).toBe('allow')
  })
})
