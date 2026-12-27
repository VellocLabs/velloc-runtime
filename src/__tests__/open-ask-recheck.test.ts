// An ask still waiting is judged again when the session's rules change (F-13 5-4-14):
// it is allowed when the same call would now run unasked, and stays up otherwise.

import { describe, expect, it, vi } from 'vitest'
import { declareTool } from '../toolkit/toolContract'
import { executeToolCall } from '../toolkit/run/executeToolCall'
import { ruleMayAnswer } from '../toolkit/run/toolPermissionGate'
import { AgentPermissionCoordinator, type ApprovalRelay } from '../browser/worker/AgentPermissionCoordinator'
import { watchOpenAsk } from '../permissions/openAskRecheck'
import { applyPermissionUpdate, type RuleEdit } from '../permissions/ruleUpdates'
import type { QueryRuntimeDeps } from '../runtime/interfaces/QueryRuntimeDeps'
import type { PlatformCapabilities } from '../runtime/interfaces/PlatformCapabilities'
import type { ApprovalOrigin, ModelReplyRow, ToolUseConfirmDecision, WorkingState } from '../runtime/RuntimeTypes'
import { NoopPlatformCapabilities, createEmptyAppState, createNoopToolUseContext } from '../runtime/testing/noopAdapters'

const DEPS = { uuid: () => 'test-uuid' } as QueryRuntimeDeps
const CHILD = 'subagent-child-1'
const ORIGIN: ApprovalOrigin = { sessionId: CHILD, taskId: 'a1', kind: 'subagent', name: 'Survey', agentType: 'Explore' }
const allow = (...rules: string[]): RuleEdit => ({ type: 'addRules', behavior: 'allow', rules, destination: 'session' })
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0))
}

/** A session's state with its watchers, as the runtime keeps them. */
function stateHolder() {
  let state: WorkingState = createEmptyAppState()
  const watchers = new Set<() => void>()
  return {
    read: () => state,
    write: (updater: (prev: WorkingState) => WorkingState) => {
      state = updater(state)
      for (const watcher of [...watchers]) watcher()
    },
    watch: (watcher: () => void) => {
      watchers.add(watcher)
      return () => { watchers.delete(watcher) }
    },
    watching: () => watchers.size,
  }
}

function edit(holder: ReturnType<typeof stateHolder>, change: RuleEdit): void {
  holder.write(prev => ({ ...prev, permissionRules: applyPermissionUpdate(prev.permissionRules, change) }))
}

/** A session with a real ask queue whose tools ask unless a rule allows them. */
function session(options: { relay?: ApprovalRelay; onShared?: (edits: readonly RuleEdit[]) => void } = {}) {
  const state = stateHolder()
  const errors: string[] = []
  const coordinator = new AgentPermissionCoordinator({
    emitState: () => {},
    emitError: code => { errors.push(code) },
    shareRuleEdits: edits => options.onShared?.(edits),
  })
  coordinator.bindRuntime({
    setAppState: state.write,
    engine: { applyRuleChange: (change: RuleEdit) => edit(state, change) },
    conversationStore: {},
    options: {},
  } as never)
  const ran: Array<Record<string, unknown>> = []
  const tools = ['Asking', 'Other'].map(name =>
    declareTool({
      name,
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => name,
      readsOnly: () => false,
      selfVerdict: async () => ({ behavior: 'ask', message: 'needs a grant' }),
      call: async (input: Record<string, unknown>, ...rest: unknown[]) => {
        const invocation = rest[4] as { shellAdmission?: string } | undefined
        ran.push({ ...input, admission: invocation?.shellAdmission })
        return { data: { ok: true } }
      },
    }),
  )
  const context = createNoopToolUseContext({
    tools,
    appState: state.read(),
    setAppState: state.write,
    platformCapabilities: new NoopPlatformCapabilities() as unknown as PlatformCapabilities,
  })
  context.readAppState = state.read
  context.writeAppState = state.write
  context.watchAppState = state.watch
  context.requestToolUseConfirm = (item, opts) =>
    options.relay ? coordinator.requestRelayed(options.relay, item, opts) : coordinator.request(item, opts)
  const call = async (toolCallId: string, toolName = 'Asking') => {
    const args = { id: toolCallId }
    const block = { type: 'tool-call' as const, toolCallId, toolName, args }
    const row = { type: 'assistant', uuid: `m-${toolCallId}`, message: { role: 'assistant', content: [block] } } as ModelReplyRow
    for await (const _ of executeToolCall(block, row, async () => ({ behavior: 'allow' }), context, DEPS)) void _
  }
  return {
    state,
    coordinator,
    errors,
    ran: () => ran.map(input => input.id),
    admissionOf: (id: string) => ran.find(input => input.id === id)?.admission,
    call,
    queue: () => (state.read().approvalQueue ?? []).map(item => item.approvalCallId),
  }
}

