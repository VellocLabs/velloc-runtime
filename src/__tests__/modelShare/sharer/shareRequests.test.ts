import { beforeEach, describe, expect, it } from 'vitest'

import {
  SHARE_REQUEST_LIMITS,
  createShareRequests,
  type ShareRequestPorts,
  type Caller,
  type ShareRequestLimits,
  type ShareRequests,
} from '../../../browser/modelShare/sharer/shareRequests'
import { changeLedger } from '../../../browser/modelShare/sharer/ledger'
import { changeShare, pauseShare } from '../../../browser/modelShare/sharer/people'
import type { ShareCredential, ShareState } from '../../../browser/modelShare/sharer/shareState'
import { addCost, spentToday } from '../../../browser/modelShare/sharer/spending'
import {
  sourceOf as models, at, credential, facts, fakeProvider, freshState, mint, must, shared, sharedModel, textDelta, usageDelta, NOW, type FakeProvider,
} from './fixtures'
import type { ModelSource, SharableModel } from '../../../browser/modelShare/sharer/sharedModels'
import type { ModelShareStreamStartReply } from '../../../browser/modelShare/wire'
import { routeTermsOf } from '../../../models/drivers/routeTerms'
import { isExemptFromMasking } from '../../../models/masking/maskingExemption'
import type { RequestLogRow } from '../../../models/usage/requestLogStore'
import { quiet, until } from '../channel/harness'

const FAST: ShareRequestLimits = { ...SHARE_REQUEST_LIMITS, waitMs: 60, gatherMs: 5, readWaitMs: 200, unreadMs: 400 }

type World = {
  state: ShareState
  provider: FakeProvider
  requests: ShareRequests
  rows: RequestLogRow[]
  ended: string[]
  spots: Set<string>
  away: boolean
  /** What saving waits for. */
  saved: Promise<void> | undefined
  ada: Caller
  bob: Caller
  row: string
  share: string
}
let world: World

const setUp = async (options: { limits?: Partial<ShareRequestLimits>; model?: Partial<SharableModel>; ada?: Partial<ShareCredential>; source?: Partial<ModelSource>; reader?: ShareRequestPorts['reader'] } = {}): Promise<World> => {
  const model = sharedModel()
  const share = shared(await freshState(), {}, [model])
  const [ada, bob] = [credential(share.value.id, options.ada), credential(share.value.id, { name: 'Bob' })]
  const provider = fakeProvider()
  const made = {
    state: { ...share.state, credentials: [ada, bob] }, share: share.value.id,
    provider, rows: [], ended: [], spots: new Set<string>(), away: false, row: model.row,
    ada: { connectionId: 'c-ada', credentialId: ada.id, signal: new AbortController().signal },
    bob: { connectionId: 'c-bob', credentialId: bob.id, signal: new AbortController().signal },
  } as unknown as World
  made.requests = createShareRequests({
    state: () => made.state,
    credential: id => made.state.credentials.find(row => row.id === id),
    apply: async step => {
      made.state = step(made.state)
      await made.saved
    },
    keep: async step => { made.state = step(made.state) },
    fingerprint: async () => mint(32),
    models: { ...models(facts(options.model)), ...options.source },
    send: () => (made.away ? null : provider.via),
    record: row => made.rows.push(row),
    takeSpot: (_id, reply) => made.spots.size < 3 && !!made.spots.add(reply),
    endReply: (_id, reply) => made.spots.delete(reply),
    providerAnswered: () => undefined,
    ...(options.reader ? { reader: options.reader } : {}),
    endAccess: (_id, refusal) => made.ended.push(refusal),
    now: () => NOW * 1000,
    log: () => undefined,
  }, { ...FAST, ...options.limits })
  return made
}

beforeEach(async () => { world = await setUp() })

const ask = (patch: object = {}) => ({ row: world.row, messages: [{ role: 'user', content: 'Hello' }], ...patch })
const start = async (caller = world.ada, patch: object = {}): Promise<ModelShareStreamStartReply> =>
  (await world.requests.start(caller, { id: mint(16), request: ask(patch) })) as ModelShareStreamStartReply
