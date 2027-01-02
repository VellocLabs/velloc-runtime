// A sub-agent's or teammate's permission ask is shown in its owner's session (F-13 5-4-12):
// the owner's queue takes it with an origin, the owner's answer settles the child's call,
// the child's interrupt withdraws it, and the owner's rule edits reach its descendants.

import { describe, expect, it } from 'vitest'
import { declareTool } from '../toolkit/toolContract'
import { executeToolCall } from '../toolkit/run/executeToolCall'
import {
  AgentPermissionCoordinator,
  NO_OWNER_FOR_ASK_FEEDBACK,
  type ApprovalRelay,
} from '../browser/worker/AgentPermissionCoordinator'
import { PermissionRelayRouter, type PermissionRelayRouterHost, type RelayTargetWorker } from '../browser/worker/PermissionRelayRouter'
import { deriveChildToolContext } from '../agents/forkedRun'
import type { QueryRuntimeDeps } from '../runtime/interfaces/QueryRuntimeDeps'
import type { ApprovalOrigin, ModelReplyRow, PendingApproval, ToolUseConfirmResolution, WorkingState } from '../runtime/RuntimeTypes'
import type { RuleEdit } from '../permissions/ruleUpdates'
import { NoopPlatformCapabilities, createEmptyAppState, createNoopToolUseContext } from '../runtime/testing/noopAdapters'
import { attachTransientHook } from '../lifecycleHooks/sessionScopedHooks'
import type { PlatformCapabilities } from '../runtime/interfaces/PlatformCapabilities'

