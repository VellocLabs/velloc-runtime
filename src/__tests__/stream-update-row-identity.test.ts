import { describe, expect, it } from 'vitest'
import type { ThreadMessageLike } from '@assistant-ui/react'
import type { AgentWorkerInboundMessage } from '../browser/worker/workerProtocol'
import {
  combineThreadMessages,
  convertTranscriptToThreadMessages,
} from '../browser/webview/assistantUiAdapter'
import { LAZY_DETAIL_FINISHED_SENTINEL } from '../browser/webview/assistantUiAdapterParts'
import {
  BrowserRuntimeClient,
  STREAM_EMIT_INTERVAL_MS,
  type BrowserRuntimeClientState,
  type BrowserWorkerClientTransport,
} from '../browser/webview/BrowserRuntimeClient'

type Row = Record<string, unknown>

/** A finished history: prompts, tool rounds, consecutive assistant rows and two checklists. */
function history(rounds: number): Row[] {
  const rows: Row[] = [{ type: 'user', uuid: 'u-0', message: { role: 'user', content: 'start' } }]
  for (let i = 0; i < rounds; i++) {
    rows.push({ type: 'assistant', uuid: `t-${i}`, message: { role: 'assistant', content: [{ type: 'text', text: `step ${i}` }] } })
    rows.push({
      type: 'assistant',
      uuid: `a-${i}`,
      message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `c-${i}`, toolName: 'Bash', args: { command: `echo ${i}` } }] },
    })
    rows.push({
      type: 'user',
      uuid: `r-${i}`,
      message: { role: 'user', content: [{ type: 'tool-result', toolCallId: `c-${i}`, result: `out ${i}` }] },
    })
    if (i % 50 === 0) rows.push({ type: 'user', uuid: `p-${i}`, message: { role: 'user', content: `prompt ${i}` } })
  }
  for (const n of [1, 2]) {
    rows.push({ type: 'user', uuid: `todo-p-${n}`, message: { role: 'user', content: `plan ${n}` } })
    rows.push({
      type: 'assistant',
      uuid: `todo-${n}`,
      message: {
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: `todo-call-${n}`, toolName: 'TodoWrite', args: { todos: [{ content: 'one', status: n === 1 ? 'pending' : 'completed', activeForm: 'one' }] } }],
      },
    })
    rows.push({
      type: 'user',
      uuid: `todo-r-${n}`,
      message: { role: 'user', content: [{ type: 'tool-result', toolCallId: `todo-call-${n}`, result: 'ok' }] },
    })
  }
  rows.push({ type: 'user', uuid: 'u-live', message: { role: 'user', content: 'keep going' } })
  rows.push({
    type: 'assistant',
    uuid: 'a-open',
    message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c-open', toolName: 'Bash', args: { command: 'sleep 1' } }] },
  })
  return rows
}

function streaming(transcript: Row[], liveEvents: Row[]): BrowserRuntimeClientState {
  return {
    status: 'submitting',
    snapshot: null,
    transcriptMessages: transcript as never,
    liveEvents: liveEvents as never,
    lastError: null,
    pendingPrompt: null,
    pendingPromptId: null,
  }
}

const delta = (text: string): Row => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
})

describe('a streaming update over a long history', () => {
  it('keeps every settled row the same object from one update to the next', () => {
    const transcript = history(300)
    const converted = convertTranscriptToThreadMessages(transcript as never)
    const first = combineThreadMessages(converted, streaming(transcript, [delta('Hel')]))
    const second = combineThreadMessages(converted, streaming(transcript, [delta('Hel'), delta('lo')]))

    expect(second).toHaveLength(first.length)
    const settled = first.length - 1
    const changed = first.slice(0, settled).filter((row, at) => second[at] !== row)
    expect(changed.map(row => row.id)).toEqual([])
    // Merged and checklist-stamped rows are among them.
    expect(first.some(row => (row.metadata?.custom as Row | undefined)?.priorTodos !== undefined)).toBe(true)
  })

  it('copies only the row whose persisted tool call a live result resolves', () => {
    const transcript = history(50)
    const converted = convertTranscriptToThreadMessages(transcript as never)
    const before = combineThreadMessages(converted, streaming(transcript, []))
    const result: Row = {
      type: 'user',
      uuid: 'r-open',
      message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'c-open', result: 'slept' }] },
    }
    const after = combineThreadMessages(converted, streaming(transcript, [result]))

    const toolPart = (rows: ThreadMessageLike[]) => rows
      .flatMap(row => (Array.isArray(row.content) ? row.content : []) as Row[])
      .find(part => part.toolCallId === 'c-open')
    // A shell card shows that its command finished; the output loads on demand.
    expect(toolPart(before)?.result).not.toBe(LAZY_DETAIL_FINISHED_SENTINEL)
    expect(toolPart(after)?.result).toBe(LAZY_DETAIL_FINISHED_SENTINEL)
    const copied = before.filter((row, at) => after[at] !== row)
    expect(copied).toHaveLength(1)
    expect((copied[0]!.content as unknown as Row[]).some(part => part.toolCallId === 'c-open')).toBe(true)
  })

  it('reads only the tail of the persisted transcript per update', () => {
    const transcript = history(1000)
    let indexedReads = 0
    const counted = new Proxy(transcript, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) indexedReads++
        return Reflect.get(target, key, receiver)
      },
    })
    const converted = convertTranscriptToThreadMessages(counted as never)
    indexedReads = 0
    const rows = combineThreadMessages(converted, streaming(counted, [delta('x')]))

    expect(rows.at(-1)?.role).toBe('assistant')
    // A full pass would read every one of the ~3 000 rows several times.
    expect(indexedReads).toBeLessThan(50)
  })
})

describe('stream events reaching listeners', () => {
  it('coalesces a burst into one trailing emit carrying every event', async () => {
    const listeners = new Set<(message: unknown) => void>()
    const emit = (message: unknown) => { for (const listener of listeners) listener(message) }
    const transport: BrowserWorkerClientTransport = {
      async postMessage(message: AgentWorkerInboundMessage) {
        if (message.type === 'worker.init') {
          emit({ type: 'worker.ready', payload: { sessionId: 's', isBusy: false, messageCount: 0 } })
        }
      },
      addMessageListener(listener) {
        listeners.add(listener as (message: unknown) => void)
        return () => { listeners.delete(listener as (message: unknown) => void) }
      },
    }
    const client = new BrowserRuntimeClient({
      createWorkerTransport: () => transport,
      hostBridgeTransport: {
        async request(request) {
          return { id: request.id, route: request.route, ok: true, result: {} as never }
        },
      },
      initPayload: { cwd: '/workspace' },
    })
    await client.start()
    const seen: number[] = []
    client.subscribe(state => { seen.push(state.liveEvents.length) })
    seen.length = 0

    for (let i = 0; i < 5; i++) emit({ type: 'worker.stream', payload: { event: delta(`${i}`) } })
    // The first event goes out at once; the rest wait for the interval.
    expect(seen).toEqual([1])
    expect(client.getState().liveEvents).toHaveLength(5)

    await new Promise(resolve => setTimeout(resolve, STREAM_EMIT_INTERVAL_MS + 30))
    expect(seen).toEqual([1, 5])
    await client.dispose()
  })
})