describe('asks waiting in one session', () => {
  it('Always allow on one releases the others the rule covers, and only those (5-4-14.1)', async () => {
    const main = session()
    const calls = [main.call('a'), main.call('b'), main.call('c', 'Other')]
    await settle()
    expect(main.queue().sort()).toEqual(['a', 'b', 'c'])
    await main.coordinator.resolveConfirm({ approvalCallId: 'a', behavior: 'allow', ruleEdits: [allow('Asking')] })
    await Promise.all(calls.slice(0, 2))
    expect(main.ran().sort()).toEqual(['a', 'b'])
    // The released call runs as one a rule allows, not as one the person approved.
    expect(main.admissionOf('b')).toBe('allowRule')
    expect(main.admissionOf('a')).not.toBe('allowRule')
    expect(main.queue()).toEqual(['c'])
    await main.coordinator.resolveConfirm({ approvalCallId: 'c', behavior: 'reject' })
    await calls[2]
    expect(main.ran()).not.toContain('c')
    expect(main.errors).toEqual([])
    // Nothing keeps watching once every ask is settled.
    expect(main.state.watching()).toBe(0)
  })

  it('Allow once, a deny rule and a mode change release nothing (5-4-14.2)', async () => {
    const main = session()
    const first = main.call('a')
    const second = main.call('b')
    await settle()
    await main.coordinator.resolveConfirm({ approvalCallId: 'a', behavior: 'allow' })
    await first
    // A call made now would run without asking.
    edit(main.state, { type: 'setMode', mode: 'bypassPermissions' })
    await settle()
    expect(main.queue()).toEqual(['b'])
    edit(main.state, { type: 'addRules', behavior: 'deny', rules: ['Asking'], destination: 'session' })
    await settle()
    expect(main.queue()).toEqual(['b'])
    await main.coordinator.resolveConfirm({ approvalCallId: 'b', behavior: 'reject' })
    await second
    expect(main.ran()).toEqual(['a'])
  })

  it('an ask only the person can allow stays (5-4-14.3)', async () => {
    const main = session()
    main.state.write(prev => ({
      ...prev,
      permissionRules: { ...prev.permissionRules, unreadSettings: [{ path: 'settings.json', reason: 'malformed' }] },
    }))
    const run = main.call('a')
    await settle()
    edit(main.state, allow('Asking'))
    await settle()
    expect(main.queue()).toEqual(['a'])
    await main.coordinator.resolveConfirm({ approvalCallId: 'a', behavior: 'reject' })
    await run
    expect(main.ran()).toEqual([])
  })
})

describe('asks relayed from a sub-agent', () => {
  it('a rule from the owner own ask releases the child ask and clears the owner queue (5-4-14.4)', async () => {
    let child: ReturnType<typeof session> | undefined
    const owner = session({ onShared: edits => child!.coordinator.applySharedRuleEdits(edits) })
    child = session({ relay: (item, opts, signal) => owner.coordinator.requestForChild(item, ORIGIN, opts, signal) })
    const own = owner.call('a')
    await settle()
    const relayed = child.call('b')
    await settle()
    expect(owner.queue()).toEqual(['a', `${CHILD}:b`])
    await owner.coordinator.resolveConfirm({ approvalCallId: 'a', behavior: 'allow', ruleEdits: [allow('Asking')] })
    await Promise.all([own, relayed])
    expect(child.ran()).toEqual(['b'])
    expect(owner.queue()).toEqual([])
    expect(child.coordinator.hasRelayedAsks()).toBe(false)
  })
})

describe('which asks a rule may answer (5-4-14.3)', () => {
  const tool = declareTool({
    name: 'Asking',
    argsSchema: { type: 'object' as const, properties: {} },
    description: async () => 'asks',
    readsOnly: () => false,
    call: async () => ({ data: null }),
  })
  type Ask = Parameters<typeof ruleMayAnswer>[1]
  const plain = {
    decision: 'ask', requestedInput: {}, message: 'm', safety: false,
    resume: { stage: 'self', ruleSet: createEmptyAppState().permissionRules },
  } as Ask

  it.each<[string, Partial<Ask>]>([
    ['a path-safety ask', { safety: true }],
    ['one only the person can allow', { userOnly: true }],
    ['an ask an extension made over the engine own', { plugin: 'some-plugin' }],
    ['an ask an extension made over an allow', { resume: { stage: 'hook', ruleSet: undefined as never } }],
    ['leaving the sandbox', { metadata: { reason: 'sandboxOverride' } as Ask['metadata'] }],
    ['leaving the write guard', { metadata: { reason: 'guardOverride' } as Ask['metadata'] }],
  ])('not %s', (_name, change) => {
    expect(ruleMayAnswer(tool, plain)).toBe(true)
    expect(ruleMayAnswer(tool, { ...plain, ...change })).toBe(false)
  })
})