const DEPS = { uuid: () => 'test-uuid' } as QueryRuntimeDeps
const CHILD = 'subagent-child-1'
const ORIGIN: ApprovalOrigin = { sessionId: CHILD, taskId: 'a1', kind: 'subagent', name: 'Survey the repo', agentType: 'Explore' }
/** A tool context over a throwaway app state; tests that read state rebind its accessors. */
function bareContext(tools: Parameters<typeof createNoopToolUseContext>[0]['tools']) {
  let appState = createEmptyAppState()
  return createNoopToolUseContext({
    tools,
    platformCapabilities: new NoopPlatformCapabilities() as unknown as PlatformCapabilities,
    appState,
    setAppState: updater => { appState = updater(appState) },
  })
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

/** A runtime's coordinator over an in-memory app state. */
function session() {
  let appState: WorkingState = createEmptyAppState()
  const setAppState = (updater: (prev: WorkingState) => WorkingState) => {
    appState = updater(appState)
  }
  const applied: RuleEdit[] = []
  const shared: RuleEdit[][] = []
  let states = 0
  const coordinator = new AgentPermissionCoordinator({
    emitState: () => { states++ },
    emitError: () => {},
    shareRuleEdits: edits => shared.push(edits),
  })
  coordinator.bindRuntime({
    setAppState,
    engine: { applyRuleChange: (edit: RuleEdit) => applied.push(edit) },
    conversationStore: {},
    options: {},
  } as never)
  return {
    coordinator,
    applied,
    shared,
    states: () => states,
    queue: () => appState.approvalQueue ?? [],
    setAppState,
    appState: () => appState,
  }
}

function askItem(id: string, toolName = 'Bash'): PendingApproval {
  return {
    assistantMessage: { type: 'assistant', uuid: `m-${id}`, message: { role: 'assistant', content: [] } } as unknown as ModelReplyRow,
    toolName,
    description: toolName,
    input: { command: 'npm test' },
    approvalCallId: id,
    permissionResult: { behavior: 'ask' },
    askedAtMs: 1,
  }
}

/** A child relaying to `owner` under ORIGIN. */
function relayTo(owner: ReturnType<typeof session>): ApprovalRelay {
  return (item, options, signal) => owner.coordinator.requestForChild(item, ORIGIN, options, signal)
}

/** A child session whose tool asks, wired to relay to `owner`; `mode` seeds its rule set. */
function childWorld(
  owner: ReturnType<typeof session>,
  options: { mode?: WorkingState['permissionRules']['mode']; hookOutput?: () => string; unreadSettings?: boolean } = {},
) {
  const child = session()
  if (options.mode) {
    child.setAppState(prev => ({ ...prev, permissionRules: { ...prev.permissionRules, mode: options.mode! } }))
  }
  if (options.unreadSettings) {
    // A settings file that could not be read makes every ask one only the person can allow.
    child.setAppState(prev => ({ ...prev, permissionRules: { ...prev.permissionRules, unreadSettings: [{ path: 'settings.json', reason: 'malformed' }] } }))
  }
  const calls: Array<Record<string, unknown>> = []
  const tool = declareTool({
    name: 'AskingTool',
    argsSchema: { type: 'object' as const, properties: {} },
    description: async () => 'asks for a permission',
    readsOnly: () => false,
    selfVerdict: async () => ({ behavior: 'ask', message: 'needs a grant' }),
    call: async (input: Record<string, unknown>) => {
      calls.push(input)
      return { data: { ok: true } }
    },
  })
  const capabilities = options.hookOutput
    ? (Object.assign(new NoopPlatformCapabilities(), {
        browser: { callTool: async () => ({ output: options.hookOutput!(), exit_code: 0 }) },
      }) as unknown as PlatformCapabilities)
    : undefined
  const context = createNoopToolUseContext({
    tools: [tool],
    appState: child.appState(),
    setAppState: child.setAppState,
    sessionId: CHILD,
    platformCapabilities: capabilities ?? (new NoopPlatformCapabilities() as unknown as PlatformCapabilities),
  })
  context.readAppState = () => child.appState()
  context.writeAppState = child.setAppState
  if (options.hookOutput) {
    attachTransientHook(child.setAppState, CHILD, 'PermissionRequest', 'AskingTool', { type: 'command', command: 'decide' })
  }
  let relayed = 0
  const relay = relayTo(owner)
  const counted: ApprovalRelay = (item, opts, signal) => {
    relayed++
    return relay(item, opts, signal)
  }
  context.requestToolUseConfirm = (item, opts) => child.coordinator.requestRelayed(counted, item, opts)
  const drive = async (toolCallId = 'tc') => {
    const args = { path: 'a' }
    const message = {
      type: 'assistant',
      uuid: `assistant-${toolCallId}`,
      message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName: 'AskingTool', args }] },
    } as ModelReplyRow
    const updates: Array<{ message?: unknown }> = []
    for await (const update of executeToolCall(
      { type: 'tool-call', toolCallId, toolName: 'AskingTool', args },
      message,
      async () => ({ behavior: 'allow' }),
      context,
      DEPS,
    )) {
      updates.push(update)
    }
    return JSON.stringify(updates.map(u => u.message ?? ''))
  }
  return { child, calls, drive, relayed: () => relayed }
}