const started = async (caller = world.ada, patch: object = {}): Promise<string> => {
  const reply = await start(caller, patch)
  if (!reply.ok) throw new Error(reply.refusal)
  return reply.stream
}
const refusal = (reply: ModelShareStreamStartReply): string | null => (reply.ok ? null : reply.refusal)
const spent = (caller = world.ada): number => spentToday(world.state, NOW * 1000)(`invite:${caller.credentialId}`)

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

  it('is a model that is unknown, taken out, or of another share', async () => {
    expect(refusal(await start(world.ada, { row: mint(16) }))).toBe('model_not_shared')
    const other = shared(world.state)
    world.state = other.state
    expect(refusal(await start(world.ada, { row: other.value.rules!.models[0]!.row }))).toBe('model_not_shared')
    world.state = must(changeShare(world.state, at(NOW), world.share, { models: [sharedModel()] })).state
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

  it('is everyone of a share that is paused or reached its total limit, and nobody else', async () => {
    const other = shared(world.state, {}, [sharedModel()])
    const eve = credential(other.value.id, { name: 'Eve' })
    const whole = { ...other.state, credentials: [...other.state.credentials, eve] }
    const eves = { ...world.ada, connectionId: 'c-eve', credentialId: eve.id }
    const spent = must(changeShare(whole, at(NOW), world.share, { totalLimit: 1 })).state
    for (const state of [must(pauseShare(whole, world.share, true)).state, addCost(spent, NOW * 1000, `invite:${world.ada.credentialId}`, 100)]) {
      world.state = state
      expect(refusal(await start(world.bob))).toBe('paused')
      expect(refusal(await start(eves, { row: other.value.rules!.models[0]!.row }))).toBeNull()
    }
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
    expect(await second).toEqual({ chunks: [], pushed: 0, done: false })
  })
})

