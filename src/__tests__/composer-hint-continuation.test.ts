import { describe, expect, it } from 'vitest'
import type { Message } from '../runtime/RuntimeTypes'
import {
  ContinuationError,
  buildContinuationRequest,
  buildModelRequest,
} from '../engine/turn/modelTransport'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'
import { COMPOSER_HINT_CALLER, hintRequestOf } from '../composerHint/hintRun'
import { HINT_REQUEST_OPENING } from '../composerHint/hintText'

// A continuation (F-46): the request of a call that follows one already sent
// is that request with rows appended, and nothing else of it changes.

const user = (uuid: string, text: string) =>
  ({ type: 'user', uuid, message: { role: 'user', content: text } }) as unknown as Message

const reply = (uuid: string, text: string) =>
  ({
    type: 'assistant',
    uuid,
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  }) as unknown as Message

function callParams(messages: Message[], overrides: Record<string, unknown> = {}) {
  const callContext = createNoopToolUseContext({
    tools: [],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState: createEmptyAppState(),
    setAppState: () => {},
    sessionId: 's-1',
  })
  return {
    messages,
    baseInstructions: 'be brief',
    userContext: { today: 'a day' },
    systemAmbient: { os: 'an os' },
    callContext,
    querySource: 'sdk',
    providerId: 'deepseek',
    ...overrides,
  } as never
}

const without = (payload: Record<string, unknown>, ...keys: string[]) =>
  Object.fromEntries(Object.entries(payload).filter(([key]) => !keys.includes(key)))

describe('buildContinuationRequest', () => {
  const history = [user('u1', 'hello'), reply('a1', 'hi'), user('u2', 'fix the bug')]
  const toolDefs = [{ name: 'Grep' }, { name: 'Click' }]

  function sentAndContinuation() {
    const params = callParams(history)
    const sent = buildModelRequest(params, toolDefs).payload as Record<string, unknown>
    const frozen = JSON.parse(JSON.stringify(sent)) as Record<string, unknown>
    const hint = hintRequestOf({ params, sent: { payload: sent } }, [reply('a2', 'Fixed.')], new AbortController())
    const next = buildContinuationRequest(hint, sent).payload as Record<string, unknown>
    return { sent, frozen, next }
  }

  it('sends the earlier request again and only appends to its messages', () => {
    const { sent, frozen, next } = sentAndContinuation()
    // Every field but the messages and the request context is the sent one, by identity.
    for (const key of Object.keys(sent)) {
      if (key === 'messages' || key === 'requestContext') continue
      expect(next[key], key).toBe(sent[key])
    }
    expect(Object.keys(next).sort()).toEqual(Object.keys(sent).sort())
    expect(next.tools).toBe(toolDefs)
    const earlier = sent.messages as unknown[]
    const messages = next.messages as Array<{ role: string }>
    expect(messages.slice(0, earlier.length)).toEqual(earlier)
    messages.slice(0, earlier.length).forEach((message, index) => expect(message).toBe(earlier[index]))
    expect(messages.slice(earlier.length).map(message => message.role)).toEqual(['assistant', 'user'])
    expect(JSON.stringify(messages.at(-1))).toContain(HINT_REQUEST_OPENING)
    // Building the continuation changed nothing of the request that was sent.
    expect(JSON.parse(JSON.stringify(sent))).toEqual(frozen)
  })

  it('serialises to the sent request as a prefix, apart from the caller in the request context', () => {
    const { sent, next } = sentAndContinuation()
    expect(JSON.stringify(without(next, 'messages', 'requestContext'))).toBe(
      JSON.stringify(without(sent, 'messages', 'requestContext')),
    )
    const sentMessages = JSON.stringify(sent.messages)
    expect(JSON.stringify(next.messages).startsWith(sentMessages.slice(0, -1))).toBe(true)
    expect(JSON.stringify(next.requestContext)).not.toBe(JSON.stringify(sent.requestContext))
  })

  it('keeps the caller of the conversation in what the model is shown', () => {
    const { sent, next } = sentAndContinuation()
    expect(next.toolUseContext).toBe(sent.toolUseContext)
    expect(next.toolUseContext).toMatchObject({ querySource: 'sdk' })
    expect(JSON.stringify(without(next, 'requestContext'))).not.toContain(COMPOSER_HINT_CALLER)
  })

  it('reports the appended rows in its facts and trace', () => {
    const params = callParams(history)
    const sent = buildModelRequest(params, toolDefs).payload as Record<string, unknown>
    const hint = hintRequestOf({ params, sent: { payload: sent } }, [reply('a2', 'Fixed.')], new AbortController())
    const request = buildContinuationRequest(hint, sent)
    const count = (sent.messages as unknown[]).length + 2
    expect(request.facts).toMatchObject({ toolCount: 2, transcriptLength: count })
    expect(request.trace).toMatchObject({ turnCaller: COMPOSER_HINT_CALLER, toolCount: 2, transcriptLength: count })
  })

  it('refuses rows that do not open with a reply, and a request with no messages', () => {
    const params = callParams(history)
    const sent = buildModelRequest(params, toolDefs).payload as Record<string, unknown>
    const onlyUser = callParams([user('u3', 'and now?')], { continues: { payload: sent } })
    expect(() => buildContinuationRequest(onlyUser, sent)).toThrow(ContinuationError)
    const onlyReply = callParams([reply('a2', 'Fixed.')], { continues: { payload: sent } })
    expect(() => buildContinuationRequest(onlyReply, sent)).toThrow(ContinuationError)
    const good = callParams([reply('a2', 'Fixed.'), user('u3', 'and now?')])
    expect(() => buildContinuationRequest(good, { ...sent, messages: [] })).toThrow(ContinuationError)
    expect(() => buildContinuationRequest(good, sent)).not.toThrow()
  })
})
