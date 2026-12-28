import { beforeEach, describe, expect, it } from 'vitest'

import {
  SHARE_REQUEST_LIMITS,
  createShareRequests,
  type Caller,
  type ShareRequestLimits,
  type ShareRequests,
} from '../../../browser/modelShare/sharer/shareRequests'
import type { ShareCredential, ShareState } from '../../../browser/modelShare/sharer/shareState'
import { addCost, spentToday } from '../../../browser/modelShare/sharer/spending'
import { sourceOf as models, facts, fakeProvider, freshState, mint, sharedModel, textDelta, usageDelta, NOW, type FakeProvider } from './fixtures'
import type { SharableModel } from '../../../browser/modelShare/sharer/sharedModels'
import type { ModelShareStreamStartReply } from '../../../browser/modelShare/wire'
import { isExemptFromMasking } from '../../../models/masking/maskingExemption'
import type { RequestLogRow } from '../../../models/usage/requestLogStore'
import { quiet, until } from '../channel/harness'

const FAST: ShareRequestLimits = { ...SHARE_REQUEST_LIMITS, waitMs: 60, gatherMs: 5, readWaitMs: 200, unreadMs: 400 }

const credential = (patch: Partial<ShareCredential> = {}): ShareCredential => ({
  id: mint(16), kind: 'invite', inviteId: mint(16), name: 'Ada', deviceKey: null, knock: null, tier: 'regular',
  dailyAllowance: 30_000, sharingEnds: 0, status: 'active', paused: false, joinedAt: NOW, endedAt: 0,
  nameTyped: false, ownName: null, system: null, isNew: false, group: null, redeemedAt: NOW, lastUsedAt: 0, hidden: false, ...patch,
})

type World = {
  state: ShareState
  provider: FakeProvider
  requests: ShareRequests
  rows: RequestLogRow[]
  ended: string[]
  spots: Set<string>
  away: boolean
  ada: Caller
  bob: Caller
  row: string
}
let world: World

const setUp = async (options: { limits?: Partial<ShareRequestLimits>; model?: Partial<SharableModel>; ada?: Partial<ShareCredential>; state?: Partial<ShareState> } = {}): Promise<World> => {
  const [ada, bob] = [credential(options.ada), credential({ name: 'Bob' })]
  const model = sharedModel()
  const provider = fakeProvider()
  const made = {
    state: await freshState({ credentials: [ada, bob], models: [model], ...options.state }),
    provider, rows: [], ended: [], spots: new Set<string>(), away: false, row: model.row,
    ada: { connectionId: 'c-ada', credentialId: ada.id, signal: new AbortController().signal },
    bob: { connectionId: 'c-bob', credentialId: bob.id, signal: new AbortController().signal },
  } as unknown as World
  made.requests = createShareRequests({
    state: () => made.state,
    credential: id => made.state.credentials.find(row => row.id === id),
    apply: async step => { made.state = step(made.state) },
    models: models(facts(options.model)),
    send: () => (made.away ? null : provider.via),
    record: row => made.rows.push(row),
    takeSpot: (_id, reply) => made.spots.size < 3 && !!made.spots.add(reply),
    endReply: (_id, reply) => made.spots.delete(reply),
    providerAnswered: () => undefined,
    endAccess: (_id, refusal) => made.ended.push(refusal),
    now: () => NOW * 1000,
    log: () => undefined,
  }, { ...FAST, ...options.limits })
  return made
}

beforeEach(async () => { world = await setUp() })

const ask = (patch: object = {}) => ({ row: world.row, messages: [{ role: 'user', content: 'Hello' }], ...patch })
const start = async (caller = world.ada, patch: object = {}): Promise<ModelShareStreamStartReply> =>
  (await world.requests.start(caller, ask(patch))) as ModelShareStreamStartReply
const started = async (caller = world.ada, patch: object = {}): Promise<string> => {
  const reply = await start(caller, patch)
  if (!reply.ok) throw new Error(reply.refusal)
  return reply.stream
}
const refusal = (reply: ModelShareStreamStartReply): string | null => (reply.ok ? null : reply.refusal)
const spent = (caller = world.ada): number => spentToday(world.state, NOW * 1000).of(`invite:${caller.credentialId}`)

