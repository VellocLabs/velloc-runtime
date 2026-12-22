/**
 * `tool.offer` (F-25): what one loop's model is shown of the session's tool
 * pool. Through a real `ModRuntime` and the real request serializer: a tool
 * kept from the main conversation's request while a subagent's request still
 * carries it, one ask per tool per loop, a tool joining later asked, the
 * asks again after `$.ui.invalidate`, a call refused alone, and `$.tool.call`
 * still reaching a tool not offered.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { isToolOfferResult, toolOfferProblem, type ToolOfferInput } from '../mods/toolOfferEvent'
import { ENGINE_PROVIDER } from '../mods/agentEvents'
import { linkModChild, modsForAgentLoop, registerModSlot } from '../mods/modSlotRegistry'
import type { ToolCallMods } from '../mods/toolCallEvent'
import { RAISED_EVENTS, REFUSING_EVENTS } from '../mods/modAdmission'
import { agentLoopExtensions } from '../engine/extensionSeam'
import { serializeToolsForModel } from '../engine/turn/bridgeSerialization'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import { callToolForMod } from '../toolkit/run/executeToolCall'
import { registerDeferrableSkills } from '../toolkit/run/deferredTools'
import { notOfferedCallMessage, offerModelCall } from '../toolkit/run/toolCallAdmission'
import { seedForkToolOffer, settleToolOffer } from '../toolkit/run/toolOfferLists'
import { getToolsForHostManifest } from '../toolkit/toolRegistry'
import type { QueryRuntimeDeps } from '../runtime/interfaces/QueryRuntimeDeps'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
const undo: Array<() => void> = []
afterEach(() => {
  for (const step of undo.splice(0)) step()
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

let uniq = 0
let uuid = 0
const DEPS = { uuid: () => `uuid-${++uuid}` } as QueryRuntimeDeps

/** A session slot whose modules are `register` bodies, by plugin. */
function slot(modules: Record<string, string>, sessionId = 'sess-offer') {
  const reports: string[] = []
  const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({ plugin, path: `${plugin}/hooks/register.js` }))
  const runtime: ModRuntime = new ModRuntime({
    modules: refs,
    readModule: async path => `export function register(on) {\n${modules[path.split('/')[0]!]}\n}\n// load ${++uniq}`,
    openWorker: async (): Promise<ModWorkerHandle> => {
      const channel = new MessageChannel()
      open.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      let settle!: (closed: { reason: 'closed' | 'crashed' }) => void
      const closed = new Promise<{ reason: 'closed' | 'crashed' }>(resolve => {
        settle = resolve
      })
      return { port: channel.port1, closed, close: () => settle({ reason: 'closed' }) }
    },
    session: { id: () => sessionId, cwd: () => '/work/project' },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  return { runtime, reports }
}

/** The hook body that records each ask in `globalThis.asks` of the worker
 *  and logs it, answering with `answer` (a JS expression over `e`). */
const offering = (answer: string, matcher = '{}') => `
  on('tool.offer', ${matcher}, ($, e) => {
    $.ui.log('ask ' + JSON.stringify(e));
    return ${answer};
  });
  on('prompt.submit', async ($, e, next) => {
    if (e.text.startsWith('invalidate')) {
      const agentId = e.text.split(' ')[1];
      await $.ui.invalidate('tool.offer', agentId ? { agentId } : undefined);
    }
    return next(e);
  });
`

function asksIn(reports: string[]): ToolOfferInput[] {
  return reports
    .map(line => /: ask (.*)$/.exec(line)?.[1])
    .filter((json): json is string => json !== undefined)
    .map(json => JSON.parse(json) as ToolOfferInput)
}

type Calls = string[]

function plainTools(names: string[], calls: Calls = []): ToolContract[] {
  return names.map(name =>
    declareTool({
      name,
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => `${name} does its thing`,
      call: async () => {
        calls.push(name)
        return { data: { ok: true, tool: name } }
      },
    }) as unknown as ToolContract,
  )
}

/** A loop's call context: its own runtime identity (`key`), its pool, its mods. */
function loopContext(tools: readonly ToolContract[], mods: unknown, key: object = {}): ToolCallContext {
  let appState = createEmptyAppState()
  const context = createNoopToolUseContext({
    tools: [...tools],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: updater => {
      appState = updater(appState)
    },
    sessionId: 'sess-offer',
  })
  context.readAppState = () => appState
  context.writeAppState = updater => {
    appState = updater(appState)
  }
  context.options.mods = mods as ToolCallContext['options']['mods']
  context.options.runtimeConfig = key as never
  context.messages = [{ type: 'user', uuid: 'first-row', message: { role: 'user', content: 'hi' } } as never]
  return context
}

async function requestTools(context: ToolCallContext): Promise<string[]> {
  return (await serializeToolsForModel({ callContext: context, querySource: 'sdk' })).map(tool => tool.name)
}

describe("one request's own tools", () => {
  it('are all listed, also under the name of a tool the session hides', async () => {
    const key = {}
    registerDeferrableSkills([{ name: 'lookups', defaultDeferred: true, toolNames: ['look_up'] }], key)
    const context = loopContext(plainTools(['look_up']), undefined, key)
    expect(await requestTools(context)).toEqual([])
    context.options.listsEveryTool = true
    expect(await requestTools(context)).toEqual(['look_up'])
  })
})

describe('the event', () => {
  it('is raised, refuses, and pins every field', () => {
    expect(RAISED_EVENTS).toContain('tool.offer')
    expect(REFUSING_EVENTS).toContain('tool.offer')
    expect(isToolOfferResult({ isOffered: false })).toBe(true)
    expect(isToolOfferResult({ isOffered: true, breakPromptCache: true })).toBe(true)
    expect(isToolOfferResult({ isOffered: 'no' })).toBe(false)
    expect(isToolOfferResult({ isOffered: true, breakPromptCache: 1 })).toBe(false)
    const input: ToolOfferInput = { tool: 'Bash', provider: ENGINE_PROVIDER, for: 'list' }
    expect(toolOfferProblem(input, { ...input })).toBeNull()
    expect(toolOfferProblem(input, { ...input, tool: 'Read' })).toBe('tool is pinned')
    expect(toolOfferProblem(input, { ...input, for: 'call' })).toBe('for is pinned')
    expect(toolOfferProblem(input, { ...input, agentId: 'a1' })).toBe('agentId is pinned')
  })

  it('a hook narrows on `tool` and `for`; a failing hook or a moved pin passes the tool', async () => {
    const { runtime, reports } = slot({
      guard: `
        on('tool.offer', { tool: 'Bash', for: 'list' }, () => ({ isOffered: false }));
        on('tool.offer', { tool: 'Boom' }, () => { throw new Error('boom') });
        on('tool.offer', { tool: 'Moves' }, ($, e, next) => next({ ...e, tool: 'Other' }));
      `,
    })
    await runtime.ready
    const ask = (tool: string, purpose: 'list' | 'call' = 'list') =>
      runtime.toolOffer({ tool, provider: ENGINE_PROVIDER, for: purpose })
    expect(await ask('Bash')).toEqual({ isOffered: false, breakPromptCache: false })
    expect((await ask('Bash', 'call')).isOffered).toBe(true)
    expect((await ask('Read')).isOffered).toBe(true)
    expect((await ask('Boom')).isOffered).toBe(true)
    expect((await ask('Moves')).isOffered).toBe(true)
    expect(reports.join('\n')).toMatch(/boom/)
    expect(reports.join('\n')).toMatch(/tool is pinned/)
  })
})

describe('the outbound request', () => {
  it('leaves a tool out of the main conversation while a subagent request still carries it', async () => {
    const { runtime, reports } = slot({ guard: offering(`({ isOffered: !!e.agentId })`, `{ tool: 'Bash' }`) })
    await runtime.ready
    undo.push(registerModSlot('sess-offer', runtime as never))
    undo.push(linkModChild('subagent-a1', 'sess-offer'))
    // The session's pool comes from the hosted catalog (`getToolsForHostManifest`).
    const pool = getToolsForHostManifest({
      hostedTools: [
        { name: 'Bash', description: 'Runs a command.', parameters: { type: 'object', properties: {} } },
        { name: 'Read', description: 'Reads a file.', parameters: { type: 'object', properties: {} } },
      ],
    } as never)
    expect(pool.map(tool => tool.name)).toEqual(expect.arrayContaining(['Bash', 'Read']))

    const main = loopContext(pool, runtime)
    const childMods = agentLoopExtensions(modsForAgentLoop('subagent-a1', 'a1'), 'a1', 'Explore')
    const child = loopContext(pool, childMods)

    const mainTools = await requestTools(main)
    const childTools = await requestTools(child)
    expect(mainTools).not.toContain('Bash')
    expect(mainTools).toContain('Read')
    expect(childTools).toContain('Bash')
    expect(childTools).toContain('Read')
    // Still in the main conversation's pool.
    expect(main.options.tools.map(tool => tool.name)).toContain('Bash')
    expect(asksIn(reports)).toEqual([
      { tool: 'Bash', provider: ENGINE_PROVIDER, for: 'list' },
      { tool: 'Bash', provider: ENGINE_PROVIDER, for: 'list', agentId: 'a1', subagentType: 'Explore' },
    ])
  })

  it('asks once per tool per loop; a tool that joins later is asked as it joins', async () => {
    const { runtime, reports } = slot({ guard: offering(`({ isOffered: e.tool !== 'Shell' })`) })
    await runtime.ready
    const context = loopContext(plainTools(['Shell', 'Peek']), runtime)
    expect(await requestTools(context)).toEqual(['Peek'])
    expect(await requestTools(context)).toEqual(['Peek'])
    expect(asksIn(reports).map(ask => ask.tool).sort()).toEqual(['Peek', 'Shell'])
    context.options.tools = [...context.options.tools, ...plainTools(['Later'])]
    expect(await requestTools(context)).toEqual(['Peek', 'Later'])
    expect(asksIn(reports).map(ask => ask.tool).sort()).toEqual(['Later', 'Peek', 'Shell'])
  })

  it('a measurement of the window reads the list and asks nothing', async () => {
    const { runtime, reports } = slot({ guard: offering(`({ isOffered: e.tool !== 'Shell' })`) })
    await runtime.ready
    const context = loopContext(plainTools(['Shell', 'Peek']), runtime)
    const measured = async () => (await serializeToolsForModel({ callContext: context })).map(tool => tool.name)
    expect(await measured()).toEqual(['Shell', 'Peek'])
    expect(asksIn(reports)).toEqual([])
    expect(await requestTools(context)).toEqual(['Peek'])
    expect(await measured()).toEqual(['Peek'])
    expect(asksIn(reports)).toHaveLength(2)
  })

  it('two requests at once ask each tool once', async () => {
    const { runtime, reports } = slot({ guard: offering(`({ isOffered: e.tool !== 'Shell' })`) })
    await runtime.ready
    const context = loopContext(plainTools(['Shell', 'Peek']), runtime)
    const [first, second] = await Promise.all([requestTools(context), requestTools(context)])
    expect(first).toEqual(['Peek'])
    expect(second).toEqual(['Peek'])
    expect(asksIn(reports)).toHaveLength(2)
  })

  it('with no hook on the event every tool is sent and nothing is asked', async () => {
    const { runtime } = slot({ quiet: `on('prompt.submit', ($, e, next) => next(e))` })
    await runtime.ready
    const context = loopContext(plainTools(['Shell', 'Peek']), runtime)
    expect(await requestTools(context)).toEqual(['Shell', 'Peek'])
  })
})

describe('asked anew', () => {
  it('after $.ui.invalidate a changed answer waits for a compaction, unless it breaks the prompt cache', async () => {
    const { runtime, reports } = slot({
      guard: `
        let hidden = false;
        let breaks = false;
        on('tool.offer', { tool: 'Shell' }, ($, e) => { $.ui.log('ask ' + JSON.stringify(e)); return { isOffered: !hidden, breakPromptCache: breaks } });
        on('prompt.submit', async ($, e, next) => {
          if (e.text === 'hide') { hidden = true; await $.ui.invalidate('tool.offer') }
          if (e.text === 'show now') { hidden = false; breaks = true; await $.ui.invalidate('tool.offer') }
          if (e.text === 'other loop') await $.ui.invalidate('tool.offer', { agentId: 'a9' });
          return next(e);
        });
      `,
    })
    await runtime.ready
    const context = loopContext(plainTools(['Shell', 'Peek']), runtime)
    expect(await requestTools(context)).toEqual(['Shell', 'Peek'])

    // Another loop's ask again changes nothing here.
    await runtime.promptSubmit('other loop')
    expect(await requestTools(context)).toEqual(['Shell', 'Peek'])
    expect(asksIn(reports)).toHaveLength(1)

    await runtime.promptSubmit('hide')
    expect(await requestTools(context)).toEqual(['Shell', 'Peek'])
    expect(asksIn(reports)).toHaveLength(2)
    // A compaction starts a new thread: the waiting answer applies.
    context.messages = [{ type: 'system', subtype: 'compact_boundary', uuid: 'boundary-1' } as never]
    expect(await requestTools(context)).toEqual(['Peek'])

    await runtime.promptSubmit('show now')
    expect(await requestTools(context)).toEqual(['Shell', 'Peek'])
  })

  it('an ask again cut short by an abort is asked again at the next request', async () => {
    const { runtime, reports } = slot({
      guard: `
        let hidden = false;
        on('tool.offer', { tool: 'Shell' }, ($, e) => { $.ui.log('ask ' + JSON.stringify(e)); return { isOffered: !hidden, breakPromptCache: true } });
        on('prompt.submit', async ($, e, next) => {
          if (e.text === 'hide') { hidden = true; await $.ui.invalidate('tool.offer') }
          return next(e);
        });
      `,
    })
    await runtime.ready
    const context = loopContext(plainTools(['Shell', 'Peek']), runtime)
    expect(await requestTools(context)).toEqual(['Shell', 'Peek'])
    await runtime.promptSubmit('hide')
    const stopped = new AbortController()
    stopped.abort()
    context.cancelSource = stopped
    await requestTools(context).catch(() => undefined)
    context.cancelSource = new AbortController()
    expect(await requestTools(context)).toEqual(['Peek'])
    expect(asksIn(reports).filter(ask => ask.tool === 'Shell').length).toBeGreaterThanOrEqual(2)
  })

  it('a fork keeps the list its parent held, asking nothing', async () => {
    const { runtime, reports } = slot({ guard: offering(`({ isOffered: false })`, `{ tool: 'Shell' }`) })
    await runtime.ready
    const forkKey = {}
    seedForkToolOffer(forkKey, ['Shell'])
    const fork = loopContext(plainTools(['Shell', 'Peek']), agentLoopExtensions(modsForAgentLoop('subagent-f1', 'f1'), 'f1', 'fork'), forkKey)
    undo.push(registerModSlot('sess-offer', runtime as never))
    undo.push(linkModChild('subagent-f1', 'sess-offer'))
    expect(await requestTools(fork)).toEqual(['Peek'])
    expect(asksIn(reports)).toEqual([])
  })

  it('ToolSearch not offered stays while an offered tool waits behind it', async () => {
    const { runtime } = slot({ guard: offering(`({ isOffered: false })`, `{ tool: 'ToolSearch' }`) })
    await runtime.ready
    const tools = plainTools(['ToolSearch', 'Deferred', 'Peek'])
    const waiting = loopContext(tools, runtime)
    const out = await settleToolOffer(waiting, tools, tool => tool.name === 'Deferred', 'sdk')
    expect(out.has('ToolSearch')).toBe(false)
    const none = loopContext(tools, runtime)
    expect((await settleToolOffer(none, tools, () => false, 'sdk')).has('ToolSearch')).toBe(true)
  })
})

describe('calls', () => {
  /** The ask ahead of `tool.call` for one model call: its refusal text, or '' when it goes on. */
  async function admit(context: ToolCallContext, tool: string): Promise<string> {
    const block = { type: 'tool-call', toolCallId: `call-${++uuid}`, toolName: tool, args: {} } as never
    const reply = { type: 'assistant', uuid: `reply-${uuid}`, message: { role: 'assistant', content: [] } } as never
    const offer = offerModelCall(block, reply, context, DEPS)
    let refused = ''
    for (;;) {
      const step = await offer.next()
      if (step.done) return step.value ? '' : refused
      refused += JSON.stringify(step.value)
    }
  }

  it('a model call is asked for that call alone; $.tool.call still reaches a tool not offered', async () => {
    const calls: Calls = []
    const { runtime, reports } = slot({ guard: offering(`({ isOffered: false })`, `{ tool: 'Shell', for: 'call' }`) })
    await runtime.ready
    const context = loopContext(plainTools(['Shell', 'Peek'], calls), runtime)

    // Offered in the list (the hook narrows on `for: "call"`), refused at the call.
    expect(await requestTools(context)).toEqual(['Shell', 'Peek'])
    const refused = await admit(context, 'Shell')
    expect(refused).toContain('is not offered to you here')
    expect(await admit(context, 'Peek')).toBe('')
    expect(asksIn(reports)).toEqual([{ tool: 'Shell', provider: ENGINE_PROVIDER, for: 'call' }])

    // The run stages read the runtime's config: this context has the default one.
    const own = loopContext(plainTools(['Shell', 'Peek'], calls), runtime)
    delete own.options.runtimeConfig
    const result = await callToolForMod({
      input: { tool: 'Shell' },
      mods: runtime as ToolCallMods,
      context: { plugin: 'guard', hook: 'prompt.submit' } as never,
      canUseTool: async () => ({ behavior: 'allow' }) as never,
      callContext: own,
      deps: DEPS,
    })
    expect({ calls, result }).toMatchObject({ calls: ['Shell'] })
    expect(JSON.stringify(result)).toContain('Shell')
    // The plugin's own call asked nothing.
    expect(asksIn(reports)).toHaveLength(1)
  })

  it('the refusal names the tool', () => {
    expect(notOfferedCallMessage('Shell')).toContain('"Shell"')
  })
})
