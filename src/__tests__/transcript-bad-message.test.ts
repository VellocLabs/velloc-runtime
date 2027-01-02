/**
 * A stored message the page cannot draw takes only its own place: the rest of the conversation shows, the
 * row count stays that of the file, and a read that fails as a whole ends the loading view with its error.
 */
import { describe, expect, it, vi } from 'vitest'
import { displayableRow, displayRow } from '../browser/worker/transcriptDisplayRows'
import { SessionFrameRouter } from '../browser/worker/SessionFrameRouter'
import {
  convertTranscriptToThreadMessages,
  shouldDismissBootWelcome,
  shouldShowLoadingSkeleton,
} from '../browser/webview/assistantUiAdapter'
import { BrowserRuntimeClient } from '../browser/webview/BrowserRuntimeClient'
import type { Message } from '../runtime/RuntimeTypes'

const row = (value: unknown) => value as Message
const good = [
  row({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'first' }, transcriptLine: 0 }),
  row({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] }, transcriptLine: 1 }),
]
const bad = [
  row({ type: 'user', uuid: 'b1', message: null, transcriptLine: 2 }),
  row({ type: 'user', uuid: 'b2', transcriptLine: 3 }),
  row({ type: 'assistant', uuid: 'b3', message: { role: 'assistant', content: { no: 1 } }, transcriptLine: 4 }),
  row({ type: 'assistant', uuid: 'b4', message: { role: 'assistant', content: 'text' }, transcriptLine: 5 }),
  row({ type: 'assistant', uuid: 'b5', message: { role: 'assistant', content: [null, { type: 'tool-call' }] }, transcriptLine: 6 }),
  row({ type: 'user', uuid: 'b6', message: { role: 'user', content: [7] }, transcriptLine: 7 }),
]
const last = row({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'last' }, transcriptLine: 8 })

describe('rows the page cannot draw', () => {
  it('leave the others as they are, and draw nothing in their own place', () => {
    const rows = [...good, ...bad, last]
    const before = structuredClone(rows)
    const shown = rows.map(displayRow)
    expect(shown).toHaveLength(rows.length)
    expect(shown.map(m => m.uuid)).toEqual(rows.map(m => m.uuid))
    expect(convertTranscriptToThreadMessages(shown).messages.map(m => m.id)).toEqual(['u1', 'a1', 'u2'])
    expect(rows).toEqual(before)
  })

  it('are replaced in a read-only view too, where a good row is handed on untouched', () => {
    expect(good.map(displayableRow).every((shown, at) => shown === good[at])).toBe(true)
    expect(convertTranscriptToThreadMessages(bad.map(displayableRow)).messages).toEqual([])
  })

  it('keep parts of an unknown kind', () => {
    const unknown = row({ type: 'assistant', uuid: 'x', message: { role: 'assistant', content: [{ type: 'later', text: 'kept' }] } })
    expect(displayRow(unknown)).toEqual(unknown)
  })

  it('take no other row with them when only the page finds them bad', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = row({ type: 'system', uuid: 's', subtype: 'informational', get message() { throw new Error('unreadable') } })
    expect(convertTranscriptToThreadMessages([good[0]!, broken, last]).messages.map(m => m.id)).toEqual(['u1', 'u2'])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})

describe('a transcript that cannot be read', () => {
  it('is answered with a code of its own', async () => {
    const posted: unknown[] = []
    const session = { sessionId: 's', worker: { receiveFrame: async () => { throw new Error('broken') } } }
    const router = new SessionFrameRouter({
      sessions: new Map([['s', session]]),
      tracer: { event: () => {} },
    } as never)
    const port = { postMessage: (message: unknown) => posted.push(message) } as never
    for (const type of ['worker.getMessages', 'worker.getMessagesSince', 'worker.getState']) {
      router.deliverSessionFrame(session as never, { type, sessionId: 's', payload: { sinceOrdinal: 1 } } as never, port)
    }
    await vi.waitFor(() => expect(posted).toHaveLength(3))
    expect(posted.map(m => (m as { payload: { code: string } }).payload.code)).toEqual([
      'transcript_read_failed', 'transcript_read_failed', 'worker_message_failed',
    ])
  })

  it('shows its error instead of the loading view, is not asked for again at once, and clears when one arrives', async () => {
    let listener: ((message: never) => void) | undefined
    const reads: string[] = []
    const client = new BrowserRuntimeClient({
      createWorkerTransport: () => ({
        postMessage: async (message: { type: string }) => { if (message.type.startsWith('worker.getMessages')) reads.push(message.type) },
        addMessageListener: (next: typeof listener) => { listener = next; return () => {} },
      }) as never,
      hostBridgeTransport: { request: async () => ({}) } as never,
      initPayload: { cwd: '/workspace' },
    })
    void client.start().catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 0))
    const say = async (message: unknown) => {
      listener?.(message as never)
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    await say({ type: 'worker.ready', payload: { sessionId: 's', initialized: true, isBusy: false, messageCount: 2, toolNames: [] } })
    const gates = { threadWelcomeUnmounted: false, bodyHydrated: false }
    expect(shouldShowLoadingSkeleton(client.getState(), 0)).toBe(true)
    expect(shouldDismissBootWelcome(client.getState(), gates)).toBe(false)

    const before = reads.length
    await say({ type: 'worker.error', payload: { code: 'transcript_read_failed', message: 'broken' } })
    expect(client.getState()).toMatchObject({ status: 'ready', transcriptReadFailed: true, lastError: { message: 'broken' } })
    expect(shouldShowLoadingSkeleton(client.getState(), 0)).toBe(false)
    expect(shouldDismissBootWelcome(client.getState(), gates)).toBe(true)
    expect(reads).toHaveLength(before)

    await say({ type: 'worker.messages', payload: { messages: good } })
    expect(client.getState()).toMatchObject({ transcriptReadFailed: false, lastError: null })
    expect(client.getState().transcriptMessages).toHaveLength(2)
    await client.dispose()
  })
})