describe('what is sent', () => {
  it('is this side\u2019s own provider, model and context with the consumer\u2019s words', async () => {
    await started(world.ada, { system: ['Be brief'], tools: [{ name: 'Read', parameters: { type: 'object' } }], thinkingTier: 'low' })
    const { payload } = world.provider.calls[0]!
    expect(payload).toMatchObject({
      providerId: 'acme', model: 'acme-large-2031', maxOutputTokens: 8_000,
      messages: [{ role: 'user', content: 'Hello' }], systemPrompt: ['Be brief'], tools: [{ type: 'function', name: 'Read' }],
    })
    expect(payload.requestContext).toMatchObject({ purpose: 'other', querySource: 'shared' })
    expect(JSON.stringify(payload)).not.toContain(world.ada.credentialId)
    expect(isExemptFromMasking(payload.requestContext)).toBe(true)
  })

  it.each(['providerId', 'model', 'baseUrl', 'headers', 'providerBodyExtension', 'requestContext', 'masking'])(
    'is nothing at all when the consumer names %s', async key => {
      await expect(start(world.ada, { [key]: 'x' })).rejects.toMatchObject({ code: 'bad_payload' })
      expect(world.provider.calls).toEqual([])
    })

  it('keeps one made-up session per person', async () => {
    for (const caller of [world.ada, world.ada, world.bob]) await started(caller)
    const [one, two, three] = world.provider.calls.map(call => call.payload.requestContext!.sessionId)
    expect(two).toBe(one)
    expect(three).not.toBe(one)
  })
})

describe('what is refused', () => {
  it.each([
    ['a revoked person', { status: 'revoked', endedAt: NOW }, 'revoked'],
    ['someone whose sharing ended', { sharingEnds: NOW - 1 }, 'expired'],
    ['a paused person', { paused: true }, 'paused'],
    ['someone not let in yet', { status: 'awaiting' }, 'awaiting_approval'],
  ])('is %s', async (_who, patch, code) => {
    world = await setUp({ ada: patch as Partial<ShareCredential> })
    expect(refusal(await start())).toBe(code)
    expect(world.ended).toEqual(code === 'revoked' || code === 'expired' ? [code] : [])
    expect(world.provider.calls).toEqual([])
  })

  it('is a model that is not ticked, unknown, or cannot be shared', async () => {
    expect(refusal(await start(world.ada, { row: mint(16) }))).toBe('model_not_shared')
    world.state = { ...world.state, models: world.state.models.map(model => ({ ...model, shared: false })) }
    expect(refusal(await start())).toBe('model_not_shared')
    world = await setUp({ model: { unshareable: 'mod_hooks' } })
    expect(refusal(await start())).toBe('model_not_shared')
  })

  it('is a request over the size limit', async () => {
    world = await setUp({ limits: { requestBytes: 200 } })
    expect(refusal(await start(world.ada, { messages: [{ role: 'user', content: '\u4f60'.repeat(100) }] }))).toBe('request_too_large')
  })

  it('is one request too many in a minute, for that person only', async () => {
    world = await setUp({ limits: { perMinute: 2 } })
    await started()
    await started()
    expect(await start()).toEqual({ ok: false, refusal: 'busy', retryAfterSeconds: 5 })
    expect(refusal(await start(world.bob))).toBeNull()
  })

  it('is everyone once the cumulative limit is reached', async () => {
    world.state = addCost({ ...world.state, cumulativeLimit: 1 }, NOW * 1000, 'someone', 100)
    expect(refusal(await start(world.bob))).toBe('paused')
  })

  it('is everyone while the host is away or every spot is taken, and holds nothing back', async () => {
    world.away = true
    expect(refusal(await start())).toBe('busy')
    world.away = false
    for (const id of ['a', 'b', 'c']) world.spots.add(id)
    expect(refusal(await start())).toBe('busy')
    world.spots.clear()
    expect(refusal(await start())).toBeNull()
  })

  it('tells nothing of a send that failed', async () => {
    world.provider.failing = 'no_key'
    expect(await start()).toEqual({ ok: false, refusal: 'provider_refused', kept: true })
    expect(world.spots.size).toBe(0)
  })
})

