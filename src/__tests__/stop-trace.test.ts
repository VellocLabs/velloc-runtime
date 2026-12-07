import { describe, expect, it } from 'vitest'

import type { Message, ModelReplyRow, QueryTerminal } from '../runtime/RuntimeTypes'
import type { ToolContractList } from '../toolkit/toolContract'
import { DriverChunkEmitter } from '../models/drivers/chunkEmitter'
import type { DriverStreamEvent } from '../models/drivers/driverTypes'
import { openaiChatDriver } from '../models/drivers/openaiChatDriver'
import {
  STOP_TRACE_TAIL_LENGTH,
  StopTraceRecorder,
  clipStopTracePayload,
  type StopTrace,
} from '../models/drivers/stopTrace'
import { runTurnLoop } from '../engine/turnInterpreter'
import { assembleTurnDependencies } from '../engine/turn/turnDependencies'
import { __serializeMessagesForBridgeForTest } from '../engine/turn/bridgeSerialization'
import {
  DefaultRuntimeConfig,
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'

const context = { providerId: 'acme', baseUrl: 'https://api.example.com/v1', model: 'gpt-x' }
const enc = new TextEncoder()

const frame = (f: unknown) => (typeof f === 'string' ? f : JSON.stringify(f))
const sse = (...frames: unknown[]) => frames.map(f => `data: ${frame(f)}\n\n`).join('')
const delta = (d: Record<string, unknown>, finish: string | null = null) => ({
  choices: [{ index: 0, delta: d, finish_reason: finish }],
})

function decode(text: string): DriverStreamEvent[] {
  const decoder = openaiChatDriver.createDecoder(context)
  return [...decoder.push(enc.encode(text)), ...decoder.end()]
}

function traceOf(events: DriverStreamEvent[]): StopTrace | undefined {
  const finish = events.find(e => e.type === 'finish') as { stopTrace?: StopTrace } | undefined
  return finish?.stopTrace
}

const USAGE = {
  prompt_tokens: 42724,
  completion_tokens: 36,
  completion_tokens_details: { reasoning_tokens: 0 },
}

describe('stop trace: recorder', () => {
  it('keeps the last payloads, oldest first, and the usage object as sent', () => {
    const recorder = new StopTraceRecorder()
    for (let i = 0; i < STOP_TRACE_TAIL_LENGTH + 2; i++) recorder.noteData(`p${i}`)
    recorder.noteUsage(JSON.stringify({ choices: [], usage: USAGE }))
    expect(recorder.take('stop')).toEqual({ tail: ['p2', 'p3', 'p4', 'p5'], usage: USAGE })
  })

  it('yields nothing for another finish reason or once a tool call was seen', () => {
    const recorder = new StopTraceRecorder()
    recorder.noteData('p')
    expect(recorder.take('length')).toBeUndefined()
    expect(recorder.take('unknown')).toBeUndefined()
    recorder.noteToolCall()
    expect(recorder.take('stop')).toBeUndefined()
  })

  it('a usage payload the parser refuses keeps no usage', () => {
    const recorder = new StopTraceRecorder()
    recorder.noteUsage('{bad')
    recorder.noteUsage('{"usage":[1]}')
    expect(recorder.take('stop')).toEqual({ tail: [] })
  })

  it('a BOM-prefixed usage payload is still read', () => {
    const recorder = new StopTraceRecorder()
    recorder.noteUsage('\uFEFF' + JSON.stringify({ choices: [], usage: USAGE }))
    expect(recorder.take('stop')).toEqual({ tail: [], usage: USAGE })
  })

  it('clips a long payload to its head and end, naming what was dropped', () => {
    const long = `${'a'.repeat(600)}${'m'.repeat(5000)}${'z'.repeat(400)}`
    expect(clipStopTracePayload(long)).toBe(`${'a'.repeat(600)}…[5000 chars]…${'z'.repeat(400)}`)
    expect(clipStopTracePayload('short')).toBe('short')
  })
})

describe('stop trace: chat-completions decoder', () => {
  it('a bare stop carries the last data payloads and the raw usage on its finish', () => {
    const stop = delta({}, 'stop')
    const usage = { choices: [], usage: USAGE }
    const events = decode(sse(delta({ content: 'a' }), delta({ content: 'checking the rows' }), stop, usage, '[DONE]'))
    expect(traceOf(events)).toEqual({
      tail: [frame(delta({ content: 'a' })), frame(delta({ content: 'checking the rows' })), frame(stop), frame(usage)],
      usage: USAGE,
    })
  })

  it('usage on the finish chunk itself is kept', () => {
    const last = { ...delta({ content: 'x' }, 'stop'), usage: USAGE }
    expect(traceOf(decode(sse(last)))).toEqual({ tail: [frame(last)], usage: USAGE })
  })

  it('a stop whose usage never arrives still carries the tail', () => {
    expect(traceOf(decode(sse(delta({ content: 'x' }, 'stop'), '[DONE]')))).toEqual({
      tail: [frame(delta({ content: 'x' }, 'stop'))],
    })
  })

  it('keeps payloads the JSON parser refuses (they are part of what was sent)', () => {
    const events = decode('data: {bad\n\n' + sse(delta({ content: 'ok' }, 'stop')))
    expect(traceOf(events)?.tail).toEqual(['{bad', frame(delta({ content: 'ok' }, 'stop'))])
  })

  it('no trace when a tool call streamed, even if the provider says stop', () => {
    const call = delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'Grep', arguments: '{}' } }] })
    expect(traceOf(decode(sse(call, delta({}, 'stop'))))).toBeUndefined()
    expect(traceOf(decode(sse(call, delta({}, 'tool_calls'))))).toBeUndefined()
  })

  it('a stop alias the host maps to stop (end_turn, STOP) keeps the trace', () => {
    expect(traceOf(decode(sse(delta({ content: 'x' }, 'end_turn'))))?.tail).toHaveLength(1)
    expect(traceOf(decode(sse(delta({ content: 'x' }, 'STOP'))))?.tail).toHaveLength(1)
  })

  it('a tool_calls entry that opens no call (no id, no arguments) does not suppress the trace', () => {
    const empty = delta({ tool_calls: [{ index: 0, type: 'function' }] })
    const events = decode(sse(empty, delta({}, 'stop')))
    expect(events.some(e => e.type === 'tool_call')).toBe(false)
    expect(traceOf(events)?.tail).toEqual([frame(empty), frame(delta({}, 'stop'))])
  })

  it('arguments without an id still count as a tool call', () => {
    const anon = delta({ tool_calls: [{ index: 0, function: { arguments: '{}' } }] })
    expect(traceOf(decode(sse(anon, delta({}, 'stop'))))).toBeUndefined()
  })

  it('no trace for length, content_filter or a stream with no finish', () => {
    expect(traceOf(decode(sse(delta({ content: 'x' }, 'length'))))).toBeUndefined()
    expect(traceOf(decode(sse(delta({ content: 'x' }, 'content_filter'))))).toBeUndefined()
    expect(traceOf(decode(sse(delta({ content: 'x' }), '[DONE]')))).toBeUndefined()
  })
})

