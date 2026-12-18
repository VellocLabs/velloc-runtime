import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../runtime/RuntimeTypes'
import type { QueryModelCallParams, QueryStopHookParams } from '../runtime/interfaces/QueryRuntimeDeps'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'
import { ComposerHintBoard, composerHintBoard } from '../composerHint/hintBoard'
import {
  COMPOSER_HINT_CALLER,
  HINT_COLD_INPUT_TOKENS,
  cancelComposerHint,
  forgetComposerHint,
  hintRequestOf,
  hintSkipReason,
  personWroteOverHint,
  runComposerHint,
} from '../composerHint/hintRun'
import { HINT_REQUEST_OPENING } from '../composerHint/hintText'
import {
  lastWitnessedRequest,
  watchSessionRequests,
  watchesSessionRequests,
  witnessRequest,
  type WitnessedRequest,
} from '../engine/turn/requestWitness'
import { registerProviderRouter, resetProviderRouters } from '../models/drivers/providerRouter'

// One composer hint (F-46): which turns get a request, what the request is,
// and what of its answer is shown.

const user = (uuid: string, text: string) =>
  ({ type: 'user', uuid, message: { role: 'user', content: text } }) as unknown as Message

const reply = (uuid: string, text: string, extra: Record<string, unknown> = {}) =>
  ({
    type: 'assistant',
    uuid,
    message: { role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 12 } },
    ...extra,
  }) as unknown as Message

function context(overrides: { mode?: string; agentId?: string } = {}) {
  const appState = createEmptyAppState()
  if (overrides.mode) (appState.permissionRules as { mode: string }).mode = overrides.mode
  const ctx = createNoopToolUseContext({
    tools: [],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    sessionId: 's-1',
  })
  if (overrides.agentId) (ctx as { agentId?: string }).agentId = overrides.agentId
  return ctx
}

/** A conversation of two earlier turns whose third request was kept, and the reply to it. */
function scene(overrides: { mode?: string; agentId?: string } = {}) {
  const ctx = context(overrides)
  const sentRows = [user('u1', 'hello'), reply('a1', 'hi'), user('u2', 'fix the bug')]
  const witness: WitnessedRequest = {
    params: {
      messages: sentRows,
      baseInstructions: 'be brief',
      userContext: {},
      systemAmbient: {},
      callContext: ctx,
      querySource: 'sdk',
      providerId: 'deepseek',
      modStep: 3,
      rowUuid: 'row-1',
    } as unknown as QueryModelCallParams,
    sent: { payload: { model: 'm', messages: [{ role: 'user', content: 'hello' }] } },
  }
  const params = {
    messages: [...sentRows],
    assistantMessages: [reply('a2', 'Fixed. Want the tests run?')],
    systemPrompt: 'be brief',
    userContext: {},
    systemContext: {},
    toolUseContext: ctx,
    querySource: 'sdk',
  } as unknown as QueryStopHookParams
  const verdict = { preventContinuation: false, blockerRows: [] as Message[] }
  return { ctx, witness, params, verdict }
}

afterEach(() => {
  resetProviderRouters()
  forgetComposerHint('s-1')
})

