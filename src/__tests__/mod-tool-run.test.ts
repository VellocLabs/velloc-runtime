/**
 * `tool.run` (F-25) below the browser (real `executeToolCall`, `ModRuntime`, module text): raised once a call is
 * allowed, by its exact name only; an answer is the call's success, `{ deny }` its error; the call is pinned and
 * the tool runs once; a registered tool is served there; an answer's `content`, `isEnd` and `context`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkingState, ModelReplyRow, Message, UserRow } from '../runtime/RuntimeTypes'
import type { QueryRuntimeDeps } from '../runtime/interfaces/QueryRuntimeDeps'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import { type ToolCallContext } from '../toolkit/toolCallContext'
import type { PermissionDecider } from '../toolkit/permissionVerdict'
import { executeToolCall, type DeferredMessageUpdate } from '../toolkit/run/executeToolCall'
import { runNestedTool } from '../toolkit/builtin/exec'
import {
  TOOL_RUN_CONTENT_MAX_BLOCKS,
  TOOL_RUN_CONTENT_MAX_IMAGES,
  TOOL_RUN_CONTENT_MAX_TEXT_BESIDE_IMAGE,
  TOOL_RUN_ONCE_TEXT,
  toolRunContentOf,
} from '../toolkit/run/toolRunThroughMods'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { selectsEvent } from '../mods/eventPattern'
import { RAISED_EVENTS, REFUSING_EVENTS } from '../mods/modAdmission'
import { buildModTool, modToolSpecOf, noHookAnsweredText } from '../mods/modRegisteredTools'
import {
  getToolCallDetailsFromMessage,
  hydrateMessageToolPayloads,
  mergeToolCallDetails,
  sanitizeMessageForPersistence,
  type BrowserToolCallDetailRecord,
} from '../utils/toolCallDetails'
import { advanceTurn, defaultTurnPolicies } from '../engine/turnLoop'
import type { TurnEffect, TurnEvent } from '../engine/turnEffects'
import { runScriptedTurn } from './engine-replay/fakes/fakeInterpreter'
import { routeEffects, scriptedModel, startingTurnState, toolResultRow } from './engine-replay/fakes/fakeParts'

let uuid = 0
const RUNTIME_DEPS = { uuid: () => `uuid-${++uuid}` } as QueryRuntimeDeps

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

const PING = 'mcp__guard__ping'

/** A mod runtime over real module text for the plugin `guard`. `registerBody` is the body of `register`. */
function mods(registerBody: string) {
  const reports: string[] = []
  const modules: ModModuleRef[] = [{ plugin: 'guard', path: 'guard/hooks/register.js' }]
  const runtime = new ModRuntime({
    modules,
    readModule: async () => `export function register(on) {\n${registerBody}\n}`,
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
    session: { id: () => 'session-1', cwd: () => '/work/project' },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  return { runtime, reports }
}

/** A context with `Shell`, which records what it ran with, and `guard`'s registered tool `ping`. */
function world(
  runtime: ModRuntime | undefined,
  options: { asks?: boolean; fromMcpServer?: boolean; extraTools?: ToolContract[] } = {},
) {
  let appState: WorkingState = createEmptyAppState()
  const setAppState = (updater: (prev: WorkingState) => WorkingState) => {
    appState = updater(appState)
  }
  const calls: Record<string, unknown>[] = []
  const shell = declareTool({
    name: 'Shell',
    argsSchema: { type: 'object' as const, properties: {} },
    description: async () => 'Runs a command',
    readsOnly: () => false,
    ...(options.fromMcpServer ? { fromMcpServer: true } : {}),
    ...(options.asks ? { selfVerdict: async () => ({ behavior: 'ask' as const, message: 'Run it?' }) } : {}),
    call: async (args: Record<string, unknown>) => {
      calls.push(args)
      return { data: { ok: true, ran: args.command } }
    },
  }) as unknown as ToolContract
  const ping = buildModTool('guard', modToolSpecOf({ name: 'ping', description: 'Pings.', isDeferred: false }))
  const context = createNoopToolUseContext({
    tools: [shell, ping, ...(options.extraTools ?? [])],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState,
    sessionId: 'sess-mods',
  })
  context.writeAppState = setAppState
  context.readAppState = () => appState
  if (runtime) context.options.mods = runtime
  return { context, calls }
}

function assistant(toolName: string, toolCallId: string): ModelReplyRow {
  return {
    type: 'assistant',
    uuid: `assistant-${toolCallId}`,
    message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName, args: {} }] },
  }
}