describe('starts of one person', () => {
  it('are taken one at a time: one more waits, the others are turned away', async () => {
    let answer!: () => void
    const held = new Promise<void>(resolve => (answer = resolve))
    const { via } = world.provider
    world.provider.via = { ...via, request: async message => (await held, via.request(message)) } as typeof via
    const starts = [start(), start(), start()]
    expect(refusal(await starts[2]!)).toBe('busy')
    const other = start(world.bob)
    answer()
    expect((await Promise.all([starts[0], starts[1], other])).map(reply => reply!.ok)).toEqual([true, true, true])
  })

  it('wait for the rate, and are told when to come back when that is long', async () => {
    world = await setUp({ limits: { upload: { bytesPerSecond: 1, burstBytes: 10 }, startHoldMs: 60 } })
    await started()
    const second = start()
    expect(await Promise.race([second, quiet(20)])).toBeUndefined()
    const reply = await second
    expect(refusal(reply)).toBe('busy')
    expect((reply as { retryAfterSeconds?: number }).retryAfterSeconds).toBeGreaterThan(5)
    // Another connection of the same person is no way around it; another person is not held up.
    expect(refusal(await start({ ...world.ada, connectionId: 'c-ada-2' }))).toBe('busy')
    await started(world.bob)
  })

  it('hold up no reply that is being read or cancelled', async () => {
    const stream = await started()
    const { via } = world.provider
    world.provider.via = {
      ...via,
      request: message => (JSON.stringify(message.route).includes('streamStart') ? new Promise(() => undefined) : via.request(message)),
    } as typeof via
    void start()
    await quiet(5)
    world.provider.calls[0]!.push([textDelta('Hi')])
    expect((await world.requests.read(world.ada, { stream })).chunks).not.toEqual([])
    await world.requests.cancel(world.ada, { stream })
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
  })
})

describe('the speed of receiving', () => {
  it('holds back the next read, which then brings nothing but keeps the reply', async () => {
    world = await setUp({ limits: { download: { bytesPerSecond: 1, burstBytes: 1 }, readHoldMs: 40 } })
    const stream = await started()
    const { push } = world.provider.calls[0]!
    push([textDelta('One')])
    expect((await world.requests.read(world.ada, { stream })).chunks).not.toEqual([])
    push([textDelta('Two')])
    const second = world.requests.read(world.ada, { stream })
    expect(await Promise.race([second, quiet(15)])).toBeUndefined()
    expect(await second).toEqual({ chunks: [], done: false })
  })
})

describe('running side by side', () => {
  it('waits for a place, then is busy', async () => {
    world = await setUp({ limits: { perPerson: 1 } })
    const first = await started()
    expect(refusal(await start())).toBe('busy')
    const waiting = start()
    await quiet(10)
    expect(world.provider.calls).toHaveLength(1)
    await world.requests.cancel(world.ada, { stream: first })
    expect(refusal(await waiting)).toBeNull()
  })

  it('reserves, so two together cannot pass one person\u2019s allowance', async () => {
    // Two cents: room for one reply of 8000 tokens at $2 a million and little more.
    world = await setUp({ ada: { dailyAllowance: 200 } })
    await started()
    expect(refusal(await start())).toBe('busy')
    expect(world.provider.calls).toHaveLength(1)
  })
})