describe('a reply that is pushed', () => {
  type Part = { stream: string; chunks: object[] }
  const reading = async (limits: Partial<ShareRequestLimits> = {}, relayed = false) => {
    const parts: Part[] = []
    const at: number[] = []
    world = await setUp({
      limits: { readWaitMs: 2_000, ...limits },
      reader: () => ({ relayed, push: part => { parts.push(part); at.push(Date.now()) } }),
    })
    const stream = await started()
    return { stream, parts, at, push: world.provider.calls[0]!.push }
  }

  it('comes in parts while one read is open, and ends with its answer', async () => {
    const { stream, parts, push } = await reading()
    const read = world.requests.read(world.ada, { stream })
    for (const [index, text] of ['One', 'Two', 'Three'].entries()) {
      push([textDelta(text)])
      await until(() => expect(parts).toHaveLength(index + 1))
    }
    push([textDelta('End'), usageDelta(10, 1)], true)
    expect(parts).toEqual(['One', 'Two', 'Three'].map(text => ({ stream, chunks: [textDelta(text)] })))
    expect(await read).toMatchObject({ pushed: 3, done: true, chunks: [textDelta('End'), {}] })
  })

  it('leaves time between two parts through the relay, but not before the first or the end', async () => {
    const { stream, parts, at, push } = await reading({ relayedPartMs: 200 }, true)
    const began = Date.now()
    const read = world.requests.read(world.ada, { stream })
    push([textDelta('One')])
    await until(() => expect(parts).toHaveLength(1))
    expect(at[0]! - began).toBeLessThan(150)
    for (const text of ['Two', 'Three']) push([textDelta(text)])
    await until(() => expect(parts).toHaveLength(2))
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(190)
    expect(parts[1]!.chunks).toEqual([textDelta('Two'), textDelta('Three')])
    push([usageDelta(10, 1)], true)
    expect(await read).toMatchObject({ pushed: 2, done: true })
    expect(Date.now() - at[1]!).toBeLessThan(150)
  })

  it('is asked for again once enough was pushed, or the time of the read is over', async () => {
    const { stream, parts, push } = await reading({ pushBytes: 200 })
    const first = world.requests.read(world.ada, { stream })
    push([textDelta('a')])
    await until(() => expect(parts).toHaveLength(1))
    push([textDelta('b'.repeat(200))])
    expect(await first).toMatchObject({ pushed: 1, done: false, chunks: [textDelta('b'.repeat(200))] })
    expect(await world.requests.read(world.ada, { stream, waitMs: 20 })).toEqual({ chunks: [], pushed: 0, done: false })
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

  it('keeps neither the end of a reply nor a cancel waiting when it cannot be saved', async () => {
    world.saved = new Promise(() => undefined)
    const first = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await until(async () => expect((await world.requests.read(world.ada, { stream: first })).done).toBe(true))
    const second = await started()
    expect(await world.requests.cancel(world.ada, { stream: second })).toHaveProperty('bill')
  }, 10_000)

  it('is not put on the bill of the computer that took the place of the one that asked', async () => {
    await started()
    world.provider.calls[0]!.push([textDelta('Hi')])
    const other = { deviceKey: world.bob.credentialId, ledger: null }
    world.state = { ...world.state, credentials: world.state.credentials.map(row => (row.id === world.ada.credentialId ? { ...row, ...other } : row)) }
    world.requests.connectionEnded(world.ada.connectionId)
    await until(() => expect(world.rows).toHaveLength(1))
    expect(spent()).toBeGreaterThan(0)
    expect(world.state.credentials[0]!.ledger).toBeNull()
  })

  it('is not added to a bill that nobody signs for ever', async () => {
    const line = (seq: number) => ({ seq, id: mint(16), row: world.row, parts: [], micros: 0 })
    const lines = Array.from({ length: 100 }, (_, at) => line(at + 1))
    world.state = changeLedger(world.state, world.ada.credentialId, () => ({ created: NOW, signed: null, lines }))
    const stream = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await until(async () => expect((await world.requests.read(world.ada, { stream })).done).toBe(true))
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.state.credentials[0]!.ledger!.lines).toHaveLength(100)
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

describe('a model of a router', () => {
  const ROUTE = { providerId: 'acme', router: true, listPrice: null } as const
  const send = (patch: Partial<RequestLogRow>): RequestLogRow =>
    ({ startedMs: 1, durationMs: 1, provider: 'free', model: 'f-1', outcome: 'ok', router: { provider: 'acme', row: 'r' }, ...patch })
  const terms = () => routeTermsOf(world.provider.calls[0]!.payload.requestContext)!

  beforeEach(async () => {
    world = await setUp({
      model: ROUTE,
      source: {
        membersOf: async () => new Set(['free', 'dear']),
        priceAt: async provider => (provider === 'dear' ? { input: 100, output: 100, cacheRead: 100 } : { input: 1, output: 2, cacheRead: 0.1 }),
      },
    })
  })

  it('goes only where the router may send what is shared, at no higher effort than asked', async () => {
    await started(world.ada, { thinkingTier: 'low' })
    expect([...terms().providers]).toEqual(['free', 'dear'])
    expect(terms().keepsTier).toBe(true)
    expect(world.provider.calls[0]!.payload).toMatchObject({ thinkingTier: 'low' })
  })

  it('is counted per send at the price of the model that got it, with a usage row each', async () => {
    const id = await started()
    terms().sent(send({ provider: 'dear', outcome: 'failed', usage: { inputTokens: 3 } }))
    terms().sent(send({}))
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 5)], true)
    await until(() => expect(world.rows).toHaveLength(2))
    expect(world.rows).toMatchObject([
      { provider: 'dear', outcome: 'failed', costMicros: 300 },
      { provider: 'free', outcome: 'ok', costMicros: 20, usage: { inputTokens: 10, outputTokens: 5 } },
    ])
    expect(world.rows.every(row => row.person === `invite:${world.ada.credentialId}`)).toBe(true)
    expect(spent()).toBe(320)
    const said = JSON.stringify(await world.requests.read(world.ada, { stream: id }))
    expect(said).not.toMatch(/free|dear|f-1/)
  })

  it('costs nothing and leaves no row when the router sent it nowhere', async () => {
    await started()
    world.provider.calls[0]!.push([{ type: 'error', error: { type: 'provider_error', message: 'no member is left', route: { stop: true } } }], true)
    await until(() => expect(world.spots.size).toBe(0))
    expect([world.rows, spent()]).toEqual([[], 0])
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
    expect(await first).toEqual({ chunks: [], pushed: 0, done: false })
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
    expect(await world.requests.read(world.ada, { stream })).toMatchObject({ chunks: [textDelta('later')], done: true })
  })

  it('counts everything before turning off is done', async () => {
    await started()
    await started(world.bob)
    await world.requests.dispose()
    expect(world.rows.map(row => row.outcome)).toEqual(['aborted', 'aborted'])
    expect(refusal(await start())).toBe('busy')
  })
})