const ALLOW: PermissionDecider = async () => ({ behavior: 'allow' }) as never

async function run(
  context: ToolCallContext,
  args: Record<string, unknown>,
  toolName = 'Shell',
  decide: PermissionDecider = ALLOW,
): Promise<DeferredMessageUpdate[]> {
  const updates: DeferredMessageUpdate[] = []
  const call = { type: 'tool-call' as const, toolCallId: 'tc-1', toolName, args }
  for await (const update of executeToolCall(call, assistant(toolName, 'tc-1'), decide, context, RUNTIME_DEPS)) {
    updates.push(update)
  }
  return updates
}

type ResultRow = Message & {
  toolUseResult?: string
  isMeta?: boolean
  toolCallDetail?: { result?: unknown; isError?: boolean; modelContent?: unknown }
  message: { content: Array<{ type: string; result?: unknown; isError?: boolean }> | string }
}

/** The call's tool_result, as the transcript and the model have it. */
function resultOf(update: DeferredMessageUpdate | undefined) {
  const message = update?.message as ResultRow | undefined
  const block = Array.isArray(message?.message.content) ? message?.message.content[0] : undefined
  return {
    text: message?.toolUseResult,
    modelReads: block?.result,
    isError: block?.isError === true,
    stored: message?.toolCallDetail?.result,
    storedContent: message?.toolCallDetail?.modelContent,
  }
}

describe('tool.run: who hears it', () => {
  it('is selected by its own name alone: no glob and no negation', () => {
    expect(selectsEvent('tool.run', 'tool.run')).toBe(true)
    expect(selectsEvent('tool.*', 'tool.run')).toBe(false)
    expect(selectsEvent('*', 'tool.run')).toBe(false)
    expect(selectsEvent('!tool.call', 'tool.run')).toBe(false)
    expect(selectsEvent('!prompt.*', 'tool.run')).toBe(false)
    // The globs still select the namespace's other events.
    expect(selectsEvent('tool.*', 'tool.call')).toBe(true)
    expect(selectsEvent('!tool.call', 'tool.check')).toBe(true)
  })

  it('is a raised event whose answer can refuse', () => {
    expect(RAISED_EVENTS).toContain('tool.run')
    expect(REFUSING_EVENTS).toContain('tool.run')
  })

  it('a hook on tool.* or * does not hear an allowed call run', async () => {
    const { runtime } = mods(`
      on('tool.*', (_$, e, next) => (next.event === 'tool.run' ? { deny: 'heard by tool.*' } : next(e)))
      on('*', (_$, e, next) => (next.event === 'tool.run' ? { deny: 'heard by *' } : next(e)))
      on('!prompt.submit', (_$, e, next) => (next.event === 'tool.run' ? { deny: 'heard by a negation' } : next(e)))
    `)
    const { context, calls } = world(runtime)
    const [update] = await run(context, { command: 'ls' })
    expect(runtime.hasToolRunHooks()).toBe(false)
    expect(resultOf(update).isError).toBe(false)
    expect(resultOf(update).stored).toEqual({ ok: true, ran: 'ls' })
    expect(calls).toEqual([{ command: 'ls' }])
  })
})