it('a tool that halts for the user is never answered by a rule (5-4-14.3)', () => {
  const halting = declareTool({
    name: 'Halting',
    argsSchema: { type: 'object' as const, properties: {} },
    description: async () => 'halts',
    readsOnly: () => true,
    haltsForUser: () => true,
    call: async () => ({ data: null }),
  })
  const ask = {
    decision: 'ask', requestedInput: {}, safety: false,
    resume: { stage: 'self', ruleSet: createEmptyAppState().permissionRules },
  } as Parameters<typeof ruleMayAnswer>[1]
  expect(ruleMayAnswer(halting, ask)).toBe(false)
})

describe('watchOpenAsk', () => {
  function watching(allowedNow: () => Promise<boolean>) {
    const state = stateHolder()
    const settled: ToolUseConfirmDecision[] = []
    const judgedUnder = state.read().permissionRules
    const start = () =>
      watchOpenAsk({ readAppState: state.read, watchAppState: state.watch }, { judgedUnder, allowedNow }, decision => settled.push(decision))
    return { state, settled, start }
  }

  it('judges again only when rules or folders changed, one made before it started included', async () => {
    const allowedNow = vi.fn(async () => false)
    const world = watching(allowedNow)
    edit(world.state, allow('Read'))
    const stop = world.start()
    await settle()
    expect(allowedNow).toHaveBeenCalledTimes(1)
    world.state.write(prev => ({ ...prev }))
    await settle()
    expect(allowedNow).toHaveBeenCalledTimes(1)
    edit(world.state, { type: 'addDirectories', directories: ['/other'], destination: 'session' })
    await settle()
    expect(allowedNow).toHaveBeenCalledTimes(2)
    stop()
    edit(world.state, allow('Write'))
    await settle()
    expect(allowedNow).toHaveBeenCalledTimes(2)
    expect(world.settled).toEqual([])
  })

  it('an allow judged under rules that changed meanwhile is judged again', async () => {
    let answer!: (allowed: boolean) => void
    const allowedNow = vi.fn(() => new Promise<boolean>(resolve => { answer = resolve }))
    const world = watching(allowedNow)
    world.start()
    edit(world.state, allow('Read'))
    await settle()
    edit(world.state, { type: 'removeRules', behavior: 'allow', rules: ['Read'], destination: 'session' })
    answer(true)
    await settle()
    expect(allowedNow).toHaveBeenCalledTimes(2)
    answer(false)
    await settle()
    expect(world.settled).toEqual([])
  })

  it('an allow judged under a mode that changed meanwhile is judged again', async () => {
    const answers: Array<(allowed: boolean) => void> = []
    const allowedNow = vi.fn(() => new Promise<boolean>(resolve => { answers.push(resolve) }))
    const world = watching(allowedNow)
    world.start()
    edit(world.state, allow('Read'))
    await settle()
    edit(world.state, { type: 'setMode', mode: 'plan' })
    answers[0]!(true)
    await settle()
    expect(world.settled).toEqual([])
    expect(allowedNow).toHaveBeenCalledTimes(2)
    answers[1]!(false)
    await settle()
    expect(world.settled).toEqual([])
  })

  it('a rule added while a judgement fails is still judged', async () => {
    let fail!: (error: Error) => void
    const allowedNow = vi.fn<() => Promise<boolean>>()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
      .mockResolvedValue(true)
    const world = watching(allowedNow)
    world.start()
    edit(world.state, allow('Read'))
    await settle()
    edit(world.state, allow('Write'))
    fail(new Error('disk'))
    await settle()
    expect(world.settled).toEqual([{ behavior: 'allow', decidedBy: 'rule' }])
  })

  it('a judgement that fails leaves the ask open, and the next change is judged', async () => {
    const allowedNow = vi.fn<() => Promise<boolean>>().mockRejectedValueOnce(new Error('disk')).mockResolvedValue(true)
    const world = watching(allowedNow)
    world.start()
    edit(world.state, allow('Read'))
    await settle()
    expect(world.settled).toEqual([])
    edit(world.state, allow('Write'))
    await settle()
    expect(world.settled).toEqual([{ behavior: 'allow', decidedBy: 'rule' }])
    expect(world.state.watching()).toBe(0)
  })
})