describe('a relayed ask in the owner queue', () => {
  it('waits behind the owner own ask, under <child id>:<call id>, with its origin (5-4-12.1)', async () => {
    const owner = session()
    void owner.coordinator.request(askItem('own'))
    const child = session()
    void child.coordinator.requestRelayed(relayTo(owner), askItem('tc-7'))
    expect(owner.queue().map(item => item.approvalCallId)).toEqual(['own', `${CHILD}:tc-7`])
    expect(owner.queue()[1]!.origin).toEqual(ORIGIN)
    expect(owner.queue()[0]!.origin).toBeUndefined()
    expect(child.coordinator.hasRelayedAsks()).toBe(true)
  })

  it('a deny refuses that one call; the next call of the child runs once allowed (5-4-12.2)', async () => {
    const owner = session()
    const world = childWorld(owner)
    const first = world.drive('tc-1')
    await flush()
    expect(owner.queue()).toHaveLength(1)
    await owner.coordinator.resolveConfirm({ approvalCallId: `${CHILD}:tc-1`, behavior: 'reject', feedback: 'not now' })
    expect(await first).toContain('not now')
    expect(world.calls).toHaveLength(0)

    const second = world.drive('tc-2')
    await flush()
    await owner.coordinator.resolveConfirm({ approvalCallId: `${CHILD}:tc-2`, behavior: 'allow', updatedInput: { path: 'b' } })
    await second
    // The amended input runs (5-4-12.3).
    expect(world.calls).toEqual([{ path: 'b' }])
    expect(world.child.coordinator.hasRelayedAsks()).toBe(false)
  })

  it('interrupting the child withdraws it from the owner queue as aborted (5-4-12.4)', async () => {
    const owner = session()
    const child = session()
    const answer = child.coordinator.requestRelayed(relayTo(owner), askItem('tc-9'))
    expect(owner.queue()).toHaveLength(1)
    child.coordinator.resolveAllAsAbort()
    expect(await answer).toMatchObject({ approvalCallId: 'tc-9', behavior: 'abort' })
    expect(owner.queue()).toHaveLength(0)
    expect(child.coordinator.hasRelayedAsks()).toBe(false)
  })

  it('disposing the child withdraws it too', async () => {
    const owner = session()
    const child = session()
    const answer = child.coordinator.requestRelayed(relayTo(owner), askItem('tc-10'))
    child.coordinator.abortAllConfirmations('Runtime disposed.')
    expect(await answer).toMatchObject({ behavior: 'abort', feedback: 'Runtime disposed.' })
    expect(owner.queue()).toHaveLength(0)
  })

  it('stopping the owner aborts the relayed ask with its own', async () => {
    const owner = session()
    const child = session()
    const answer = child.coordinator.requestRelayed(relayTo(owner), askItem('tc-11'))
    owner.coordinator.resolveAllAsAbort()
    expect(await answer).toMatchObject({ approvalCallId: 'tc-11', behavior: 'abort' })
  })

  it('with no owner to take it the child is refused, not left waiting', async () => {
    const child = session()
    const answer = await child.coordinator.requestRelayed(() => null, askItem('tc-12'))
    expect(answer).toMatchObject({ behavior: 'reject', feedback: NO_OWNER_FOR_ASK_FEEDBACK })
    expect(child.coordinator.hasRelayedAsks()).toBe(false)
  })

  it('under dontAsk the child refuses without relaying (5-4-12.10)', async () => {
    const owner = session()
    const world = childWorld(owner, { mode: 'dontAsk' })
    await world.drive()
    expect(world.relayed()).toBe(0)
    expect(owner.queue()).toHaveLength(0)
    expect(world.calls).toHaveLength(0)
  })

  it("a hook's decision on the child side settles it and leaves the owner queue (5-4-12.7)", async () => {
    const owner = session()
    const world = childWorld(owner, {
      hookOutput: () => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }),
    })
    const statesBefore = owner.states()
    await world.drive('tc-h')
    // The ask reached the owner's queue, and the hook's allow settled it there.
    expect(world.relayed()).toBe(1)
    expect(owner.states()).toBeGreaterThan(statesBefore)
    expect(world.calls).toEqual([{ path: 'a' }])
    expect(owner.queue()).toHaveLength(0)
    expect(world.child.coordinator.hasRelayedAsks()).toBe(false)
  })

  it('an ask only the person can allow takes no hook allow and waits in the owner queue (5-4-12.8)', async () => {
    const owner = session()
    const world = childWorld(owner, {
      unreadSettings: true,
      hookOutput: () => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }),
    })
    const run = world.drive('tc-u')
    for (let i = 0; i < 5; i++) await flush()
    expect(world.relayed()).toBe(1)
    expect(owner.queue().map(item => item.approvalCallId)).toEqual([`${CHILD}:tc-u`])
    expect(world.calls).toHaveLength(0)
    await owner.coordinator.resolveConfirm({ approvalCallId: `${CHILD}:tc-u`, behavior: 'allow' })
    await run
    expect(world.calls).toHaveLength(1)
  })

  it('rule edits from the answer apply to the owner and are handed on (5-4-12.9)', async () => {
    const owner = session()
    const child = session()
    const answer = child.coordinator.requestRelayed(relayTo(owner), askItem('tc-r'))
    const edit: RuleEdit = { type: 'addRules', behavior: 'allow', rules: ['Bash(npm test)'], destination: 'session' }
    await owner.coordinator.resolveConfirm({ approvalCallId: `${CHILD}:tc-r`, behavior: 'allow', ruleEdits: [edit] })
    await answer
    expect(owner.applied).toEqual([edit])
    expect(owner.shared).toEqual([[edit]])
  })

  it('a shared edit reaches the live rule set but a mode change does not', () => {
    const child = session()
    const rule: RuleEdit = { type: 'addRules', behavior: 'allow', rules: ['Read'], destination: 'localSettings' }
    child.coordinator.applySharedRuleEdits([rule, { type: 'setMode', mode: 'bypassPermissions' }])
    expect(child.applied).toEqual([rule])
    // Taking a shared edit does not hand it on again.
    expect(child.shared).toEqual([])
  })
})