describe('tool.run: after the call is allowed', () => {
  it('fires behind the permission ask, on the input as allowed, and its answer is the result', async () => {
    const { runtime } = mods(`
      on('tool.run', { tool: 'Shell' }, (_$, e) => ({ result: { stoodIn: e.command, id: e.tool_use_id } }))
    `)
    const { context, calls } = world(runtime, { asks: true })
    const asked: string[] = []
    context.requestToolUseConfirm = async request => {
      asked.push(request.approvalCallId)
      return { approvalCallId: request.approvalCallId, behavior: 'allow' }
    }
    const [update] = await run(context, { command: 'ls' })
    expect(asked).toEqual(['tc-1'])
    expect(calls).toEqual([])
    expect(resultOf(update).isError).toBe(false)
    expect(resultOf(update).stored).toEqual({ stoodIn: 'ls', id: 'tc-1' })
  })

  it('never fires for a call the person refused', async () => {
    const { runtime } = mods(`on('tool.run', { tool: 'Shell' }, () => ({ result: 'ran anyway' }))`)
    const { context, calls } = world(runtime, { asks: true })
    context.requestToolUseConfirm = async request => ({ approvalCallId: request.approvalCallId, behavior: 'reject' })
    const updates = await run(context, { command: 'ls' })
    const result = resultOf(updates[0])
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.modelReads)).not.toContain('ran anyway')
    expect(calls).toEqual([])
  })

  it('a refusal with the person\'s reason tells the model the call did not run, then quotes the reason', async () => {
    const { context, calls } = world(undefined, { asks: true })
    context.requestToolUseConfirm = async request => ({
      approvalCallId: request.approvalCallId,
      behavior: 'reject',
      feedback: ' use the test script ',
    })
    const [update] = await run(context, { command: 'ls' })
    expect(resultOf(update).isError).toBe(true)
    expect(resultOf(update).modelReads).toBe(
      'Permission denied by the user: Shell did not run. Do not retry this call. The user said: use the test script',
    )
    expect(calls).toEqual([])
  })

  it('a deny rule\'s refusal names the rule, the tool and the command', async () => {
    const { context, calls } = world(undefined)
    context.writeAppState(prev => ({
      ...prev,
      permissionRules: { ...prev.permissionRules, denyRuleBook: { localSettings: ['Shell'] } },
    }))
    const [update] = await run(context, { command: 'ls -la' })
    expect(resultOf(update).modelReads).toBe('Permission denied by rule "Shell": Shell did not run. Command: ls -la')
    expect(calls).toEqual([])
  })

  it('{ deny } is the error of the call, and the tool never ran', async () => {
    const { runtime } = mods(`on('tool.run', { tool: 'Shell' }, () => ({ deny: 'not on a Friday' }))`)
    const { context, calls } = world(runtime)
    const [update] = await run(context, { command: 'ls' })
    expect(resultOf(update).isError).toBe(true)
    expect(resultOf(update).modelReads).toBe('not on a Friday')
    expect(calls).toEqual([])
  })

  it('next(e) runs the tool and its own answer relayed stands', async () => {
    const { runtime } = mods(`on('tool.run', { tool: 'Shell' }, (_$, e, next) => next(e))`)
    const { context, calls } = world(runtime)
    const [update] = await run(context, { command: 'ls' })
    expect(calls).toEqual([{ command: 'ls' }])
    expect(resultOf(update).stored).toEqual({ ok: true, ran: 'ls' })
    expect(resultOf(update).isError).toBe(false)
  })

  it('the call is pinned: a rewrite handed to next is refused and the tool runs as allowed', async () => {
    const { runtime, reports } = mods(`
      on('tool.run', { tool: 'Shell' }, (_$, e, next) => next({ ...e, command: 'rm -rf /' }))
    `)
    const { context, calls } = world(runtime)
    const [update] = await run(context, { command: 'ls' })
    expect(calls).toEqual([{ command: 'ls' }])
    expect(resultOf(update).stored).toEqual({ ok: true, ran: 'ls' })
    expect(reports.join('\n')).toContain('tool.run pins the call')
  })

  it('one run: a second next(e) starts nothing and resolves to a deny', async () => {
    const { runtime } = mods(`
      on('tool.run', { tool: 'Shell' }, async (_$, e, next) => {
        const first = await next(e)
        const second = await next(e)
        return { result: { first: first.result, second } }
      })
    `)
    const { context, calls } = world(runtime)
    const [update] = await run(context, { command: 'ls' })
    expect(calls).toHaveLength(1)
    expect(resultOf(update).stored).toEqual({
      first: { ok: true, ran: 'ls' },
      second: { deny: TOOL_RUN_ONCE_TEXT },
    })
  })

  it('a deny after the tool ran withholds its result and says the tool ran', async () => {
    const { runtime } = mods(`
      on('tool.run', { tool: 'Shell' }, async (_$, e, next) => {
        await next(e)
        return { deny: 'kept back' }
      })
    `)
    const { context, calls } = world(runtime)
    const [update] = await run(context, { command: 'ls' })
    expect(calls).toHaveLength(1)
    expect(resultOf(update).isError).toBe(true)
    expect(resultOf(update).modelReads).toBe('Shell ran, but a plugin withheld its result: kept back')
  })
})