describe('what a stream costs', () => {
  it('is what the provider reported, counted once', async () => {
    const stream = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(1000, 500, 2000)], true)
    expect(await world.requests.read(world.ada, { stream })).toMatchObject({ done: true, chunks: [textDelta('Hi'), {}] })
    await until(() => expect(world.rows).toHaveLength(1))
    expect(spent()).toBe(1000 + 1000 + 200)
    expect(world.rows[0]).toMatchObject({ person: `invite:${world.ada.credentialId}`, costMicros: 2200, outcome: 'ok', provider: 'acme', source: 'shared' })
    expect(world.spots.size).toBe(0)
    await expect(world.requests.read(world.ada, { stream })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('is its input and what was already written, when it is cancelled during a quiet read', async () => {
    const stream = await started(world.ada, { messages: [{ role: 'user', content: 'x'.repeat(3000) }] })
    world.provider.calls[0]!.push([textDelta('y'.repeat(300))])
    await world.requests.read(world.ada, { stream })
    await world.requests.cancel(world.ada, { stream })
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.provider.calls[0]!.cancelled).toBe(true)
    expect(world.rows[0]!.outcome).toBe('aborted')
    expect(spent()).toBeGreaterThanOrEqual(1200)
    expect(spent()).toBeLessThan(1300)
  })

  it('is nothing when the provider turned it away, and the consumer learns only the kind', async () => {
    const stream = await started()
    world.provider.calls[0]!.push([{ type: 'error', error: { type: 'auth', message: 'key sk-secret of acme', httpStatus: 401 } }], true)
    const { chunks } = await world.requests.read(world.ada, { stream })
    expect(chunks).toEqual([{ type: 'error', error: { code: 'provider_refused', statusClass: 4 } }])
    await until(() => expect(world.rows).toHaveLength(1))
    expect([spent(), world.rows[0]!.outcome, world.rows[0]!.httpStatus]).toEqual([0, 'failed', 401])
  })

  const broken = { type: 'error', error: { type: 'provider_error', message: 'Stream network error: Request failed: net::ERR_CONNECTION_REFUSED' } }
  it('is nothing when the request never got through, and its input once a reply had begun', async () => {
    const messages = [{ role: 'user', content: 'x'.repeat(3000) }]
    await started(world.ada, { messages })
    world.provider.calls[0]!.push([{ type: 'message_start', message: {} }, broken], true)
    await until(() => expect(world.rows).toHaveLength(1))
    expect([spent(), world.rows[0]!.outcome]).toEqual([0, 'failed'])
    await started(world.ada, { messages })
    world.provider.calls[1]!.push([textDelta('Hi'), broken], true)
    await until(() => expect(world.rows).toHaveLength(2))
    expect(spent()).toBeGreaterThanOrEqual(1000)
  })
})

describe('whose a stream is', () => {
  it('is its connection\u2019s alone', async () => {
    const stream = await started()
    await expect(world.requests.read(world.bob, { stream })).rejects.toMatchObject({ code: 'not_found' })
    await world.requests.cancel(world.bob, { stream })
    world.requests.connectionEnded(world.bob.connectionId)
    await quiet(20)
    expect(world.provider.calls[0]!.cancelled).toBe(false)
    world.requests.connectionEnded(world.ada.connectionId)
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
  })

  it('takes one read at a time', async () => {
    const stream = await started()
    const first = world.requests.read(world.ada, { stream, waitMs: 50 })
    await expect(world.requests.read(world.ada, { stream })).rejects.toMatchObject({ code: 'conflict' })
    expect(await first).toEqual({ chunks: [], done: false })
  })

  it('is nobody\u2019s when it is not read', async () => {
    world = await setUp({ limits: { unreadMs: 40 } })
    await started()
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
    await until(() => expect(world.spots.size).toBe(0))
  })

  it('stops reading the provider while the consumer reads nothing', async () => {
    world = await setUp({ limits: { bufferBytes: 10 } })
    const stream = await started()
    const [call] = world.provider.calls
    call!.push([textDelta('z'.repeat(20))])
    await quiet(20)
    call!.push([textDelta('later')], true)
    await quiet(20)
    expect((await world.requests.read(world.ada, { stream })).chunks).toHaveLength(1)
    await until(() => expect(world.rows).toHaveLength(1))
    expect(await world.requests.read(world.ada, { stream })).toEqual({ chunks: [textDelta('later')], done: true })
  })

  it('counts everything before turning off is done', async () => {
    await started()
    await started(world.bob)
    await world.requests.dispose()
    expect(world.rows.map(row => row.outcome)).toEqual(['aborted', 'aborted'])
    expect(refusal(await start())).toBe('busy')
  })
})
