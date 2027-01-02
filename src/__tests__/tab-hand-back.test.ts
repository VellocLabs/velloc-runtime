/**
 * A browser tool called while the user has the tab (F-21): the call waits on a
 * card, and goes on once the tab is handed back, on the card or on the tab.
 * The REAL host tools and the REAL ask queue, over a host that answers as the
 * client does for a paused task.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostedToolDefinition } from '../browser/bridge/protocol/manifest'
import { AgentPermissionCoordinator } from '../browser/worker/AgentPermissionCoordinator'
import { setHostPrimitives } from '../models/drivers/hostPrimitives'
import type { PendingApproval } from '../runtime/RuntimeTypes'
import { buildHostTools } from '../toolkit/builtin/host/hostTools'
import { TAB_GIVEN_BACK_RESULT, TAB_KEPT_RESULT } from '../toolkit/builtin/host/tabHandBack'
import type { ToolCallContext } from '../toolkit/toolCallContext'

let nextSession = 0

function setup(options: { suppressAsks?: boolean; mode?: string; heldAfterGiveBack?: boolean } = {}) {
  const sessionId = `tab-session-${nextSession++}`
  const host = { held: true }
  const callTool = vi.fn(async ({ name }: { name: string }) =>
    host.held
      ? { data: { action: name, ok: false, error_code: 23 }, agent_meta: {} }
      : { data: { action: name, ok: true, url: 'https://example.test/after' }, agent_meta: {} },
  )
  const taskControl = vi.fn(async ({ giveBack }: { giveBack?: boolean }) => {
    const givenBack = giveBack === true && host.held && !options.heldAfterGiveBack
    if (givenBack) host.held = false
    return { held: host.held, givenBack }
  })
  let state: Record<string, unknown> = { approvalQueue: [] }
  const coordinator = new AgentPermissionCoordinator({ emitState: () => {}, emitError: () => {} })
  coordinator.bindRuntime({
    setAppState: (f: (prev: never) => never) => {
      state = f(state as never)
    },
    conversationStore: {},
    options: {},
  } as never)
  const messages: unknown[] = [{ type: 'user', uuid: 'u1', message: { role: 'user', content: 'open the page' } }]
  const context = {
    options: { sessionId, mainLoopModel: 'm', mainLoopProviderId: 'p' },
    platformCapabilities: { browser: { callTool, taskControl } },
    readAppState: () => ({
      permissionRules: { mode: options.mode ?? 'default', ...(options.suppressAsks ? { suppressAsks: true } : {}) },
    }),
    requestToolUseConfirm: coordinator.request,
    messages,
  } as unknown as ToolCallContext
  const call = async (name: string, toolCallId = 'call-1') => {
    const [tool] = buildHostTools([
      { name, description: 'd', parameters: { type: 'object', properties: {} } } as unknown as HostedToolDefinition,
    ])
    const out = await tool!.call({} as never, context, undefined as never, {} as never, undefined, { toolCallId })
    return JSON.stringify((out as { data: unknown }).data)
  }
  const queue = () => state.approvalQueue as PendingApproval[]
  const answer = (behavior: 'allow' | 'reject') =>
    coordinator.resolveConfirm({ approvalCallId: queue()[0]!.approvalCallId, behavior })
  return { host, callTool, taskControl, coordinator, context, messages, call, queue, answer }
}

const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  setHostPrimitives(['browser.taskControl'])
})
afterEach(() => {
  vi.useRealTimers()
  setHostPrimitives([])
})

describe('a browser tool while the user has the tab', () => {
  it('waits on a card for as long as the user needs, then looks at the page', async () => {
    const t = setup()
    const shot = t.call('BrowserScreenshot')
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(t.queue()).toHaveLength(1)
    expect(t.queue()[0]).toMatchObject({
      toolName: 'BrowserScreenshot',
      approvalCallId: 'call-1',
      permissionResult: { reason: 'tabHandBack', allowRulesOffered: false },
    })
    expect(t.callTool).toHaveBeenCalledTimes(1)
    expect(t.host.held).toBe(true)

    await t.answer('allow')
    expect(await shot).toContain('https://example.test/after')
    expect(t.host.held).toBe(false)
    expect(t.callTool).toHaveBeenCalledTimes(2)
    expect(t.queue()).toHaveLength(0)
  })

  it('does not repeat an action: the page must be looked at first', async () => {
    const t = setup()
    const click = t.call('BrowserClick')
    await settle()
    await t.answer('allow')
    expect(await click).toBe(JSON.stringify(TAB_GIVEN_BACK_RESULT))
    expect(t.host.held).toBe(false)
    expect(t.callTool).toHaveBeenCalledTimes(1)
  })

  it('goes on by itself when the tab is handed back on the tab', async () => {
    const t = setup()
    const page = t.call('BrowserReadPage')
    await settle()
    t.host.held = false
    await vi.advanceTimersByTimeAsync(1000)
    expect(await page).toContain('https://example.test/after')
    expect(t.queue()).toHaveLength(0)
    expect(t.taskControl.mock.calls.every(([params]) => !params.giveBack)).toBe(true)
    // Nothing is asked of the host once the card is gone.
    const asked = t.taskControl.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.taskControl).toHaveBeenCalledTimes(asked)
  })

  it('a kept tab stays with the user, and the same turn shows no second card', async () => {
    const t = setup()
    const shot = t.call('BrowserScreenshot')
    await settle()
    await t.answer('reject')
    expect(await shot).toBe(JSON.stringify(TAB_KEPT_RESULT))
    expect(t.host.held).toBe(true)

    expect(await t.call('BrowserClick', 'call-2')).toBe(JSON.stringify(TAB_KEPT_RESULT))
    expect(t.queue()).toHaveLength(0)

    t.messages.push({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'go on' } })
    const next = t.call('BrowserScreenshot', 'call-3')
    await settle()
    expect(t.queue()).toHaveLength(1)
    await t.answer('allow')
    expect(await next).toContain('https://example.test/after')
  })

  it('calls made together share one card', async () => {
    const t = setup()
    const both = Promise.all([t.call('BrowserScreenshot', 'a'), t.call('BrowserReadPage', 'b')])
    await settle()
    expect(t.queue()).toHaveLength(1)
    await t.answer('allow')
    for (const text of await both) expect(text).toContain('https://example.test/after')
  })

  it('is asked in bypass mode too: the user took the tab over themselves', async () => {
    const t = setup({ mode: 'bypassPermissions' })
    const shot = t.call('BrowserScreenshot')
    await settle()
    expect(t.queue()).toHaveLength(1)
    await t.answer('allow')
    await shot
  })

  it('an ask nobody could take is not the user keeping the tab', async () => {
    const t = setup()
    const shot = t.call('BrowserScreenshot')
    await settle()
    await t.coordinator.resolveConfirm({ approvalCallId: 'call-1', behavior: 'reject', feedback: 'no one can answer' })
    expect(await shot).toContain('actor_error_23')
  })

  it('stopping the turn leaves the tab with the user', async () => {
    const t = setup()
    const shot = t.call('BrowserScreenshot')
    await settle()
    t.coordinator.resolveAllAsAbort()
    expect(await shot).toContain('actor_error_23')
    expect(t.host.held).toBe(true)
  })

  it('a tab the host does not give back is not reported as handed back', async () => {
    const t = setup({ heldAfterGiveBack: true })
    const click = t.call('BrowserClick')
    await settle()
    await t.answer('allow')
    expect(await click).toContain('actor_error_23')
  })
})

describe('where no card can be shown', () => {
  it('a run with nobody to ask gets the refusal and never takes the tab back', async () => {
    const t = setup({ suppressAsks: true })
    expect(await t.call('BrowserScreenshot')).toContain('actor_error_23')
    expect(t.taskControl).not.toHaveBeenCalled()
  })

  it('a host without the action answers as before', async () => {
    setHostPrimitives([])
    const t = setup()
    expect(await t.call('BrowserScreenshot')).toContain('actor_error_23')
    expect(t.queue()).toHaveLength(0)
  })
})