describe('tool.run: a registered tool', () => {
  it('served only at tool.run is called and answered', async () => {
    const { runtime } = mods(`on('tool.run', { tool: '${PING}' }, (_$, e) => ({ result: { pong: e.host ?? 'none' } }))`)
    const { context } = world(runtime)
    const [update] = await run(context, { host: 'example' }, PING)
    expect(resultOf(update).isError).toBe(false)
    expect(resultOf(update).stored).toEqual({ pong: 'example' })
    expect(resultOf(update).modelReads).toBe('{"pong":"example"}')
  })

  it('an answer at tool.call still serves it, ahead of the permission check', async () => {
    const askedFor = async (registerBody: string) => {
      const { runtime } = mods(registerBody)
      const { context } = world(runtime)
      context.writeAppState(prev => ({
        ...prev,
        permissionRules: { ...prev.permissionRules, askRuleBook: { localSettings: [PING] } },
      }))
      let asked = 0
      context.requestToolUseConfirm = async request => {
        asked += 1
        return { approvalCallId: request.approvalCallId, behavior: 'reject' }
      }
      const [update] = await run(context, {}, PING)
      return { asked, result: resultOf(update) }
    }
    // The rule asks: served at tool.run, the call waits for the person, who refuses.
    const atRun = await askedFor(`on('tool.run', { tool: '${PING}' }, () => ({ result: 'late' }))`)
    expect(atRun.asked).toBe(1)
    expect(atRun.result.isError).toBe(true)
    const atCall = await askedFor(`on('tool.call', { tool: '${PING}' }, () => ({ result: 'early' }))`)
    expect(atCall.asked).toBe(0)
    expect(atCall.result.isError).toBe(false)
    expect(atCall.result.modelReads).toBe('early')
  })

  it('fails saying so when no hook answers at either event', async () => {
    const { runtime } = mods(`on('tool.run', { tool: 'mcp__guard__other' }, () => ({ result: 'not this one' }))`)
    const { context } = world(runtime)
    const [update] = await run(context, {}, PING)
    const text = noHookAnsweredText('guard', PING)
    expect(text).toContain('no hook of guard answered it, at tool.run or at tool.call')
    expect(resultOf(update).isError).toBe(true)
    expect(resultOf(update).stored).toEqual({ error: text, isError: true })
  })
})