describe('the relay router', () => {
  type Fake = RelayTargetWorker & { asks: string[]; edits: RuleEdit[][]; answer: Partial<ToolUseConfirmResolution> }
  function fakeWorker(): Fake {
    const worker: Fake = {
      asks: [],
      edits: [],
      answer: { behavior: 'allow' },
      relayAskFromChild: async (item, origin) => {
        worker.asks.push(`${origin.kind}:${origin.name}:${item.approvalCallId}`)
        return { approvalCallId: item.approvalCallId, behavior: 'allow', ...worker.answer }
      },
      applySharedRuleEdits: edits => worker.edits.push([...edits]),
    }
    return worker
  }
  function router(options: { headless?: string[] } = {}) {
    const workers = new Map<string, Fake>()
    for (const id of ['main', 'child-session', 'subagent-a', 'subagent-b', 'subagent-c', 'subagent-d', 'teammate-t', 'other']) {
      workers.set(id, fakeWorker())
    }
    const subAgents: Record<string, { spawnerSessionId: string; taskId: string; description?: string; agentType?: string; background?: boolean }> = {
      'subagent-a': { spawnerSessionId: 'main', taskId: 'aA', description: 'Survey', agentType: 'Explore', background: true },
      'subagent-b': { spawnerSessionId: 'subagent-a', taskId: 'aB', agentType: 'Plan' },
      'subagent-c': { spawnerSessionId: 'child-session', taskId: 'aC', description: 'Under a child' },
      'subagent-d': { spawnerSessionId: 'main', taskId: 'aD', description: 'Forked survey', agentType: 'fork' },
    }
    const stopped: string[] = []
    const host: PermissionRelayRouterHost = {
      stopForDeniedAsk: id => stopped.push(id),
      workerOf: id => workers.get(id),
      sessionIds: () => workers.keys(),
      isHeadless: id => options.headless?.includes(id) ?? false,
      subAgentOf: id => subAgents[id],
      teammateOf: id => (id === 'teammate-t' ? { leadSessionId: 'main', name: 'reviewer' } : undefined),
    }
    return { router: new PermissionRelayRouter(host), workers, stopped }
  }
  const signal = new AbortController().signal

  it("the person's Deny on a background sub-agent's ask stops that sub-agent and still refuses the call", async () => {
    const { router: r, workers, stopped } = router()
    workers.get('main')!.answer = { behavior: 'reject' }
    const relay = r.relayFor({ sessionId: 'subagent-a', isSubAgent: true, modParentSessionId: 'main' })
    const resolution = await relay!(askItem('d'), undefined, signal)
    expect(resolution?.behavior).toBe('reject')
    expect(stopped).toEqual(['subagent-a'])
  })

  it("a hook's refusal, a withdrawal or an allow does not stop a background sub-agent", async () => {
    for (const answer of [{ behavior: 'reject', decidedBy: 'hook' }, { behavior: 'abort' }, { behavior: 'allow' }] as const) {
      const { router: r, workers, stopped } = router()
      workers.get('main')!.answer = answer
      const relay = r.relayFor({ sessionId: 'subagent-a', isSubAgent: true, modParentSessionId: 'main' })
      await relay!(askItem('h'), undefined, signal)
      expect(stopped, JSON.stringify(answer)).toEqual([])
    }
  })

  it('a background sub-agent goes on when the person keeps the browser tab', async () => {
    const { router: r, workers, stopped } = router()
    workers.get('main')!.answer = { behavior: 'reject' }
    const relay = r.relayFor({ sessionId: 'subagent-a', isSubAgent: true, modParentSessionId: 'main' })
    const item = askItem('k')
    await relay!({ ...item, permissionResult: { ...item.permissionResult, reason: 'tabHandBack' } }, undefined, signal)
    expect(stopped).toEqual([])
  })

  it("the person's Deny on a foreground sub-agent's or a teammate's ask stops nothing", async () => {
    const { router: r, workers, stopped } = router()
    workers.get('main')!.answer = { behavior: 'reject' }
    await r.relayFor({ sessionId: 'subagent-b', isSubAgent: true, modParentSessionId: 'subagent-a' })!(askItem('f'), undefined, signal)
    await r.relayFor({ sessionId: 'teammate-t', isTeammate: true, spawnerSessionId: 'main' })!(askItem('t'), undefined, signal)
    expect(stopped).toEqual([])
  })

  it('a nested sub-agent relays to the outermost owner, not its spawner (5-4-12.6)', async () => {
    const { router: r, workers } = router()
    const relay = r.relayFor({ sessionId: 'subagent-b', isSubAgent: true, modParentSessionId: 'subagent-a' })
    await relay!(askItem('x'), undefined, signal)
    expect(workers.get('main')!.asks).toEqual(['subagent:Plan:x'])
    expect(workers.get('subagent-a')!.asks).toEqual([])
  })

  it('a fork\'s relayed ask says fork, not subagent', async () => {
    const { router: r, workers } = router()
    const relay = r.relayFor({ sessionId: 'subagent-d', isSubAgent: true, modParentSessionId: 'main' })
    await relay!(askItem('f'), undefined, signal)
    expect(workers.get('main')!.asks).toEqual(['fork:Forked survey:f'])
  })

  it('a teammate relays to its lead; a child session and a top-level session do not relay (5-4-12.12)', async () => {
    const { router: r, workers } = router()
    const relay = r.relayFor({ sessionId: 'teammate-t', isTeammate: true, spawnerSessionId: 'main', teammateName: 'reviewer' })
    await relay!(askItem('y'), undefined, signal)
    expect(workers.get('main')!.asks).toEqual(['teammate:reviewer:y'])
    expect(r.relayFor({ sessionId: 'child-session' })).toBeUndefined()
    expect(r.relayFor({ sessionId: 'main' })).toBeUndefined()
  })

  it("a sub-agent of a child session relays to that child session", async () => {
    const { router: r, workers } = router()
    const relay = r.relayFor({ sessionId: 'subagent-c', isSubAgent: true, modParentSessionId: 'child-session' })
    await relay!(askItem('z'), undefined, signal)
    expect(workers.get('child-session')!.asks).toEqual(['subagent:Under a child:z'])
  })

  it('a headless run or a headless owner has no relay (5-4-12.5)', () => {
    expect(router().router.relayFor({ sessionId: 'subagent-a', isSubAgent: true, modParentSessionId: 'main', routineOriginId: 'r1' })).toBeUndefined()
    expect(router().router.relayFor({ sessionId: 'subagent-a', isSubAgent: true, modParentSessionId: 'main', isHeadless: true })).toBeUndefined()
    expect(router({ headless: ['main'] }).router.relayFor({ sessionId: 'subagent-a', isSubAgent: true, modParentSessionId: 'main' })).toBeUndefined()
  })

  it('an owner that is no longer loaded takes nothing', () => {
    const { router: r, workers } = router()
    const relay = r.relayFor({ sessionId: 'subagent-a', isSubAgent: true, modParentSessionId: 'main' })
    workers.delete('main')
    expect(relay!(askItem('w'), undefined, signal)).toBeNull()
  })

  it("the owner's rule edits reach every descendant, siblings and nested ones, and nobody else (5-4-12.9)", () => {
    const { router: r, workers } = router()
    const edit: RuleEdit = { type: 'addRules', behavior: 'allow', rules: ['Bash(npm test)'], destination: 'localSettings' }
    r.shareRuleEdits('main', [edit])
    for (const id of ['subagent-a', 'subagent-b', 'teammate-t']) expect(workers.get(id)!.edits).toEqual([[edit]])
    for (const id of ['main', 'child-session', 'subagent-c', 'other']) expect(workers.get(id)!.edits).toEqual([])
  })
})

