/**
 * A stored message of a wrong shape takes only its own place: the rest of the conversation loads and shows,
 * and a read that fails as a whole ends the loading view with its error.
 */
import { describe, expect, it, vi } from 'vitest'
import { normalizeConversationState } from '../sessions/conversationNormalization'
import { buildForkedTranscriptEntries } from '../sessions/sessionFork'
import { readableRow } from '../sessions/sessionRecords'
import { hydrateMessageToolPayloads, sanitizeMessageForUi } from '../utils/toolCallDetails'
import { onGetMessages } from '../browser/worker/agentWorkerTranscriptReads'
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
  row({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'first' } }),
  row({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } }),
]
const bad = [
  row({ type: 'user', uuid: 'b1', message: null }),
  row({ type: 'user', uuid: 'b2' }),
  row({ type: 'assistant', uuid: 'b3', message: { role: 'assistant', content: { no: 1 } } }),
  row({ type: 'assistant', uuid: 'b5', message: { role: 'assistant', content: [null, 7] } }),
  row({ type: 'user', uuid: 'b6', message: { role: 'user', content: [7] } }),
]

const later = row({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'last' } })
const clock = { createTimestamp: () => '2027-01-01T00:00:00.000Z' }
const load = (rows: readonly Message[]) => normalizeConversationState('s', structuredClone(rows) as never, clock)
const uuids = (rows: readonly { uuid?: string }[]) => rows.map(m => m.uuid)

describe('stored messages of a wrong shape', () => {
  it('are left out of the conversation wherever they stand, and the rest is as it would be without them', () => {
    for (const rows of [[...good, ...bad, later], [...bad, ...good, later], [...good, later, ...bad]]) {
      const loaded = load(rows)
      expect(uuids(loaded.activeMessages)).toEqual(['u1', 'a1', 'u2'])
      expect(loaded.leafUuid).toBe('u2')
      expect(uuids(loaded.messages)).toEqual(uuids(rows))
      const shown = loaded.activeMessages.map(sanitizeMessageForUi)
      expect(convertTranscriptToThreadMessages(shown).messages.map(m => m.id)).toEqual(['u1', 'a1', 'u2'])
      expect(loaded.activeMessages.map(m => hydrateMessageToolPayloads(m, new Map()))).toHaveLength(3)
    }
  })

  it('leave an empty conversation when there is no other', () => {
    expect(load(bad).activeMessages).toEqual([])
  })

  it('keep whatever in them can be read', () => {
    const question = { type: 'text', text: 'my question' }
    expect(readableRow(row({ type: 'user', uuid: 'x', message: { role: 'user', content: [7, question, null] } })))
      .toEqual({ type: 'user', uuid: 'x', message: { role: 'user', content: [question] } })
    expect(readableRow(row({ type: 'assistant', message: { role: 'assistant', content: 'bare' } })))
      .toEqual({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'bare' }] } })
    for (const whole of [...good, row({ type: 'assistant', message: { content: [{ type: 'later' }] } }), row({ type: 'system' })]) {
      expect(readableRow(whole)).toBe(whole)
    }
  })

  it('do not keep the conversation from being copied', () => {
    const rows = [...good, ...bad, later].map(m => ({ ...m, sessionId: 's' }))
    const copy = buildForkedTranscriptEntries(rows as never, 'u2', 'copy', 1)
    expect(uuids((copy?.entries ?? []) as never)).toEqual(expect.arrayContaining(['u1', 'a1', 'b3', 'u2']))
  })

  it('take no other row with them when only the page finds them bad', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = row({ type: 'system', uuid: 's', subtype: 'informational', get message() { throw new Error('unreadable') } })
    expect(convertTranscriptToThreadMessages([good[0]!, broken, later]).messages.map(m => m.id)).toEqual(['u1', 'u2'])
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

  it('is tried again before its error is the answer', async () => {
    vi.useFakeTimers()
    try {
      const emitted: { payload: { messages: unknown[] } }[] = []
      let failures = 2
      const worker = {
        waitForDisplay: async () => {},
        displayTranscriptRows: () => { if (failures-- > 0) throw new Error('busy'); return good },
        displayConversationStore: () => undefined,
        emit: (message: never) => emitted.push(message),
        scopeTranscript: { refreshTurnDiffHistory: async () => {} },
      }
      const read = onGetMessages.call(worker as never)
      await vi.runAllTimersAsync()
      await read
      expect(emitted[0]?.payload.messages).toHaveLength(2)

      failures = 3
      const failing = expect(onGetMessages.call(worker as never)).rejects.toThrow('busy')
      await vi.runAllTimersAsync()
      await failing
    } finally {
      vi.useRealTimers()
    }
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

    const failed = { type: 'worker.error', payload: { code: 'transcript_read_failed', message: 'broken' } }
    const before = reads.length
    await say(failed)
    const shown = { status: 'error', lastError: { message: 'broken' } }
    expect(client.getState()).toMatchObject(shown)
    expect(shouldShowLoadingSkeleton(client.getState(), 0)).toBe(false)
    expect(shouldDismissBootWelcome(client.getState(), gates)).toBe(true)
    expect(reads).toHaveLength(before)
    // A change of the session's settings is no sign that the transcript is there.
    await say({ type: 'worker.state', payload: { sessionId: 's', initialized: true, isBusy: false, messageCount: 2, toolNames: [] } })
    expect(client.getState()).toMatchObject(shown)

    // Another window's rows do not stand for the whole conversation.
    await say({ type: 'worker.messages', payload: { messages: [later], sinceOrdinal: 2 } })
    expect(client.getState()).toMatchObject({ ...shown, transcriptMessages: [] })
    expect(reads.splice(before)).toEqual(['worker.getMessages'])

    void client.submitMessage('next').catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(reads.slice(before)).toEqual(['worker.getMessages'])

    // The turn that runs meanwhile is neither ended by the failure nor by the transcript.
    expect(client.getState().status).toBe('submitting')
    await say(failed)
    expect(client.getState()).toMatchObject({ status: 'submitting', lastError: { message: 'broken' } })
    await say({ type: 'worker.messages', payload: { messages: good } })
    expect(client.getState()).toMatchObject({ status: 'submitting', lastError: null })
    expect(client.getState().transcriptMessages).toHaveLength(2)

    await say({ type: 'worker.error', payload: { code: 'worker_submit_failed', message: 'the turn failed' } })
    await say(failed)
    expect(client.getState()).toMatchObject({ status: 'error', lastError: { message: 'the turn failed' } })
    await client.dispose()
  })
})