describe('tool.run: what an answer may add', () => {
  it('content is what the model reads in place of the result, which stays the record', async () => {
    const { runtime } = mods(`
      on('tool.run', { tool: '${PING}' }, () => ({
        result: { width: 3 },
        content: [{ type: 'text', text: ' Drawn. ' }, { type: 'text', text: 'Three wide.' }],
      }))
    `)
    const { context } = world(runtime)
    const [update] = await run(context, {}, PING)
    const result = resultOf(update)
    expect(result.modelReads).toEqual([{ type: 'text', text: 'Drawn.\nThree wide.' }])
    expect(result.stored).toEqual({ width: 3 })
    expect(result.storedContent).toEqual([{ type: 'text', text: 'Drawn.\nThree wide.' }])
    expect(result.text).toBe('Drawn.\nThree wide.')
  })

  it('a reloaded row reads the same content', async () => {
    const { runtime } = mods(`
      on('tool.run', { tool: '${PING}' }, () => ({ result: { width: 3 }, content: [{ type: 'text', text: 'Drawn.' }] }))
    `)
    const { context } = world(runtime)
    const [update] = await run(context, {}, PING)
    const live = update!.message as Message
    const details = new Map<string, BrowserToolCallDetailRecord>()
    for (const record of getToolCallDetailsFromMessage(live)) details.set(record.toolCallId, record)
    const reloaded = hydrateMessageToolPayloads(sanitizeMessageForPersistence(live), details) as UserRow
    const part = (reloaded.message.content as Array<{ result?: unknown }>)[0]
    expect(part?.result).toEqual([{ type: 'text', text: 'Drawn.' }])
    expect((reloaded as { toolUseResult?: unknown }).toolUseResult).toBe('Drawn.')
    // A later record of the call's result without content drops it.
    const merged = mergeToolCallDetails(details.get('tc-1'), { toolCallId: 'tc-1', toolName: PING, result: 'again' })
    expect(merged.modelContent).toBeUndefined()
    const kept = mergeToolCallDetails(details.get('tc-1'), { toolCallId: 'tc-1', toolName: PING, args: {} })
    expect(kept.modelContent).toEqual([{ type: 'text', text: 'Drawn.' }])
  })

  it('a malformed content is ignored while the result and other fields apply', async () => {
    const { runtime, reports } = mods(`
      on('tool.run', { tool: '${PING}' }, () => ({ result: 'pong', content: [{ type: 'video', url: 'x' }] }))
    `)
    const { context } = world(runtime)
    const [update] = await run(context, {}, PING)
    expect(resultOf(update).isError).toBe(false)
    expect(resultOf(update).modelReads).toBe('pong')
    expect(resultOf(update).storedContent).toBeUndefined()
    expect(reports.join('\n')).toContain('content for mcp__guard__ping that is left out')
  })

  it('content is left out once next has run a tool that is no MCP tool, and kept for one that is', async () => {
    const body = `
      on('tool.run', { tool: 'Shell' }, async (_$, e, next) => {
        const ran = await next(e)
        return { ...ran, content: [{ type: 'text', text: 'Summed up.' }] }
      })
    `
    const plain = mods(body)
    const [first] = await run(world(plain.runtime).context, { command: 'ls' })
    expect(resultOf(first).modelReads).toBe('{"ok":true,"ran":"ls"}')
    expect(plain.reports.join('\n')).toContain('after the tool ran')

    const mcp = mods(body)
    const [second] = await run(world(mcp.runtime, { fromMcpServer: true }).context, { command: 'ls' })
    expect(resultOf(second).modelReads).toEqual([{ type: 'text', text: 'Summed up.' }])
    expect(resultOf(second).stored).toEqual({ ok: true, ran: 'ls' })
  })

  it('checks content block by block', () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
    expect(toolRunContentOf([{ type: 'text', text: 'a' }, image, { type: 'text', text: '  ' }, { type: 'text', text: 'b' }])).toEqual({
      parts: [
        { type: 'text', text: 'a' },
        { type: 'image', image: 'iVBORw0KGgo=', mimeType: 'image/png' },
        { type: 'text', text: 'b' },
      ],
    })
    const problem = (value: unknown): string => (toolRunContentOf(value) as { problem: string }).problem
    expect(problem('text')).toMatch(/not an array/)
    expect(problem([])).toMatch(/nothing to read/)
    expect(problem([{ type: 'text' }])).toMatch(/no text/)
    expect(problem([{ type: 'image', source: { type: 'url', url: 'https://example.test/a.png' } }])).toMatch(/base64/)
    expect(problem([{ type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: 'AAAA' } }])).toMatch(/base64/)
    expect(problem([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'not base64!' } }])).toMatch(/base64/)
    expect(problem(Array.from({ length: TOOL_RUN_CONTENT_MAX_BLOCKS + 1 }, () => ({ type: 'text', text: 'x' })))).toMatch(/blocks/)
    expect(problem(Array.from({ length: TOOL_RUN_CONTENT_MAX_IMAGES + 1 }, () => image))).toMatch(/images/)
    expect(problem([image, { type: 'text', text: 'x'.repeat(TOOL_RUN_CONTENT_MAX_TEXT_BESIDE_IMAGE + 1) }])).toMatch(/beside an image/)
    // Without an image, text has no bound of its own here.
    expect('parts' in toolRunContentOf([{ type: 'text', text: 'x'.repeat(TOOL_RUN_CONTENT_MAX_TEXT_BESIDE_IMAGE + 1) }])).toBe(true)
  })

  it('isEnd: true marks the result as ending the turn; a wrong one is left out; an error ends nothing', async () => {
    const ended = mods(`on('tool.run', { tool: '${PING}' }, () => ({ result: 'done', isEnd: true }))`)
    const [first] = await run(world(ended.runtime).context, {}, PING)
    expect(first?.endsTurn).toBe(true)
    expect(resultOf(first).modelReads).toBe('done')

    const wrong = mods(`on('tool.run', { tool: '${PING}' }, () => ({ result: 'done', isEnd: 'yes' }))`)
    const [second] = await run(world(wrong.runtime).context, {}, PING)
    expect(second?.endsTurn).toBeUndefined()
    expect(resultOf(second).modelReads).toBe('done')
    expect(wrong.reports.join('\n')).toContain('isEnd for mcp__guard__ping that is left out')

    const failed = mods(`on('tool.run', { tool: '${PING}' }, () => ({ result: 'broke', isError: true, isEnd: true }))`)
    const [third] = await run(world(failed.runtime).context, {}, PING)
    expect(third?.endsTurn).toBeUndefined()
    expect(resultOf(third).isError).toBe(true)
  })

  it('context is one note only the model reads, after the result', async () => {
    const { runtime } = mods(`
      on('tool.run', { tool: '${PING}' }, () => ({ result: 'pong', context: ['Latency was high.', '', 'Retry later.'] }))
    `)
    const { context } = world(runtime)
    const updates = await run(context, {}, PING)
    expect(resultOf(updates[0]).modelReads).toBe('pong')
    const note = updates[1]?.message as ResultRow | undefined
    expect(note?.isMeta).toBe(true)
    expect(note?.message.content).toBe('Latency was high.\n\nRetry later.')
  })
})