describe('hintSkipReason', () => {
  it('lets a finished turn of the conversation through', () => {
    const { params, verdict, witness } = scene()
    expect(hintSkipReason({ params, verdict, witness, closingQuestion: false })).toBeNull()
  })

  it('skips a loop that is not the session\'s own conversation', () => {
    const base = scene()
    expect(
      hintSkipReason({ ...base, params: { ...base.params, querySource: 'compact' as never }, closingQuestion: false }),
    ).toBe('not_conversation')
    const sub = scene({ agentId: 'sub-1' })
    expect(hintSkipReason({ ...sub, closingQuestion: false })).toBe('not_conversation')
  })

  it('skips a turn that goes on or was cancelled', () => {
    const base = scene()
    expect(
      hintSkipReason({ ...base, verdict: { preventContinuation: true, blockerRows: [] }, closingQuestion: false }),
    ).toBe('turn_goes_on')
    expect(
      hintSkipReason({
        ...base,
        verdict: { preventContinuation: false, blockerRows: [user('b', 'keep going')] },
        closingQuestion: false,
      }),
    ).toBe('turn_goes_on')
    base.ctx.cancelSource.abort()
    expect(hintSkipReason({ ...base, closingQuestion: false })).toBe('cancelled')
  })

  it('skips when no request was kept or the kept one is not the turn\'s last', () => {
    const base = scene()
    expect(hintSkipReason({ ...base, witness: undefined, closingQuestion: false })).toBe('no_request')
    const longer = { ...base.params, messages: [...base.params.messages, user('u3', 'more')] }
    expect(hintSkipReason({ ...base, params: longer, closingQuestion: false })).toBe('request_moved')
    const other = { ...base.params, messages: [...base.params.messages.slice(0, 2), user('other', 'fix the bug')] }
    expect(hintSkipReason({ ...base, params: other, closingQuestion: false })).toBe('request_moved')
  })

  it('skips a provider that routes its requests', () => {
    const base = scene()
    registerProviderRouter('deepseek', {} as never, { retry: { maxRetries: 0 } } as never)
    expect(hintSkipReason({ ...base, closingQuestion: false })).toBe('routed_provider')
  })

  it('skips a turn without a usable reply', () => {
    const base = scene()
    const withReplies = (assistantMessages: Message[]) => ({ ...base.params, assistantMessages })
    expect(hintSkipReason({ ...base, params: withReplies([]), closingQuestion: false })).toBe('no_reply')
    expect(
      hintSkipReason({
        ...base,
        params: withReplies([reply('a2', 'API Error', { isApiErrorMessage: true })]),
        closingQuestion: false,
      }),
    ).toBe('failed_reply')
    expect(hintSkipReason({ ...base, params: withReplies([reply('a2', '  ')]), closingQuestion: false })).toBe(
      'no_reply',
    )
  })

  it('skips the first reply of a conversation', () => {
    const base = scene()
    const first = [user('u1', 'hello')]
    const witness = { ...base.witness, params: { ...base.witness.params, messages: first } }
    expect(
      hintSkipReason({ ...base, witness, params: { ...base.params, messages: [...first] }, closingQuestion: false }),
    ).toBe('few_replies')
  })

  it('skips plan mode and a turn that left a closing question', () => {
    expect(hintSkipReason({ ...scene({ mode: 'plan' }), closingQuestion: false })).toBe('plan_mode')
    expect(hintSkipReason({ ...scene(), closingQuestion: true })).toBe('closing_question')
  })

  it('skips when the last reply shows its input was not served from a cache', () => {
    const base = scene()
    const cold = reply('a2', 'Fixed.')
    ;(cold as unknown as { message: { usage: { input_tokens: number } } }).message.usage.input_tokens =
      HINT_COLD_INPUT_TOKENS + 1
    expect(
      hintSkipReason({ ...base, params: { ...base.params, assistantMessages: [cold] }, closingQuestion: false }),
    ).toBe('cold_cache')
  })

  it('counts the full-rate input and the output of the last reply, never its cached input', () => {
    const base = scene()
    const cases: Array<[Record<string, number>, string | null]> = [
      [{ input_tokens: 300, output_tokens: 200, cache_read_input_tokens: 198_656 }, null],
      [{ input_tokens: 50_270, output_tokens: 800, cache_read_input_tokens: 51_456 }, 'cold_cache'],
      [{ input_tokens: 6_000, output_tokens: 6_000 }, 'cold_cache'],
      [{ input_tokens: 2_000, cache_creation_input_tokens: 150_000 }, null],
    ]
    for (const [usage, expected] of cases) {
      const last = reply('a2', 'Fixed.')
      ;(last as unknown as { message: { usage: Record<string, number> } }).message.usage = usage
      expect(
        hintSkipReason({ ...base, params: { ...base.params, assistantMessages: [last] }, closingQuestion: false }),
      ).toBe(expected)
    }
  })
})

describe('personWroteOverHint and slash commands', () => {
  it('leaves the shown hint up, uncounted, for a slash command', () => {
    composerHintBoard.show('s-1', 'run the tests')
    for (let i = 0; i < 3; i++) personWroteOverHint('s-1', '  /debug status')
    expect(composerHintBoard.read('s-1')).toBe('run the tests')
    personWroteOverHint('s-1', 'something else')
    expect(composerHintBoard.read('s-1')).toBeNull()
    expect(composerHintBoard.takeTurn('s-1')).toBe(true)
  })
})