describe('an inline fork', () => {
  it('shows its asks in the session queue with its origin (5-4-12.11)', async () => {
    const owner = session()
    const parent = bareContext([])
    parent.requestToolUseConfirm = owner.coordinator.request
    const origin: ApprovalOrigin = { sessionId: 'main', kind: 'fork', name: 'fork', agentType: 'fork' }
    const fork = deriveChildToolContext(parent, { inheritConfirm: true, confirmOrigin: origin })
    void fork.requestToolUseConfirm!(askItem('tc-f'))
    expect(owner.queue()).toEqual([expect.objectContaining({ approvalCallId: 'tc-f', origin })])
  })

  it('without a dialog refuses the call instead of staging a pending entry (5-4-12.11)', async () => {
    let appState = createEmptyAppState()
    const tool = declareTool({
      name: 'AskingTool',
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => 'asks',
      readsOnly: () => false,
      selfVerdict: async () => ({ behavior: 'ask', message: 'needs a grant' }),
      call: async () => ({ data: { ok: true } }),
    })
    const context = bareContext([tool])
    context.readAppState = () => appState
    context.writeAppState = updater => { appState = updater(appState) }
    context.agentId = 'fork-agent'
    const args = {}
    const message = {
      type: 'assistant',
      uuid: 'assistant-f',
      message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'tf', toolName: 'AskingTool', args }] },
    } as ModelReplyRow
    const updates: Array<{ pendingToolUse?: unknown; refused?: unknown }> = []
    for await (const update of executeToolCall({ type: 'tool-call', toolCallId: 'tf', toolName: 'AskingTool', args }, message, async () => ({ behavior: 'allow' }), context, DEPS)) {
      updates.push(update as never)
    }
    expect(appState.pendingPermissions ?? {}).toEqual({})
    expect(updates.some(update => update.pendingToolUse)).toBe(false)
  })
})