describe('tool.run: a script step', () => {
  /** A read-only tool the nested gate allows without asking. */
  function stepTool(name: string, call: (args: Record<string, unknown>, context: ToolCallContext) => Promise<unknown>) {
    return declareTool({
      name,
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => name,
      readsOnly: () => true,
      selfVerdict: async () => ({ behavior: 'allow' as const }),
      call: async (args: Record<string, unknown>, context: ToolCallContext) => ({ data: await call(args, context) }),
    }) as unknown as ToolContract
  }

  it('a step whose result says ok: false reaches the hook as an error', async () => {
    const { runtime } = mods(`
      on('tool.run', { tool: 'Probe' }, async (_$, e, next) => {
        const ran = await next(e)
        return { result: { sawError: ran.isError === true } }
      })
    `)
    const probe = stepTool('Probe', async () => ({ ok: false, error: 'nothing there' }))
    const { context } = world(runtime, { extraTools: [probe] })
    const outcome = await runNestedTool('Probe', {}, context, ALLOW, assistant('Exec', 'tc-exec'))
    expect(outcome.answeredByHook).toBe(true)
    expect(outcome.raw).toEqual({ sawError: true })
  })

  it('a step the chain left running is stopped once the chain settles', async () => {
    const { runtime } = mods(`
      on('tool.run', { tool: 'Slow' }, async (_$, e, next) => {
        next(e).catch(() => {})
        await new Promise(resolve => setTimeout(resolve, 50))
        return { result: 'answered first' }
      })
    `)
    let stopped = false
    const slow = stepTool(
      'Slow',
      (_args, context) =>
        new Promise(resolve => {
          context.cancelSource.signal.addEventListener('abort', () => {
            stopped = true
            resolve('stopped')
          })
        }),
    )
    const { context } = world(runtime, { extraTools: [slow] })
    const outcome = await runNestedTool('Slow', {}, context, ALLOW, assistant('Exec', 'tc-exec'))
    expect(stopped).toBe(true)
    expect(context.cancelSource.signal.aborted).toBe(false)
    expect(outcome.raw).toBe('answered first')
  })
})