describe('hintRequestOf', () => {
  it('continues the kept request with the replies and one asking message', () => {
    const { witness, params } = scene()
    const cancel = new AbortController()
    const request = hintRequestOf(witness, params.assistantMessages, cancel)
    expect(request.continues).toBe(witness.sent)
    expect(request.querySource).toBe(COMPOSER_HINT_CALLER)
    expect(request.baseInstructions).toBe('be brief')
    expect(request.providerId).toBe('deepseek')
    expect(request.callContext.cancelSource).toBe(cancel)
    expect(request.callContext.options).toBe(witness.params.callContext.options)
    expect(request.messages).toHaveLength(2)
    expect(request.messages[0]).toBe(params.assistantMessages[0])
    const asking = request.messages[1] as unknown as { type: string; isMeta: boolean; message: { content: string } }
    expect(asking.type).toBe('user')
    expect(asking.isMeta).toBe(true)
    expect(asking.message.content.startsWith(HINT_REQUEST_OPENING)).toBe(true)
    expect(request).not.toHaveProperty('modStep')
    expect(request).not.toHaveProperty('rowUuid')
    expect(witness.params).toHaveProperty('modStep', 3)
  })
})

describe('runComposerHint', () => {
  const answering = (...rows: Message[]) =>
    vi.fn(async function* (_params: QueryModelCallParams) {
      for (const row of rows) yield row
    })

  it('shows the accepted line of the last answer', async () => {
    const { witness, params } = scene()
    const board = new ComposerHintBoard()
    const callModel = answering(
      { type: 'stream_event', event: {} } as unknown as Message,
      reply('h0', 'run'),
      reply('h1', 'run the tests'),
    )
    const shown = await runComposerHint({ sessionId: 's-1', witness, replies: params.assistantMessages, callModel, board })
    expect(shown).toBe('run the tests')
    expect(board.read('s-1')).toBe('run the tests')
    expect(callModel).toHaveBeenCalledTimes(1)
    expect(callModel.mock.calls[0]![0].continues).toBe(witness.sent)
  })

  it('shows nothing for an answer that is no hint', async () => {
    const { witness, params } = scene()
    const board = new ComposerHintBoard()
    for (const text of ['none', "I'll run the tests now", 'x'.repeat(500)]) {
      const shown = await runComposerHint({
        sessionId: 's-1',
        witness,
        replies: params.assistantMessages,
        callModel: answering(reply('h1', text)),
        board,
      })
      expect(shown).toBeNull()
    }
    expect(board.read('s-1')).toBeNull()
  })

  it('gives up on word of a retry or a failed answer', async () => {
    const { witness, params } = scene()
    const board = new ComposerHintBoard()
    const retry = answering({ type: 'system', uuid: 'n', content: 'retrying' } as unknown as Message, reply('h1', 'run the tests'))
    expect(
      await runComposerHint({ sessionId: 's-1', witness, replies: params.assistantMessages, callModel: retry, board }),
    ).toBeNull()
    expect(retry.mock.calls[0]![0].callContext.cancelSource.signal.aborted).toBe(true)
    const failed = answering(reply('h1', 'API Error: 500', { isApiErrorMessage: true }))
    expect(
      await runComposerHint({ sessionId: 's-1', witness, replies: params.assistantMessages, callModel: failed, board }),
    ).toBeNull()
    expect(board.read('s-1')).toBeNull()
  })

  it('is given up when the person writes first', async () => {
    const { witness, params } = scene()
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const callModel = vi.fn(async function* (_params: QueryModelCallParams) {
      await gate
      yield reply('h1', 'run the tests')
    })
    const running = runComposerHint({ sessionId: 's-1', witness, replies: params.assistantMessages, callModel })
    await Promise.resolve()
    personWroteOverHint('s-1', 'something else')
    expect(callModel.mock.calls[0]![0].callContext.cancelSource.signal.aborted).toBe(true)
    release()
    expect(await running).toBeNull()
    expect(composerHintBoard.read('s-1')).toBeNull()
  })

  it('a newer request for the session replaces the one on its way', async () => {
    const { witness, params } = scene()
    const board = new ComposerHintBoard()
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const slow = vi.fn(async function* (_params: QueryModelCallParams) {
      await gate
      yield reply('h1', 'the old line')
    })
    const first = runComposerHint({ sessionId: 's-1', witness, replies: params.assistantMessages, callModel: slow, board })
    await Promise.resolve()
    const second = await runComposerHint({
      sessionId: 's-1',
      witness,
      replies: params.assistantMessages,
      callModel: answering(reply('h2', 'the new line')),
      board,
    })
    release()
    expect(second).toBe('the new line')
    expect(await first).toBeNull()
    expect(board.read('s-1')).toBe('the new line')
    cancelComposerHint('s-1')
  })
})