describe('a sub-agent that relays its asks', () => {
  it('still never halts for the user: a question tool is refused (5-4-12.12)', async () => {
    let appState = createEmptyAppState()
    appState = { ...appState, permissionRules: { ...appState.permissionRules, noInteractiveHalt: true } }
    const calls: unknown[] = []
    const tool = declareTool({
      name: 'AskTheUser',
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => 'asks the user',
      readsOnly: () => true,
      haltsForUser: () => true,
      call: async input => {
        calls.push(input)
        return { data: { ok: true } }
      },
    })
    const context = bareContext([tool])
    context.readAppState = () => appState
    context.writeAppState = updater => { appState = updater(appState) }
    const args = {}
    const message = {
      type: 'assistant',
      uuid: 'assistant-q',
      message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'tq', toolName: 'AskTheUser', args }] },
    } as ModelReplyRow
    const updates: Array<{ pendingToolUse?: unknown }> = []
    for await (const update of executeToolCall({ type: 'tool-call', toolCallId: 'tq', toolName: 'AskTheUser', args }, message, async () => ({ behavior: 'allow' }), context, DEPS)) {
      updates.push(update as never)
    }
    expect(calls).toHaveLength(0)
    expect(updates.some(update => update.pendingToolUse)).toBe(false)
    expect(appState.pendingUserInteraction ?? {}).toEqual({})
  })
})