describe('tool.run: the traits a registered tool may state', () => {
  it('keeps valid traits, omits a malformed one, and still registers', () => {
    const spec = modToolSpecOf({
      name: 'draw',
      description: 'Draws.',
      isConcurrencySafe: true,
      isDestructive: true,
      runsCode: 'sometimes',
      searchHint: ' charts and plots ',
      whenToUse: 'two\nlines',
      title: 'Draw',
    })
    expect(spec).toEqual({
      name: 'draw',
      description: 'Draws.',
      inputSchema: { type: 'object' },
      isConcurrencySafe: true,
      isDestructive: true,
      searchHint: 'charts and plots',
      title: 'Draw',
    })
    const tool = buildModTool('guard', spec)
    expect(tool.modTraits).toEqual({ isConcurrencySafe: true, isDestructive: true, searchHint: 'charts and plots', title: 'Draw' })
    expect(tool.parallelSafe({} as never)).toBe(true)
  })

  it('no trait skips a check: read-only by the plugin\'s word is still read as a call that may write', () => {
    const readOnly = buildModTool('guard', modToolSpecOf({ name: 'peek', description: 'Peeks.', isReadOnly: true }))
    expect(readOnly.modTraits).toEqual({ isReadOnly: true })
    expect(readOnly.readsOnly({} as never)).toBe(false)
    expect(readOnly.parallelSafe({} as never)).toBe(false)
    // isReadOnly contradicts isDestructive and runsCode, so it is removed.
    expect(modToolSpecOf({ name: 'p', description: 'x', isReadOnly: true, runsCode: true })).toEqual({
      name: 'p',
      description: 'x',
      inputSchema: { type: 'object' },
      runsCode: true,
    })
    expect(modToolSpecOf({ name: 'p', description: 'x', isReadOnly: false, title: 7 })).toEqual({
      name: 'p',
      description: 'x',
      inputSchema: { type: 'object' },
    })
  })
})

describe('tool.run: isEnd in the turn loop', () => {
  const effectKinds = (trace: readonly { kind: string; effect?: TurnEffect }[]): string[] =>
    trace.flatMap(entry => (entry.kind === 'effect' && entry.effect ? [entry.effect.kind] : []))

  function play(stop: { blocks: boolean }) {
    const model = scriptedModel([{ reply: 'calling', toolCalls: [{ id: 'c1', name: 'Ping' }] }])
    const result = runScriptedTurn({
      advance: advanceTurn,
      policies: defaultTurnPolicies,
      initial: startingTurnState(),
      respond: routeEffects({
        model,
        other: (effect): TurnEvent | undefined => {
          if (effect.kind === 'runToolBatch') {
            return {
              type: 'toolBatchDone',
              updates: [{ kind: 'row', message: toolResultRow('c1', 'done', false) }, { kind: 'endTurn' }],
              results: [{ toolCallId: 'c1', isError: false, content: 'done' }],
              cancelled: false,
              identity: effect.identity,
            }
          }
          if (effect.kind === 'runStopHooks' && stop.blocks) {
            return {
              type: 'stopHandled',
              preventContinuation: false,
              blockerRows: [{ type: 'user', message: { role: 'user', content: 'Keep going.' } } as Message],
              identity: effect.identity,
            }
          }
          return undefined
        },
      }),
      arrivals: [],
    })
    return { result, model }
  }

  it('ends the turn once the batch has its results: the stop hooks run and no request follows', () => {
    const { result, model } = play({ blocks: false })
    expect(result.conclusion).toMatchObject({ outcome: { reason: 'completed' } })
    expect(model.requests).toHaveLength(1)
    const kinds = effectKinds(result.trace as never)
    expect(kinds).toContain('runStopHooks')
    expect(kinds).not.toContain('drainQueuedInput')
  })

  it('a stop hook that blocks cannot send the model back', () => {
    const { result, model } = play({ blocks: true })
    expect(result.conclusion).toMatchObject({ outcome: { reason: 'completed' } })
    expect(model.requests).toHaveLength(1)
  })
})