describe('stop trace: chunk emitter', () => {
  it('puts the trace on the message_delta beside stop_reason', () => {
    const trace: StopTrace = { tail: ['p'], usage: USAGE }
    const chunks = new DriverChunkEmitter().emit([
      { type: 'text_delta', text: 'hi' },
      { type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 2 }, stopTrace: trace },
    ])
    expect(chunks.find(c => c.type === 'message_delta')?.delta).toEqual({ stop_reason: 'end_turn', stop_trace: trace })
  })

  it('no stop_trace key without a trace', () => {
    const chunks = new DriverChunkEmitter().emit([{ type: 'finish', finishReason: 'stop' }])
    expect(chunks.find(c => c.type === 'message_delta')?.delta).toEqual({ stop_reason: 'end_turn' })
  })
})

const TRACE: StopTrace = { tail: ['{"choices":[{"delta":{},"finish_reason":"stop"}]}'], usage: USAGE }

function traceTransport() {
  return {
    servesModelRoutes: true,
    request: async (req: { route: { action: string } }) => {
      const { action } = req.route
      if (action === 'streamStart') return { ok: true as const, result: { streamId: 's1' } }
      if (action === 'streamRead') {
        return {
          ok: true as const,
          result: {
            done: true,
            status: 'done',
            chunks: [
              { type: 'message_start', message: { model: 'gpt-x', usage: { input_tokens: 5, output_tokens: 0 } } },
              { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
              { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'checking the rows' } },
              { type: 'content_block_stop', index: 0 },
              { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_trace: TRACE }, usage: { output_tokens: 3 } },
              { type: 'message_stop' },
            ],
          },
        }
      }
      return { ok: true as const, result: {} }
    },
  }
}

async function runOneTurn(): Promise<{ values: Message[]; terminal: QueryTerminal }> {
  const runtimeConfig = new DefaultRuntimeConfig()
  const deps = assembleTurnDependencies(runtimeConfig, {}, { bridgeTransport: traceTransport() as never, runtimeConfig })
  const generator = runTurnLoop({
    messages: [{ type: 'user', uuid: 'u1', message: { role: 'user', content: 'go' } } as Message],
    baseInstructions: 'test',
    userAmbient: {},
    systemAmbient: {},
    decidePermission: async () => ({ behavior: 'allow' as const }),
    callContext: createNoopToolUseContext({
      tools: [] as unknown as ToolContractList,
      platformCapabilities: new NoopPlatformCapabilities(),
      appState: createEmptyAppState(),
      setAppState: () => {},
    }),
    turnCaller: 'test',
    deps,
  })
  const values: Message[] = []
  for (;;) {
    const next = await generator.next()
    if (next.done) return { values, terminal: next.value }
    values.push(next.value as Message)
  }
}

describe('stop trace: the stored reply', () => {
  it('lands on the reply as message.stop_trace and is never sent back to the model', async () => {
    const { values } = await runOneTurn()
    const reply = [...values].reverse().find(m => m.type === 'assistant') as ModelReplyRow
    expect(reply.message.stop_reason).toBe('end_turn')
    expect(reply.message.stop_trace).toEqual(TRACE)

    const outbound = __serializeMessagesForBridgeForTest(values as never, [] as unknown as ToolContractList)
    expect(JSON.stringify(outbound)).not.toContain('stop_trace')
    expect(JSON.stringify(outbound)).toContain('checking the rows')
  })
})
