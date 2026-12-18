import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../runtime/RuntimeTypes'
import type { QueryModelCallParams } from '../runtime/interfaces/QueryRuntimeDeps'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'
import { createNativeHooks } from '../toolkit/nativeHooks'
import { NATIVE_EVENTS } from '../toolkit/nativeHookEvents'
import { composerHintBoard } from '../composerHint/hintBoard'
import { COMPOSER_HINT_MODULE, composerHintHooks } from '../composerHint/hintHooks'
import { COMPOSER_HINT_CALLER, forgetComposerHint } from '../composerHint/hintRun'
import * as hintSwitch from '../composerHint/hintSwitch'
import {
  lastWitnessedRequest,
  watchSessionRequests,
  watchesSessionRequests,
  witnessRequest,
} from '../engine/turn/requestWitness'
import { turnBoard } from '../sessions/turnBoard'
import type { RuntimeFs } from '../utils/fs/runtimeFs'

// The composer hint on the native hook tier (F-46): the switch is read when a
// turn of the conversation starts, and a hint is asked for when one ends.

const SESSION = 'hint-hooks-1'

const hooks = createNativeHooks(
  {
    [NATIVE_EVENTS.rowsGather]: [COMPOSER_HINT_MODULE],
    [NATIVE_EVENTS.turnEnd]: [COMPOSER_HINT_MODULE],
  },
  composerHintHooks(),
)

const user = (uuid: string, text: string) =>
  ({ type: 'user', uuid, message: { role: 'user', content: text } }) as unknown as Message

const reply = (uuid: string, text: string) =>
  ({
    type: 'assistant',
    uuid,
    message: { role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 12 } },
  }) as unknown as Message

function turnStart(overrides: { agentId?: string; turnCaller?: string; homeDir?: string | null } = {}) {
  return {
    input: { turnCaller: overrides.turnCaller ?? 'sdk' },
    ctx: {
      agentId: overrides.agentId,
      options: {
        sessionId: SESSION,
        ...(overrides.homeDir === null ? {} : { homeDir: overrides.homeDir ?? '/home/u' }),
        fsOperations: {} as RuntimeFs,
      },
    },
  }
}

const gather = (env: unknown, stage = 'turnStart') =>
  hooks.around(NATIVE_EVENTS.rowsGather, { stage }, env, async () => ['core'])

function switchIs(value: boolean | Error) {
  return vi.spyOn(hintSwitch, 'readComposerHintEnabled').mockImplementation(async () => {
    if (value instanceof Error) throw value
    return value
  })
}

/** The end of a third turn whose request was kept, with a model that answers `answer`. */
function turnEnd(answer: string) {
  const callModel = vi.fn(async function* (_params: QueryModelCallParams) {
    yield reply('h1', answer)
  })
  const ctx = createNoopToolUseContext({
    tools: [],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState: createEmptyAppState(),
    setAppState: () => {},
    sessionId: SESSION,
  })
  ;(ctx.options as { callModel?: unknown }).callModel = callModel
  const rows = [user('u1', 'hello'), reply('a1', 'hi'), user('u2', 'fix the bug')]
  const request = {
    messages: rows,
    baseInstructions: 'be brief',
    userContext: {},
    systemAmbient: {},
    callContext: ctx,
    querySource: 'sdk',
    providerId: 'deepseek',
  } as unknown as QueryModelCallParams
  const params = {
    messages: [...rows],
    assistantMessages: [reply('a2', 'Fixed.')],
    systemPrompt: 'be brief',
    userContext: {},
    systemContext: {},
    toolUseContext: ctx,
    querySource: 'sdk',
  }
  const logEvent = vi.fn()
  const core = async () => ({ preventContinuation: false, blockerRows: [] })
  const raise = () => hooks.around(NATIVE_EVENTS.turnEnd, { params, logEvent }, undefined, core)
  return { callModel, request, logEvent, raise }
}

afterEach(() => {
  vi.restoreAllMocks()
  forgetComposerHint(SESSION)
  turnBoard.forget(SESSION)
})

describe('at the start of a turn', () => {
  it('keeps requests only while the switch is on', async () => {
    const read = switchIs(true)
    expect(await gather(turnStart())).toEqual(['core'])
    expect(read).toHaveBeenCalledWith('/home/u', expect.anything())
    expect(watchesSessionRequests(SESSION)).toBe(true)

    read.mockImplementation(async () => false)
    await gather(turnStart())
    expect(watchesSessionRequests(SESSION)).toBe(false)
  })

  it('is off when the settings cannot be read or the runtime has no settings folder', async () => {
    watchSessionRequests(SESSION, true)
    switchIs(new Error('locked'))
    await gather(turnStart())
    expect(watchesSessionRequests(SESSION)).toBe(false)

    watchSessionRequests(SESSION, true)
    const read = switchIs(true)
    read.mockClear()
    await gather(turnStart({ homeDir: null }))
    expect(read).not.toHaveBeenCalled()
    expect(watchesSessionRequests(SESSION)).toBe(false)
  })

  it('takes a shown hint down', async () => {
    switchIs(true)
    composerHintBoard.show(SESSION, 'run the tests')
    await gather(turnStart())
    expect(composerHintBoard.read(SESSION)).toBeNull()
  })

  it('leaves other loops and later stages alone', async () => {
    const read = switchIs(true)
    composerHintBoard.show(SESSION, 'run the tests')
    await gather(turnStart({ agentId: 'sub-1' }))
    await gather(turnStart({ turnCaller: 'compact' }))
    await gather(turnStart(), 'afterTools')
    await gather({ input: {}, ctx: {} })
    await gather(undefined)
    expect(read).not.toHaveBeenCalled()
    expect(watchesSessionRequests(SESSION)).toBe(false)
    expect(composerHintBoard.read(SESSION)).toBe('run the tests')
  })
})