describe('runComposerHint events', () => {
  const answering = (...rows: Message[]) =>
    vi.fn(async function* (_params: QueryModelCallParams) {
      for (const row of rows) yield row
    })

  it('reports a shown hint and why a sent request showed nothing', async () => {
    const { witness, params } = scene()
    const cases: Array<[Message[], string, Record<string, unknown>]> = [
      [[reply('h1', 'run the tests')], 'nexus_composer_hint_shown', { sessionId: 's-1', chars: 13 }],
      [[reply('h1', 'none')], 'nexus_composer_hint_dropped', { sessionId: 's-1', reason: 'rejected' }],
      [[reply('h1', 'x'.repeat(2000))], 'nexus_composer_hint_dropped', { sessionId: 's-1', reason: 'too_long' }],
      [
        [{ type: 'system', uuid: 'n', content: 'retrying' } as unknown as Message],
        'nexus_composer_hint_dropped',
        { sessionId: 's-1', reason: 'failed_reply' },
      ],
    ]
    for (const [rows, event, data] of cases) {
      const logEvent = vi.fn()
      await runComposerHint({
        sessionId: 's-1',
        witness,
        replies: params.assistantMessages,
        callModel: answering(...rows),
        board: new ComposerHintBoard(),
        logEvent,
      })
      expect(logEvent.mock.calls).toEqual([[event, data]])
    }
  })

  it('reports a request given up because the person wrote first', async () => {
    const { witness, params } = scene()
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const callModel = vi.fn(async function* (_params: QueryModelCallParams) {
      await gate
      yield reply('h1', 'run the tests')
    })
    const logEvent = vi.fn()
    const running = runComposerHint({ sessionId: 's-1', witness, replies: params.assistantMessages, callModel, logEvent })
    await Promise.resolve()
    personWroteOverHint('s-1', 'something else')
    release()
    expect(await running).toBeNull()
    expect(logEvent.mock.calls).toEqual([['nexus_composer_hint_dropped', { sessionId: 's-1', reason: 'cancelled' }]])
  })

  it('reports a transport abort after the person wrote first as cancelled', async () => {
    const { witness, params } = scene()
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const callModel = vi.fn(async function* (_params: QueryModelCallParams) {
      await gate
      const error = new Error('aborted') as Error & { name: string }
      error.name = 'AbortError'
      throw error
    })
    const logEvent = vi.fn()
    const running = runComposerHint({ sessionId: 's-1', witness, replies: params.assistantMessages, callModel, logEvent })
    await Promise.resolve()
    personWroteOverHint('s-1', 'something else')
    release()
    expect(await running).toBeNull()
    expect(logEvent.mock.calls).toEqual([['nexus_composer_hint_dropped', { sessionId: 's-1', reason: 'cancelled' }]])
  })
})

describe('the kept request', () => {
  it('is kept only for a watched session\'s own conversation', () => {
    const { witness } = scene()
    const payload = { messages: [] }
    witnessRequest(witness.params, payload)
    expect(lastWitnessedRequest('s-1')).toBeUndefined()

    watchSessionRequests('s-1', true)
    expect(watchesSessionRequests('s-1')).toBe(true)
    witnessRequest({ ...witness.params, querySource: 'compact' } as never, payload)
    witnessRequest({ ...witness.params, callContext: { ...witness.params.callContext, agentId: 'sub-1' } } as never, payload)
    witnessRequest({ ...witness.params, continues: { payload } } as never, payload)
    expect(lastWitnessedRequest('s-1')).toBeUndefined()

    witnessRequest(witness.params, payload)
    expect(lastWitnessedRequest('s-1')?.sent.payload).toBe(payload)
    expect(lastWitnessedRequest('s-1')?.params).toBe(witness.params)

    watchSessionRequests('s-1', false)
    expect(watchesSessionRequests('s-1')).toBe(false)
    expect(lastWitnessedRequest('s-1')).toBeUndefined()
  })

  it('is dropped with the session', () => {
    const { witness } = scene()
    watchSessionRequests('s-1', true)
    witnessRequest(witness.params, { messages: [] })
    forgetComposerHint('s-1')
    expect(watchesSessionRequests('s-1')).toBe(false)
    expect(lastWitnessedRequest('s-1')).toBeUndefined()
  })
})