describe('at the end of a turn', () => {
  it('asks nothing while the switch is off', async () => {
    const end = turnEnd('run the tests')
    witnessRequest(end.request, { messages: [{ role: 'user', content: 'hello' }] })
    expect(await end.raise()).toEqual({ preventContinuation: false, blockerRows: [] })
    expect(end.callModel).not.toHaveBeenCalled()
    expect(end.logEvent).not.toHaveBeenCalled()
  })

  it('asks for a hint as a continuation of the kept request and shows it', async () => {
    const end = turnEnd('run the tests')
    watchSessionRequests(SESSION, true)
    const payload = { messages: [{ role: 'user', content: 'hello' }] }
    witnessRequest(end.request, payload)
    expect(await end.raise()).toEqual({ preventContinuation: false, blockerRows: [] })
    await vi.waitFor(() => expect(composerHintBoard.read(SESSION)).toBe('run the tests'))
    expect(end.callModel).toHaveBeenCalledTimes(1)
    const asked = end.callModel.mock.calls[0]![0]
    expect(asked.continues?.payload).toBe(payload)
    expect(asked.querySource).toBe(COMPOSER_HINT_CALLER)
    // The turn's end takes the kept request, and the hint's own request is not kept in its place.
    expect(lastWitnessedRequest(SESSION)).toBeUndefined()
  })

  it('keeps no request once the turn has ended, asked or skipped', async () => {
    const end = turnEnd('run the tests')
    watchSessionRequests(SESSION, true)
    witnessRequest(end.request, { messages: [{ role: 'user', content: 'hello' }] })
    turnBoard.close(SESSION, { summary: 'Done.', question: 'Ship it?', replies: ['Yes', 'No'], waiting: true })
    await end.raise()
    expect(end.callModel).not.toHaveBeenCalled()
    expect(lastWitnessedRequest(SESSION)).toBeUndefined()
    expect(watchesSessionRequests(SESSION)).toBe(true)
  })

  it('logs why a turn got no request', async () => {
    const end = turnEnd('run the tests')
    watchSessionRequests(SESSION, true)
    await end.raise()
    expect(end.callModel).not.toHaveBeenCalled()
    expect(end.logEvent).toHaveBeenCalledWith('nexus_composer_hint_skipped', { sessionId: SESSION, reason: 'no_request' })
  })

  it('asks nothing after a closing question', async () => {
    const end = turnEnd('run the tests')
    watchSessionRequests(SESSION, true)
    witnessRequest(end.request, { messages: [{ role: 'user', content: 'hello' }] })
    turnBoard.close(SESSION, { summary: 'Done.', question: 'Ship it?', replies: ['Yes', 'No'], waiting: true })
    await end.raise()
    expect(end.callModel).not.toHaveBeenCalled()
    expect(end.logEvent).toHaveBeenCalledWith('nexus_composer_hint_skipped', {
      sessionId: SESSION,
      reason: 'closing_question',
    })
  })

  it('rests after hints the person did not use', async () => {
    const end = turnEnd('run the tests')
    watchSessionRequests(SESSION, true)
    witnessRequest(end.request, { messages: [{ role: 'user', content: 'hello' }] })
    for (let i = 0; i < 3; i += 1) {
      composerHintBoard.show(SESSION, 'run the tests')
      composerHintBoard.personWrote(SESSION, 'no')
    }
    await end.raise()
    expect(end.callModel).not.toHaveBeenCalled()
    expect(end.logEvent).toHaveBeenCalledWith('nexus_composer_hint_skipped', { sessionId: SESSION, reason: 'resting' })
  })

  it('a failing request never fails the turn', async () => {
    const end = turnEnd('run the tests')
    end.callModel.mockImplementation(async function* () {
      yield* []
      throw new Error('socket closed')
    })
    watchSessionRequests(SESSION, true)
    witnessRequest(end.request, { messages: [{ role: 'user', content: 'hello' }] })
    expect(await end.raise()).toEqual({ preventContinuation: false, blockerRows: [] })
    await vi.waitFor(() =>
      expect(end.logEvent).toHaveBeenCalledWith('nexus_composer_hint_failed', {
        sessionId: SESSION,
        message: 'socket closed',
      }),
    )
    expect(composerHintBoard.read(SESSION)).toBeNull()
  })
})
