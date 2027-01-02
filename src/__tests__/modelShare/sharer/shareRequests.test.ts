import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  SHARE_REQUEST_LIMITS,
  createShareRequests,
  type Caller,
  type ShareRequestLimits,
  type ShareRequests,
} from '../../../browser/modelShare/sharer/shareRequests'
import { inPieces } from '../../../browser/modelShare/delta/requestPieces'
import { ACCEPTED, NO_TRACE, signSlip, type BillLine, type BillParties, type Slip, type Trace } from '../../../browser/modelShare/bill/bill'
import type { ShareHistory, SlipNote } from '../../../browser/modelShare/bill/history'
import { WAY_DIRECT, WAY_RELAY, createReplyCount, requestNumbers, traceOf } from '../../../browser/modelShare/bill/trace'
import { requestHash } from '../../../browser/modelShare/delta/requestDelta'
import { changeLedger } from '../../../browser/modelShare/sharer/ledger'
import { changePerson, changeShare, identify, pauseShare } from '../../../browser/modelShare/sharer/people'
import type { ShareCredential, ShareState } from '../../../browser/modelShare/sharer/shareState'
import { withNewBudget } from '../../../browser/modelShare/sharer/budgets'
import { addCost, spentToday } from '../../../browser/modelShare/sharer/spending'
import { NOTHING_SAID, type SaidByOthers } from '../../../browser/modelShare/space/ledger'
import {
  sourceOf as models, at, credential, deviceKeyText, facts, fakeProvider, freshState, mint, must, shared, sharedModel, midnightAfter, setPaused, textDelta, usageDelta, NOW, type FakeProvider,
} from './fixtures'
import type { ModelSource, SharableModel } from '../../../browser/modelShare/sharer/sharedModels'
import { sharingUsedAt } from '../../../browser/modelShare/sharingUse'
import type { ModelShareChunk, ModelShareReplyPart, ModelShareStreamStartReply } from '../../../browser/modelShare/wire'
import { routeTermsOf } from '../../../models/drivers/routeTerms'
import { isExemptFromMasking } from '../../../models/masking/maskingExemption'
import type { RequestLogRow } from '../../../models/usage/requestLogStore'
import { newDeviceKey } from '../../deviceKey/memoryKeys'
import { quiet, until } from '../channel/harness'

const FAST: ShareRequestLimits = { ...SHARE_REQUEST_LIMITS, waitMs: 60, gatherMs: 5 }
/** A history that takes everything and keeps nothing. */
const NO_HISTORY: ShareHistory = { add: () => undefined, put: async (_created, rows) => rows.length, addUnsigned: () => undefined, settled: async () => undefined, close: async () => undefined }

type World = {
  state: ShareState
  provider: FakeProvider
  requests: ShareRequests
  rows: RequestLogRow[]
  ended: string[]
  parts: ModelShareReplyPart[]
  /** The same by the connection they went to. */
  to: Map<string, ModelShareReplyPart[]>
  /** Connections that go through the relay, besides what `relayed` says of all. */
  relays: Set<string>
  /** What went out has not left yet. */
  behind: boolean
  /** The connection has not subscribed to its replies. */
  deaf: boolean
  spots: Set<string>
  away: boolean
  /** What saving waits for. */
  saved: Promise<void> | undefined
  ada: Caller
  bob: Caller
  row: string
  share: string
  /** Of the sharer's key. */
  fingerprint: string
}
let world: World

const setUp = async (options: { limits?: Partial<ShareRequestLimits>; model?: Partial<SharableModel>; ada?: Partial<ShareCredential>; source?: Partial<ModelSource>; relayed?: boolean; spots?: number; history?: ShareHistory; enforceBills?: boolean; said?: (credentialId: string) => SaidByOthers } = {}): Promise<World> => {
  const model = sharedModel()
  const share = shared(await freshState(), {}, [model])
  const [ada, bob] = [credential(share.value.id, options.ada), credential(share.value.id, { name: 'Bob' })]
  const provider = fakeProvider()
  const made = {
    state: { ...share.state, credentials: [ada, bob] }, share: share.value.id,
    provider, rows: [], ended: [], parts: [], to: new Map<string, ModelShareReplyPart[]>(), relays: new Set<string>(), behind: false, deaf: false, spots: new Set<string>(), away: false, row: model.row, fingerprint: mint(32),
    ada: { connectionId: 'c-ada', credentialId: ada.id, signal: new AbortController().signal },
    bob: { connectionId: 'c-bob', credentialId: bob.id, signal: new AbortController().signal },
  } as unknown as World
  made.requests = createShareRequests({
    state: () => made.state,
    credential: id => made.state.credentials.find(row => row.id === id),
    saidOf: id => options.said?.(id) ?? NOTHING_SAID,
    apply: async step => {
      made.state = step(made.state)
      await made.saved
    },
    keep: async step => {
      made.state = step(made.state)
      await made.saved
    },
    // The statement is the user id itself; '-' is one that does not check out.
    identify: async (id, statement) => {
      if (statement !== '-') made.state = identify(made.state, at(NOW), id, statement)
    },
    fingerprint: made.fingerprint,
    ...(options.history ? { history: options.history } : {}),
    ...(options.enforceBills === undefined ? {} : { enforceBills: options.enforceBills }),
    models: { ...models(facts(options.model)), ...options.source },
    send: () => (made.away ? null : provider.via),
    record: row => made.rows.push(row),
    takeSpot: (_id, reply) => made.spots.size < (options.spots ?? 3) && !!made.spots.add(reply),
    endReply: (_id, reply) => made.spots.delete(reply),
    providerAnswered: () => undefined,
    replyPath: connectionId => (made.deaf ? null : {
      relayed: (options.relayed ?? false) || made.relays.has(connectionId),
      isBehind: () => made.behind,
      push: part => {
        made.parts.push(part)
        made.to.set(connectionId, [...(made.to.get(connectionId) ?? []), part])
      },
    }),
    endAccess: (_id, refusal) => made.ended.push(refusal),
    now: () => NOW * 1000 + passedMs,
    log: () => undefined,
  }, { ...FAST, ...options.limits })
  return made
}

beforeEach(async () => { world = await setUp() })

const ask = (patch: object = {}) => ({ row: world.row, messages: [{ role: 'user', content: 'Hello' }], ...patch })
const start = async (caller = world.ada, patch: object = {}, id = mint(16)): Promise<ModelShareStreamStartReply> =>
  (await world.requests.start(caller, { id, request: ask(patch) })) as ModelShareStreamStartReply
/** The id of the request that was taken. */
const started = async (caller = world.ada, patch: object = {}): Promise<string> => {
  const id = mint(16)
  const reply = await start(caller, patch, id)
  if (!reply.ok) throw new Error(reply.refusal)
  return id
}
const partsOf = (id: string): ModelShareReplyPart[] => world.parts.filter(part => part.id === id)
const chunksOf = (id: string): ModelShareChunk[] => partsOf(id).flatMap(({ chunks }) => chunks)
const wholeOf = async (id: string): Promise<ModelShareChunk[]> => {
  await until(() => expect(partsOf(id).at(-1)?.done).toBe(true))
  return chunksOf(id)
}
const refusal = (reply: ModelShareStreamStartReply): string | null => (reply.ok ? null : reply.refusal)
/** What the clock shows beyond `NOW`. */
let passedMs = 0
afterEach(() => void (passedMs = 0))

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

  it('is somebody who used up what they have at others who share, and nobody else', async () => {
    world = await setUp({ said: id => (id === world.ada.credentialId ? { earned: 0, spent: 1e12 } : NOTHING_SAID) })
    expect(refusal(await start())).toBe('allowance_used')
    expect(refusal(await start(world.bob))).toBeNull()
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

  it('is a request that is none, which counts like one', async () => {
    world = await setUp({ limits: { perMinute: 1 } })
    const odd = { id: 'x', request: 5 }
    await expect(world.requests.start(world.ada, odd)).rejects.toMatchObject({ code: 'bad_payload' })
    expect(await world.requests.start(world.ada, odd)).toMatchObject({ ok: false, refusal: 'busy' })
    expect(refusal(await start())).toBe('busy')
    expect(refusal(await start(world.bob))).toBeNull()
  })

  it('is a piece too many in a minute, counted apart from the requests', async () => {
    world = await setUp({ limits: { perMinute: 1, piecesPerMinute: 2 } })
    const cut = (await inPieces(new TextEncoder().encode('x'.repeat(40)), 10))!
    const answers = []
    for (const request of cut) answers.push(await world.requests.start(world.ada, { id: mint(16), request }))
    expect(answers).toMatchObject([{ more: true }, { more: true }, { more: true }, { ok: false, refusal: 'busy' }])
  })

  it('is asked to come again when the host went away while it was sent', async () => {
    world.provider.failing = 'no_host'
    expect(refusal(await start())).toBe('busy')
    expect(world.spots.size).toBe(0)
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

  it('hold up no reply that is under way or cancelled', async () => {
    const stream = await started()
    const { via } = world.provider
    world.provider.via = {
      ...via,
      request: message => (JSON.stringify(message.route).includes('streamStart') ? new Promise(() => undefined) : via.request(message)),
    } as typeof via
    void start()
    await quiet(5)
    world.provider.calls[0]!.push([textDelta('Hi')])
    await until(() => expect(chunksOf(stream)).toHaveLength(1))
    await world.requests.cancel(world.ada, { id: stream })
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
  })
})

describe('the speed of receiving', () => {
  it('holds back the next part, and loses nothing', async () => {
    world = await setUp({ limits: { download: { bytesPerSecond: 1_000, burstBytes: 1 }, readHoldMs: 20 } })
    const id = await started()
    const { push } = world.provider.calls[0]!
    push([textDelta('One')])
    await until(() => expect(partsOf(id)).toHaveLength(1))
    push([textDelta('Two')])
    await quiet(20)
    expect(partsOf(id)).toHaveLength(1)
    passedMs += 1_000
    await until(() => expect(chunksOf(id)).toEqual([textDelta('One'), textDelta('Two')]))
  })
})

describe('the parts of a reply', () => {
  it('go out by themselves as they come, to the end', async () => {
    const id = await started()
    const { push } = world.provider.calls[0]!
    for (const [index, text] of ['One', 'Two', 'Three'].entries()) {
      push([textDelta(text)])
      await until(() => expect(partsOf(id)).toHaveLength(index + 1))
    }
    push([textDelta('End'), usageDelta(10, 1)], true)
    await wholeOf(id)
    expect(partsOf(id).slice(0, 3)).toEqual(['One', 'Two', 'Three'].map((text, seq) => ({ id, seq, chunks: [textDelta(text)], done: false })))
    expect(partsOf(id).slice(3)).toMatchObject([{ seq: 3, done: true, chunks: [textDelta('End'), {}], bill: { lines: [{ id }] } }])
  })

  it('are put on the bill as one line that says when the request was worked on, which one it was and how long the reply is', async () => {
    const id = await started()
    world.provider.calls[0]!.push([textDelta('Hello'), textDelta(' there'), usageDelta(10, 1)], true)
    await wholeOf(id)
    await until(() => expect(world.state.credentials[0]!.ledger?.lines).toHaveLength(1))
    const [line] = world.state.credentials[0]!.ledger!.lines
    expect(line).toMatchObject({ seq: 1, id, request: await requestHash(new TextEncoder().encode(JSON.stringify(ask()))), reply: 11 })
    expect(line!.started).toBeGreaterThanOrEqual(NOW * 1000)
    expect(line!.ended).toBeGreaterThanOrEqual(line!.started)
  })

  it('are one through the relay when the reply is over in time', async () => {
    world = await setUp({ relayed: true })
    const id = await started()
    const { push } = world.provider.calls[0]!
    push([textDelta('One')])
    await quiet(60)
    push([textDelta('Two')])
    await quiet(60)
    expect(world.parts).toEqual([])
    push([usageDelta(10, 1)], true)
    await wholeOf(id)
    expect(partsOf(id)).toMatchObject([{ seq: 0, done: true, chunks: [textDelta('One'), textDelta('Two'), {}] }])
  })

  it('are through the relay what there is after the longest wait', async () => {
    world = await setUp({ relayed: true, limits: { relayedPartMs: 100 } })
    const id = await started()
    const { push } = world.provider.calls[0]!
    const began = Date.now()
    push([textDelta('One')])
    await quiet(20)
    push([textDelta('Two')])
    await until(() => expect(partsOf(id)).toHaveLength(1))
    expect(Date.now() - began).toBeGreaterThanOrEqual(95)
    expect(partsOf(id)[0]).toEqual({ id, seq: 0, chunks: [textDelta('One'), textDelta('Two')], done: false })
  })

  it('begin soon through the relay with the first thinking and the first text, and with nothing else', async () => {
    world = await setUp({ relayed: true, limits: { firstWordsMs: 60 } })
    const id = await started()
    const { push } = world.provider.calls[0]!
    const thinking = (text: string): object => ({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: text } })
    push([{ type: 'message_start', message: {} }])
    await quiet(100)
    expect(partsOf(id)).toEqual([])
    push([thinking('Well')])
    await until(() => expect(partsOf(id)).toHaveLength(1))
    push([thinking(' then')])
    await quiet(100)
    expect(partsOf(id)).toHaveLength(1)
    push([textDelta('One')])
    await until(() => expect(partsOf(id)).toHaveLength(2))
    push([textDelta('Two')])
    await quiet(100)
    expect(partsOf(id)).toHaveLength(2)
    push([usageDelta(10, 1)], true)
    const before = sharingUsedAt()
    await wholeOf(id)
    expect(partsOf(id)).toHaveLength(3)
    // A long reply is use all along, not only when it begins.
    expect(sharingUsedAt()).toBeGreaterThan(before)
  })

  it('do not wait through the relay once no more is kept', async () => {
    world = await setUp({ relayed: true, limits: { bufferBytes: 10 } })
    const id = await started()
    world.provider.calls[0]!.push([textDelta('z'.repeat(20))])
    await until(() => expect(partsOf(id)).toHaveLength(1))
  })

  it('look right before they go whether the connection can take them', async () => {
    world = await setUp({ limits: { gatherMs: 60 } })
    const id = await started()
    world.provider.calls[0]!.push([textDelta('Hi')])
    await quiet(20)
    world.behind = true
    await quiet(120)
    expect(world.parts).toEqual([])
    world.behind = false
    await until(() => expect(chunksOf(id)).toEqual([textDelta('Hi')]))
  })

  it('wait while what went out has not left', async () => {
    world.behind = true
    const id = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await quiet(80)
    expect(world.parts).toEqual([])
    world.behind = false
    expect(await wholeOf(id)).toHaveLength(2)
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
    await world.requests.cancel(world.ada, { id: first })
    expect(refusal(await waiting)).toBeNull()
  })

  it('reserves, so two together cannot pass one person\u2019s allowance', async () => {
    // Two cents: room for one reply of 8000 tokens at $2 a million and little more.
    world = await setUp({ ada: { start: 200 } })
    await started()
    expect(refusal(await start())).toBe('busy')
    expect(world.provider.calls).toHaveLength(1)
  })
})

describe('one person at two computers', () => {
  const twoComputers = async (patch: Partial<ShareCredential> = {}, options: Parameters<typeof setUp>[0] = {}) => {
    world = await setUp(options)
    const [ada] = world.state.credentials
    const next = { ...ada!, ...patch }
    world.state = { ...world.state, credentials: [next, credential(world.share, { ...patch, name: ada!.name, person: ada!.id, user: next.user })] }
    world.bob = { ...world.bob, credentialId: world.state.credentials[1]!.id }
  }

  it('has one allowance, which requests at the same time cannot pass', async () => {
    // Room for one reply of 8000 tokens at $2 a million, and not for two.
    await twoComputers({ start: 200 })
    const answers = await Promise.all([start(), start(world.bob), start(), start(world.bob)])
    expect(answers.map(refusal).sort()).toEqual(['busy', 'busy', 'busy', null].sort())
    expect(world.provider.calls).toHaveLength(1)
  })

  it('cannot pass it either when both are found to be one person while a request runs', async () => {
    world = await setUp({ ada: { start: 200, user: { id: 'mia', checkedAt: NOW } } })
    world.state = { ...world.state, credentials: world.state.credentials.map((row, nth) => (nth === 1 ? { ...row, user: null, start: 200, ownStart: 200 } : row)) }
    await started()
    const id = mint(16)
    expect(refusal(await world.requests.start(world.bob, { id, user: 'mia', request: ask() }) as ModelShareStreamStartReply)).toBe('busy')
    expect(world.state.credentials.map(({ person }) => person)).toEqual([world.ada.credentialId, world.ada.credentialId])
    expect(world.provider.calls).toHaveLength(1)
  })

  it('has the replies in progress of both counted together once they are found to be one person', async () => {
    world = await setUp({ limits: { perPerson: 2 }, spots: 4, ada: { user: { id: 'mia', checkedAt: NOW } } })
    world.state = { ...world.state, credentials: world.state.credentials.map((row, nth) => (nth === 1 ? { ...row, user: null } : row)) }
    const first = await started(world.bob)
    await started()
    expect(refusal(await world.requests.start(world.bob, { id: mint(16), user: 'mia', request: ask() }) as ModelShareStreamStartReply)).toBe('busy')
    expect(new Set(world.state.credentials.map(({ person }) => person)).size).toBe(1)
    expect(refusal(await start())).toBe('busy')
    // One of the two that ends makes room, whoever it was counted for.
    await world.requests.cancel(world.bob, { id: first })
    expect(refusal(await start())).toBeNull()
  })

  it('has every reply counted for the person, and kept in the record of the computer that asked', async () => {
    await twoComputers()
    const [one, two] = [await started(), await started(world.bob)]
    for (const call of world.provider.calls) call.push([textDelta('Hi'), usageDelta(1000, 500)], true)
    await Promise.all([wholeOf(one), wholeOf(two)])
    await until(() => expect(world.rows).toHaveLength(2))
    expect([spent(), spent(world.bob)]).toEqual([4_000, 0])
    expect(world.state.credentials.map(({ total }) => total)).toEqual([2_000, 2_000])
    expect(new Set(world.rows.map(({ person }) => person)).size).toBe(2)
  })

  it('has as many requests a minute, and at a time, as with one', async () => {
    await twoComputers({}, { limits: { perMinute: 2 } })
    await started()
    await started(world.bob)
    expect(refusal(await start())).toBe('busy')
    expect(refusal(await start(world.bob))).toBe('busy')
  })
})

describe('a statement that comes with a request', () => {
  const startWith = async (user: string) =>
    await world.requests.start(world.ada, { id: mint(16), user, request: ask() }) as ModelShareStreamStartReply

  it('counts for that request already', async () => {
    // Half of it has no room for the reply.
    world = await setUp({ ada: { start: 200, user: null } })
    world.state = addCost(world.state, NOW * 1000, `invite:${world.ada.credentialId}`, 9_000)
    expect(refusal(await startWith('mia'))).toBeNull()
  })

  it('is left aside when it does not check out, and the request is served', async () => {
    world = await setUp({ ada: { user: null } })
    expect(refusal(await startWith('-'))).toBeNull()
    expect(world.state.credentials[0]!.user).toBeNull()
  })

  it('changes nothing for a computer whose user id is known', async () => {
    const before = world.state.credentials[0]!.user
    expect(refusal(await startWith('eve'))).toBeNull()
    expect(world.state.credentials[0]!.user).toEqual(before)
  })
})

describe('what one person may use', () => {
  const edit = (change: Parameters<typeof changePerson>[3], now = NOW) => {
    world.state = must(changePerson(world.state, at(now), world.ada.credentialId, change)).state
  }
  const use = (micros: number) => {
    world.state = addCost(world.state, NOW * 1000 + passedMs, `invite:${world.ada.credentialId}`, micros)
  }

  it('is their own allowance from the next request on, also after the share was changed', async () => {
    world = await setUp({ ada: { start: 200 } })
    use(20_000)
    expect(refusal(await start())).toBe('allowance_used')
    edit({ allowance: 1_000 })
    await started()
    world.state = must(changeShare(world.state, at(NOW), world.share, { dailyAllowance: 1 })).state
    await started()
    expect(refusal(await start(world.bob))).toBe('allowance_used')
    edit({ allowance: null })
    expect(refusal(await start())).toBe('allowance_used')
  })

  it('is more once something was added for today, for several requests at a time no more than that', async () => {
    world = await setUp({ ada: { start: 200 } })
    use(20_000)
    // Room for one reply of 8000 tokens at $2 a million, and not for two.
    edit({ extraToday: 200 })
    const answers = await Promise.all([start(), start()])
    expect(answers.map(refusal).sort()).toEqual(['busy', null].sort())
    expect(world.provider.calls).toHaveLength(1)
  })

  it('has lost what was added when midnight has passed, with a request still running', async () => {
    world = await setUp({ ada: { start: 0 } })
    edit({ extraToday: 10_000 })
    const late = await started()
    passedMs = (midnightAfter(NOW) - NOW) * 1000
    expect(refusal(await start())).toBe('allowance_used')
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(1000, 500)], true)
    await wholeOf(late)
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.state.credentials[0]!.total).toBe(2_000)
    expect(refusal(await start())).toBe('allowance_used')
  })

  it('is nothing while they are stopped, and goes on where it was once they are let back in', async () => {
    use(500)
    world.state = must(setPaused(world.state, world.ada.credentialId, true)).state
    expect(refusal(await start())).toBe('paused')
    expect(refusal(await start(world.bob))).toBeNull()
    world.state = must(setPaused(world.state, world.ada.credentialId, false)).state
    expect(refusal(await start())).toBeNull()
    expect(spent()).toBe(500)
  })
})

describe('a request that uses a budget', () => {
  const DAYS = 24 * 3600_000
  const budget = () => world.state.budgets.ada!
  /** Ada and, on `two`, a second computer of Ada's have one budget of `start`. */
  const withBudget = async (start: number, two = false) => {
    world = await setUp({ ada: { start, budget: 'ada' } })
    const ada = world.state.credentials[0]!
    world.state = withNewBudget({
      ...world.state,
      invites: world.state.invites.map(invite => ({ ...invite, rules: { ...invite.rules!, balance: { ...invite.rules!.balance, period: 'none' as const } } })),
      credentials: world.state.credentials.map(row => (two && row.name === 'Bob' ? { ...row, start, budget: 'ada', person: ada.id, user: ada.user } : row)),
    }, 'ada')
  }
  const edit = (change: Parameters<typeof changePerson>[3]) => {
    world.state = must(changePerson(world.state, at(NOW), world.ada.credentialId, change)).state
  }
  const finish = async (call: number, input: number, output: number, rows = call + 1) => {
    world.provider.calls[call]!.push([textDelta('Hi'), usageDelta(input, output)], true)
    await until(() => expect(world.rows).toHaveLength(rows))
  }

  it('is refused once it is used up, on every later day too, and served again when more was added', async () => {
    await withBudget(200)
    await started()
    await finish(0, 10_000, 5_000)
    expect(budget()).toEqual({ added: 0, spent: 20_000, held: 0 })
    for (const days of [0, 1, 400]) {
      passedMs = days * DAYS
      expect(refusal(await start())).toBe('allowance_used')
    }
    edit({ added: 200 })
    expect(refusal(await start())).toBeNull()
  })

  it.each([false, true])('never passes it with several at once (on two computers: %s)', async two => {
    // Room for one reply of 8000 tokens at $2 a million, and not for two.
    await withBudget(200, two)
    const answers = await Promise.all([start(), start(two ? world.bob : world.ada), start()])
    expect(answers.map(refusal).filter(one => one === null)).toHaveLength(1)
    expect(world.provider.calls).toHaveLength(1)
    expect(budget().held).toBeGreaterThan(0)
    expect(budget().held).toBeLessThanOrEqual(20_000)
  })

  it('is written down before it is sent, and given back with its cost counted', async () => {
    await withBudget(1_000)
    let write: () => void = () => undefined
    world.saved = new Promise(resolve => { write = resolve })
    const asked = start()
    await until(() => expect(budget().held).toBeGreaterThan(0))
    expect(world.provider.calls).toEqual([])
    write()
    expect(refusal(await asked)).toBeNull()
    await finish(0, 1_000, 500)
    expect(budget()).toEqual({ added: 0, spent: 2_000, held: 0 })
  })

  it('is not sent when they are stopped while it is written, and holds nothing', async () => {
    await withBudget(1_000)
    let write: () => void = () => undefined
    world.saved = new Promise(resolve => { write = resolve })
    const asked = start()
    await until(() => expect(budget().held).toBeGreaterThan(0))
    edit({ paused: true })
    write()
    expect(refusal(await asked)).toBe('paused')
    expect(world.provider.calls).toEqual([])
    await until(() => expect(budget()).toEqual({ added: 0, spent: 0, held: 0 }))
  })

  /** A request whose reservation is being written, and what ends the write. */
  const writing = async () => {
    await withBudget(1_000)
    let end: () => void = () => undefined
    let fail: (error: Error) => void = () => undefined
    world.saved = new Promise<void>((resolve, reject) => { [end, fail] = [resolve, reject] })
    const asked = start(world.ada, { thinkingTier: 'high' })
    await until(() => expect(budget().held).toBeGreaterThan(0))
    return { asked, end: () => { world.saved = Promise.resolve(); end() }, fail: () => { world.saved = Promise.resolve(); fail(new Error('disk full')) } }
  }
  const nothingHeld = () => until(() => expect(budget()).toEqual({ added: 0, spent: 0, held: 0 }))

  it('is not sent for a model that is taken out while it is written', async () => {
    const { asked, end } = await writing()
    world.state = must(changeShare(world.state, at(NOW), world.share, { models: [sharedModel({ modelId: 'acme-small-2031' })] })).state
    end()
    expect(refusal(await asked)).toBe('model_not_shared')
    expect(world.provider.calls).toEqual([])
    await nothingHeld()
  })

  it('is not sent when their amount is lowered below it while it is written', async () => {
    const { asked, end } = await writing()
    edit({ allowance: 1 })
    end()
    expect(refusal(await asked)).toBe('busy')
    expect(world.provider.calls).toEqual([])
    await nothingHeld()
  })

  it('is not sent for a computer that is replaced while it is written', async () => {
    const { asked, end } = await writing()
    world.state = { ...world.state, credentials: world.state.credentials.map(row => (row.id === world.ada.credentialId ? { ...row, deviceKey: deviceKeyText(9) } : row)) }
    end()
    expect(refusal(await asked)).toBe('revoked')
    expect(world.provider.calls).toEqual([])
    await nothingHeld()
  })

  it('is not sent when it cannot be written, and never had one of the places', async () => {
    const { asked, fail } = await writing()
    expect(world.spots.size).toBe(0)
    fail()
    expect(refusal(await asked)).toBe('busy')
    expect(world.provider.calls).toEqual([])
    await nothingHeld()
  })

  it('is given back before sharing has stopped, also while the provider is still being asked', async () => {
    await withBudget(1_000)
    const { via } = world.provider
    let answer: () => void = () => undefined
    const gate = new Promise<void>(resolve => { answer = resolve })
    world.provider.via = {
      ...via,
      request: async message => {
        if (JSON.stringify(message.route).includes('streamStart')) await gate
        return via.request(message)
      },
    } as typeof via
    world.provider.failing = 'no_host'
    const asked = start()
    await until(() => expect(budget().held).toBeGreaterThan(0))
    await quiet(5)
    const stopped = world.requests.dispose().then(() => budget().held)
    answer()
    expect(await stopped).toBe(0)
    expect(refusal(await asked)).toBe('busy')
  })

  it('holds nothing when it could not be sent', async () => {
    await withBudget(1_000)
    world.provider.failing = 'no_host'
    expect(refusal(await start())).toBe('busy')
    await until(() => expect(budget()).toEqual({ added: 0, spent: 0, held: 0 }))
  })

  it('counts an addition made while it runs, and the cost as well', async () => {
    await withBudget(200)
    await started()
    edit({ added: 200 })
    await finish(0, 10_000, 5_000)
    expect(budget()).toEqual({ added: 200, spent: 20_000, held: 0 })
    expect(refusal(await start())).toBeNull()
  })
})

describe('what a stream costs', () => {
  it('is what the provider reported, counted once', async () => {
    const stream = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(1000, 500, 2000)], true)
    expect(await wholeOf(stream)).toMatchObject([textDelta('Hi'), {}])
    await until(() => expect(world.rows).toHaveLength(1))
    expect(spent()).toBe(1000 + 1000 + 200)
    expect(world.rows[0]).toMatchObject({ person: `invite:${world.ada.credentialId}`, costMicros: 2200, outcome: 'ok', provider: 'acme', source: 'shared' })
    expect(world.spots.size).toBe(0)
    // Over: there is nothing left to cancel.
    await world.requests.cancel(world.ada, { id: stream })
    expect(world.rows).toHaveLength(1)
  })

  it('is its input and what was already written, when it is cancelled while the provider is quiet', async () => {
    const stream = await started(world.ada, { messages: [{ role: 'user', content: 'x'.repeat(3000) }] })
    world.provider.calls[0]!.push([textDelta('y'.repeat(300))])
    await until(() => expect(chunksOf(stream)).toHaveLength(1))
    await world.requests.cancel(world.ada, { id: stream })
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.provider.calls[0]!.cancelled).toBe(true)
    expect(world.rows[0]!.outcome).toBe('aborted')
    expect(spent()).toBeGreaterThanOrEqual(1200)
    expect(spent()).toBeLessThan(1300)
  })

  it('is for the time a model that thinks ran, when it was cancelled before it told', async () => {
    const stream = await started()
    passedMs += 10_000
    await world.requests.cancel(world.ada, { id: stream })
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.rows[0]!.usage!.outputTokens).toBe(1_000)
    // Never for more than it could have written.
    const long = await started()
    passedMs += 10 * 60_000
    await world.requests.cancel(world.ada, { id: long })
    await until(() => expect(world.rows).toHaveLength(2))
    expect(world.rows[1]!.usage!.outputTokens).toBe(8_000)
  })

  it('is for what was seen alone with a model that does not think, or once the provider told', async () => {
    const told = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 5)])
    await until(() => expect(chunksOf(told).length).toBeGreaterThan(0))
    passedMs += 10_000
    await world.requests.cancel(world.ada, { id: told })
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.rows[0]!.usage!.outputTokens).toBe(5)
    world = await setUp({ model: { thinkingTiers: [], defaultThinkingTier: null } })
    const plain = await started()
    passedMs += 10_000
    await world.requests.cancel(world.ada, { id: plain })
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.rows[0]!.usage!.outputTokens).toBe(0)
  })

  it('is for no more input than the model has room for when nobody counted it', async () => {
    world = await setUp({ model: { contextLength: 20_000 } })
    const stream = await started(world.ada, { messages: [{ role: 'user', content: 'x'.repeat(300_000) }] })
    await world.requests.cancel(world.ada, { id: stream })
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.rows[0]!.usage!.inputTokens).toBe(20_000)
  })

  it('keeps neither the end of a reply nor a cancel waiting when it cannot be saved', async () => {
    world.saved = new Promise(() => undefined)
    const first = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(first)
    const second = await started()
    expect(await world.requests.cancel(world.ada, { id: second })).toHaveProperty('bill')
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

  it('begins a new bill when nobody signs for the lines of the one before', async () => {
    const line = (seq: number) => ({ seq, id: mint(16), row: world.row, parts: [], micros: 0, started: NOW, ended: NOW, request: mint(32), reply: 0 })
    const lines = Array.from({ length: 100 }, (_, at) => line(at + 1))
    world.state = changeLedger(world.state, world.ada.credentialId, () => ({ created: NOW, signed: null, lines }))
    const stream = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(stream)
    await until(() => expect(world.rows).toHaveLength(1))
    // No statement grows for ever while nothing hangs on it.
    expect(world.state.credentials[0]!.ledger).toMatchObject({ created: NOW * 1000, signed: null, lines: [{ seq: 1, id: stream }] })
  })

  it('keeps the lines of a bill that made way without their slips, as unsigned', async () => {
    const unsigned: { created: number; parties: BillParties; line: BillLine }[] = []
    const history: ShareHistory = { ...NO_HISTORY, addUnsigned: (created, parties, line) => void unsigned.push({ created, parties, line }) }
    world = await setUp({ ada: { deviceKey: deviceKeyText(7), knock: mint(16) }, history })
    const lines = Array.from({ length: 100 }, (_, at) => ({ seq: at + 1, id: mint(16), row: world.row, parts: [], micros: 0, started: NOW, ended: NOW, request: mint(32), reply: 0 }))
    world.state = changeLedger(world.state, world.ada.credentialId, () => ({ created: NOW, signed: null, lines }))
    const stream = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(stream)
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.state.credentials[0]!.ledger).toMatchObject({ signed: null, lines: [{ seq: 1, id: stream }] })
    const parties = { consumer: deviceKeyText(7), sharer: world.fingerprint, place: world.ada.credentialId, space: world.state.credentials[0]!.share }
    expect(unsigned).toEqual(lines.map(line => ({ created: NOW, parties, line })))
  })

  it('begins a bill that is told from the one before as the later one, also when the clock went back', async () => {
    const lines = Array.from({ length: 100 }, (_, at) => ({ seq: at + 1, id: mint(16), row: world.row, parts: [], micros: 0, started: NOW, ended: NOW, request: mint(32), reply: 0 }))
    const created = NOW * 1000 + 60_000
    world.state = changeLedger(world.state, world.ada.credentialId, () => ({ created, signed: null, lines }))
    const stream = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(stream)
    await until(() => expect(world.state.credentials[0]!.ledger).toMatchObject({ created: created + 1, lines: [{ seq: 1, id: stream }] }))
  })

  it('is nothing when the provider turned it away, and the consumer learns only the kind', async () => {
    const stream = await started()
    world.provider.calls[0]!.push([{ type: 'error', error: { type: 'auth', message: 'key sk-secret of acme', httpStatus: 401 } }], true)
    expect(await wholeOf(stream)).toEqual([{ type: 'error', error: { code: 'provider_refused', statusClass: 4 } }])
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

it('counts a long prompt at the higher price, and says that price on the bill', async () => {
  const longer = [{ above: 9, input: 3, output: 5, cacheRead: 0.3 }]
  world = await setUp({ model: { listPrice: { input: 1, output: 2, cacheRead: 0.1, longer } } })
  for (const [index, input, micros, price] of [[0, 9, 19, { input: 1, output: 2, cacheRead: 0.1 }], [1, 10, 55, { input: 3, output: 5, cacheRead: 0.3 }]] as const) {
    const id = await started()
    world.provider.calls[index]!.push([textDelta('Hi'), usageDelta(input, 5)], true)
    await wholeOf(id)
    await until(() => expect(world.rows).toHaveLength(index + 1))
    expect(world.rows[index]).toMatchObject({ costMicros: micros, rate: index === 0 ? '1 2 0.1 1 0' : '3 5 0.3 3 9' })
    const line = world.state.credentials[0]!.ledger!.lines.at(-1)!
    expect(line.micros).toBe(micros)
    expect(line.parts.map(part => part.price)).toEqual([price])
  }
})

describe('several conversations at the same time', () => {
  const PRICE = {
    input: 2, output: 10, cacheRead: 0.2,
    longer: [{ above: 100, input: 4, output: 15, cacheRead: 0.4 }, { above: 1_000, input: 8, output: 30, cacheRead: 0.8 }],
  }
  /** Prompt read anew, prompt read from the cache, reply, and what that comes to by hand. */
  const REPLIES = [
    [60, 40, 10, 228], // exactly 100: 60x2 + 40x0.2 + 10x10
    [61, 40, 10, 410], // 101: 61x4 + 40x0.4 + 10x15
    [900, 100, 1, 3_655], // exactly 1000: 900x4 + 100x0.4 + 1x15
    [1, 1_000, 1, 838], // 1001, nearly all cached: 1x8 + 1000x0.8 + 1x30
  ] as const

  it('count each at the price of its own length, whatever the order they end in', async () => {
    world = await setUp({ model: { listPrice: PRICE }, limits: { perPerson: 4, total: 8 }, spots: 8 })
    const people = [world.ada, world.bob]
    // Each conversation of the two people is under way before any of them ends.
    const running: { id: string; person: number; reply: (typeof REPLIES)[number]; call: number }[] = []
    for (const [at, reply] of REPLIES.entries()) {
      for (const person of [0, 1]) {
        const id = await started(people[person])
        // The second person's come in another order.
        running.push({ id, person, reply: person === 0 ? reply : REPLIES[REPLIES.length - 1 - at]!, call: running.length })
      }
    }
    expect(world.provider.calls).toHaveLength(8)
    for (const { call, reply: [input, cached, output] } of [5, 0, 7, 2, 1, 6, 3, 4].map(at => running[at]!)) {
      world.provider.calls[call]!.push([textDelta('Hi'), usageDelta(input, output, cached)], true)
    }
    await until(() => expect(world.rows).toHaveLength(8))
    for (const { id, person, reply: [input, cached, output, micros] } of running) {
      const line = world.state.credentials[person]!.ledger!.lines.find(one => one.id === id)!
      expect(line).toMatchObject({ micros, parts: [{ tokens: { input, cacheRead: cached, output } }] })
    }
    expect(world.rows.map(({ costMicros }) => costMicros).sort((a, b) => a! - b!)).toEqual([228, 228, 410, 410, 838, 838, 3_655, 3_655])
    expect(new Set(world.rows.map(({ rate }) => rate))).toEqual(new Set(['2 10 0.2 2 0', '4 15 0.4 4 100', '8 30 0.8 8 1000']))
    // Priced by their sum of 2202 tokens, one person's would come to 9780.
    expect(people.map(spent)).toEqual([5_131, 5_131])
    expect(world.state.invites[0]!.rules!.spent).toBe(10_262)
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
    const said = JSON.stringify(await wholeOf(id))
    expect(said).not.toMatch(/free|dear|f-1/)
  })

  it('is counted at the higher price where the prompt was long, and says that price on the bill', async () => {
    const longer = [{ above: 9, input: 3, output: 5, cacheRead: 0.3 }]
    world = await setUp({ model: ROUTE, source: { membersOf: async () => new Set(['free']), priceAt: async () => ({ input: 1, output: 2, cacheRead: 0.1, longer }) } })
    const id = await started()
    terms().sent(send({ usage: { inputTokens: 9, outputTokens: 1 } }))
    terms().sent(send({}))
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 5)], true)
    await wholeOf(id)
    await until(() => expect(world.rows).toHaveLength(2))
    expect(world.rows).toMatchObject([{ costMicros: 11, rate: '1 2 0.1 1 0' }, { costMicros: 55, rate: '3 5 0.3 3 9' }])
    expect(spent()).toBe(66)
    expect(world.state.credentials[0]!.ledger!.lines.at(-1)).toMatchObject({
      micros: 66, parts: [{ price: { input: 1, output: 2, cacheRead: 0.1 } }, { price: { input: 3, output: 5, cacheRead: 0.3 } }],
    })
  })

  it('is stated at no more than a line may: no send above the highest price, and of too many sends the dearest, while this side counts all of it', async () => {
    const priceAt = async (provider: string) => (provider === 'dear' ? { input: 5_000, output: 5_000, cacheRead: 5_000 } : { input: 1, output: 2, cacheRead: 0.1 })
    world = await setUp({ model: ROUTE, source: { membersOf: async () => new Set(['free', 'dear']), priceAt } })
    const id = await started()
    terms().sent(send({ provider: 'dear', outcome: 'failed', usage: { inputTokens: 3 } }))
    for (let input = 1; input <= 9; input += 1) terms().sent(send({ outcome: 'failed', usage: { inputTokens: input } }))
    terms().sent(send({}))
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 5)], true)
    await wholeOf(id)
    await until(() => expect(world.rows).toHaveLength(11))
    // Three tokens at 5,000 a million, the nine sends that failed, and the reply.
    expect(spent()).toBe(15_000 + 45 + 20)
    const line = world.state.credentials[0]!.ledger!.lines.at(-1)!
    expect(line.parts[0]).toEqual({ price: { input: 1_000, output: 1_000, cacheRead: 1_000 }, tokens: { input: 3, output: 0, cacheRead: 0, cacheWrite: 0 } })
    // Eight parts: the three cheapest sends are not on the line.
    expect(line.parts.map(({ tokens }) => tokens.input)).toEqual([3, 4, 5, 6, 7, 8, 9, 10])
    expect(line.micros).toBe(3_000 + 39 + 20)
  })

  it('ends, gives its place back and is counted when a price cannot be read', async () => {
    world = await setUp({ model: ROUTE, source: { membersOf: async () => new Set(['free']), priceAt: async () => { throw new Error('gone') } } })
    const id = await started()
    terms().sent(send({}))
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 5)], true)
    await wholeOf(id)
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.rows[0]!.costMicros).toBeGreaterThan(0)
    expect(world.spots.size).toBe(0)
  })

  it.each(['rejects', 'throws'] as const)('gives back place, reservation and spot each time the price lookup %s', async how => {
    const priceAt = (): Promise<never> => {
      if (how === 'throws') throw new Error('gone')
      return Promise.reject(new Error('gone'))
    }
    // One place, one spot, and an allowance that one reservation takes whole.
    world = await setUp({
      model: ROUTE, limits: { perPerson: 1, total: 1 }, spots: 1, ada: { start: 40 },
      source: { membersOf: async () => new Set(['free']), priceAt },
    })
    for (let round = 0; round < 6; round += 1) {
      const id = await started()
      expect(world.spots.size).toBe(1)
      expect(refusal(await start())).toBe('busy')
      routeTermsOf(world.provider.calls[round]!.payload.requestContext)!.sent(send({}))
      world.provider.calls[round]!.push([textDelta('Hi'), usageDelta(10, 5)], true)
      await wholeOf(id)
      await until(() => expect(world.spots.size).toBe(0))
    }
  })

  it('keeps no place when the model cannot be looked up, before or after it got a place', async () => {
    const model = facts(ROUTE)
    let asked = 0
    let failing = 0
    world = await setUp({
      model: ROUTE, limits: { perPerson: 1, total: 1 }, spots: 1,
      source: { find: async () => { if (++asked === failing) throw new Error('gone'); return model } },
    })
    for (const at of [1, 2, 1, 2]) {
      asked = 0
      failing = at
      if (at === 1) await expect(start()).rejects.toThrow('gone')
      else expect(refusal(await start())).toBe('busy')
    }
    failing = 0
    await started()
    expect(world.spots.size).toBe(1)
  })

  it('costs nothing and leaves no row when the router sent it nowhere', async () => {
    await started()
    world.provider.calls[0]!.push([{ type: 'error', error: { type: 'provider_error', message: 'no member is left', route: { stop: true } } }], true)
    await until(() => expect(world.spots.size).toBe(0))
    expect([world.rows, spent()]).toEqual([[], 0])
  })
})

describe('a slip that comes by itself', () => {
  it('is refused when it is none, and changes nothing when it is not this person\u2019s', async () => {
    const id = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(id)
    for (const odd of [null, {}, { signed: { seq: 1 } }, { signed: [] }, { signed: [{ seq: 1 }] }]) {
      await expect(world.requests.sign(world.ada, odd)).rejects.toMatchObject({ code: 'bad_payload' })
    }
    const { created, lines } = world.state.credentials[0]!.ledger!
    const half = { state: ACCEPTED, reason: 0, firstMs: 0, tookMs: 0, trace: NO_TRACE }
    const forged = await signSlip(await newDeviceKey(), { consumer: mint(65), sharer: mint(32), place: world.ada.credentialId, space: world.state.invites[0]!.id }, created, lines[0]!, half, NOW)
    expect(await world.requests.sign(world.ada, { signed: [forged] })).toBeNull()
    expect(world.state.credentials[0]!.ledger).toMatchObject({ signed: null, lines: [{ seq: 1 }] })
  })

  it('is taken for the first line that has none, and kept with the line and a note of what was counted differently here', async () => {
    const key = await newDeviceKey()
    const kept: { created: number; line: BillLine; slip: Slip; note: SlipNote }[] = []
    const history: ShareHistory = { ...NO_HISTORY, put: async (created, rows) => (kept.push(...rows.map(row => ({ created, ...row }))), rows.length) }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    const parties = { consumer: key.publicText, sharer: world.fingerprint, place: world.ada.credentialId, space: world.state.invites[0]!.id }
    const ledger = () => world.state.credentials[0]!.ledger!
    /** One reply, and the trace a consumer that got all of it would write. */
    const replied = async (): Promise<{ line: BillLine; trace: Trace }> => {
      const index = world.provider.calls.length
      const id = await started()
      world.provider.calls[index]!.push([textDelta('Hello'), usageDelta(10, 1)], true)
      await wholeOf(id)
      await until(() => expect(ledger().lines.some(line => line.id === id)).toBe(true))
      const count = createReplyCount()
      for (const part of world.parts) if (part.id === id) for (const chunk of part.chunks) count.add(chunk)
      return { line: ledger().lines.find(line => line.id === id)!, trace: traceOf(1, requestNumbers(ask()), 0, count.numbers(true), WAY_DIRECT) }
    }
    const slipFor = (line: BillLine, trace: Trace): Promise<Slip> =>
      signSlip(key, parties, ledger().created, line, { state: ACCEPTED, reason: 0, firstMs: 1, tookMs: 2, trace }, NOW)
    const [first, second, third, fourth] = [await replied(), await replied(), await replied(), await replied()]
    const { created } = ledger()
    const slips = [
      await slipFor(first.line, first.trace),
      // One more byte of text than was passed on.
      await slipFor(second.line, { v: second.trace.v, n: second.trace.n.map((count, at) => (at === 18 ? count + 1 : count)) }),
      await slipFor(third.line, NO_TRACE),
      // Through the relay, it says, and it came from the other computer itself.
      await slipFor(fourth.line, { v: fourth.trace.v, n: fourth.trace.n.map((count, at) => (at === 34 ? WAY_RELAY : count)) }),
    ]
    // One for a line further on waits for those before it.
    expect(await world.requests.sign(world.ada, { signed: [slips[1]] })).toBeNull()
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1 }, { seq: 2 }, { seq: 3 }, { seq: 4 }] })
    // In whatever order they come, each is taken for its own line.
    expect(await world.requests.sign(world.ada, { signed: [slips[2], slips[3], slips[0], slips[1]] })).toBeNull()
    expect(ledger()).toMatchObject({ created, signed: { seq: 4 }, lines: [] })
    expect(kept).toEqual([
      { created, line: first.line, slip: slips[0], note: null },
      { created, line: second.line, slip: slips[1], note: { differs: [18] } },
      { created, line: third.line, slip: slips[2], note: { unchecked: true } },
      { created, line: fourth.line, slip: slips[3], note: { differs: [34] } },
    ])
    // The third has no trace.
    const timed = Array.from({ length: 3 }, () => ({ first: 1, rate: null }))
    expect(world.state.credentials[0]!.speeds).toEqual(timed)
    // The same again is for nothing.
    await world.requests.sign(world.ada, { signed: slips })
    expect(kept).toHaveLength(4)
    expect(world.state.credentials[0]!.speeds).toEqual(timed)
  })

  const half = { state: ACCEPTED, reason: 0, firstMs: 0, tookMs: 0, trace: NO_TRACE }
  const partiesOf = (consumer: string, caller = world.ada): BillParties =>
    ({ consumer, sharer: world.fingerprint, place: caller.credentialId, space: world.state.credentials[0]!.share })
  /** So many replies to Ada, whose computer has `key`, and her slip for each. */
  const repliesWithSlips = async (key: Awaited<ReturnType<typeof newDeviceKey>>, count: number): Promise<Slip[]> => {
    for (let index = 0; index < count; index += 1) {
      const id = await started()
      world.provider.calls[index]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
      await wholeOf(id)
      await until(() => expect(world.state.credentials[0]!.ledger?.lines).toHaveLength(index + 1))
    }
    const { created, lines } = world.state.credentials[0]!.ledger!
    return Promise.all(lines.map(line => signSlip(key, partiesOf(key.publicText), created, line, half, NOW)))
  }

  it('is on the disk with its line before the bill goes on to the next one, and is not taken while it cannot be written', async () => {
    const key = await newDeviceKey()
    const ledger = () => world.state.credentials[0]!.ledger!
    let writes = false
    /** The number of the bill's last slip at the moment of each write, and the lines in it. */
    const at: [number | null, number[]][] = []
    const history: ShareHistory = {
      ...NO_HISTORY,
      put: async (_created, rows) => {
        at.push([ledger().signed?.seq ?? null, rows.map(({ line }) => line.seq)])
        await quiet(5)
        return writes ? rows.length : 0
      },
    }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    const slips = await repliesWithSlips(key, 2)
    await world.requests.sign(world.ada, { signed: slips })
    // Security: the bill keeps only its last slip, so one that is not on the disk must come again.
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1 }, { seq: 2 }] })
    expect(at).toEqual([[null, [1, 2]]])
    writes = true
    // Twice at once, as with a request and by themselves: each row is written once.
    await Promise.all([world.requests.sign(world.ada, { signed: slips }), world.requests.sign(world.ada, { signed: slips })])
    expect(ledger()).toMatchObject({ signed: { seq: 2 }, lines: [] })
    expect(at).toEqual([[null, [1, 2]], [null, [1, 2]]])
  })

  it('keeps its own answer waiting only so long for a disk that does not answer, and a request where bills stop requests', async () => {
    const key = await newDeviceKey()
    const history: ShareHistory = { ...NO_HISTORY, put: () => new Promise(() => undefined) }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history, enforceBills: true })
    const slips = await repliesWithSlips(key, 1)
    const late = quiet(3_500).then(() => 'late')
    const [signed, answered] = await Promise.all([
      Promise.race([world.requests.sign(world.ada, { signed: slips }), late]),
      Promise.race([world.requests.start(world.ada, { id: mint(16), request: ask(), signed: slips }), late]),
    ])
    expect(signed).toBeNull()
    expect(answered).toMatchObject({ ok: true })
  })

  it.each(['failed', 'goes on, and then fails', 'goes on, and then is done'])('is kept with its line, and not as unsigned, when its bill makes way while the write %s', async how => {
    const key = await newDeviceKey()
    const [added, unsigned]: number[][] = [[], []]
    let answer: ((count: number) => void) | undefined
    const history: ShareHistory = {
      ...NO_HISTORY,
      put: () => (how === 'failed' ? Promise.resolve(0) : new Promise(resolve => (answer = resolve))),
      add: (_created, line) => void added!.push(line.seq),
      addUnsigned: (_created, _parties, line) => void unsigned!.push(line.seq),
    }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    const lines = Array.from({ length: 100 }, (_, at) => ({ seq: at + 1, id: mint(16), row: world.row, parts: [], micros: 0, started: NOW, ended: NOW, request: mint(32), reply: 0 }))
    world.state = changeLedger(world.state, world.ada.credentialId, () => ({ created: NOW, signed: null, lines }))
    const signed = await Promise.all(lines.slice(0, 2).map(line => signSlip(key, partiesOf(key.publicText), NOW, line, half, NOW)))
    const taken = world.requests.sign(world.ada, { signed })
    if (how === 'failed') await taken
    else await until(() => expect(answer).toBeDefined())
    const id = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(id)
    await until(() => expect(world.state.credentials[0]!.ledger).toMatchObject({ signed: null, lines: [{ seq: 1, id }] }))
    expect(unsigned).toEqual(lines.slice(2).map(({ seq }) => seq))
    answer?.(how === 'goes on, and then is done' ? 2 : 0)
    await taken
    expect(added).toEqual(how === 'goes on, and then is done' ? [] : [1, 2])
  })

  it('is kept with its line when its bill makes way before it is looked at, if it checks out', async () => {
    const key = await newDeviceKey()
    const [added, unsigned]: number[][] = [[], []]
    let answer: ((count: number) => void) | undefined
    const history: ShareHistory = {
      ...NO_HISTORY,
      put: () => new Promise(resolve => (answer = resolve)),
      add: (_created, line) => void added!.push(line.seq),
      addUnsigned: (_created, _parties, line) => void unsigned!.push(line.seq),
    }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    const lines = Array.from({ length: 100 }, (_, at) => ({ seq: at + 1, id: mint(16), row: world.row, parts: [], micros: 0, started: NOW, ended: NOW, request: mint(32), reply: 0 }))
    world.state = changeLedger(world.state, world.ada.credentialId, () => ({ created: NOW, signed: null, lines }))
    const [first, second, third, fourth] = await Promise.all(lines.slice(0, 4).map(line => signSlip(key, partiesOf(key.publicText), NOW, line, half, NOW)))
    const taken = world.requests.sign(world.ada, { signed: [first!] })
    await until(() => expect(answer).toBeDefined())
    // These wait for the write of the first. One is signed for something else, and one is not for the line that is here.
    const later = world.requests.sign(world.ada, { signed: [second!, { ...third!, tookMs: third!.tookMs + 1 }, { ...fourth!, line: third!.line }] })
    const id = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(id)
    await until(() => expect(unsigned).toHaveLength(98))
    expect(unsigned!.sort((a, b) => a - b)).toEqual(lines.slice(2).map(({ seq }) => seq))
    answer?.(1)
    await Promise.all([taken, later])
    await quiet()
    expect(added).toEqual([2])
    expect(world.state.credentials[0]!.ledger).toMatchObject({ signed: null, lines: [{ seq: 1, id }] })
  })

  it('is waited for when sharing ends, as long as the disk answers in time', async () => {
    const key = await newDeviceKey()
    const history: ShareHistory = { ...NO_HISTORY, put: async (_created, rows) => (await quiet(50), rows.length) }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    const signed = await repliesWithSlips(key, 2)
    void world.requests.sign(world.ada, { signed })
    await world.requests.dispose()
    expect(world.state.credentials[0]!.ledger).toMatchObject({ signed: { seq: 2 }, lines: [] })
  })

  it('is taken as far as the disk took the rows of its message', async () => {
    const key = await newDeviceKey()
    const history: ShareHistory = { ...NO_HISTORY, put: async () => 1 }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    await world.requests.sign(world.ada, { signed: await repliesWithSlips(key, 3) })
    expect(world.state.credentials[0]!.ledger).toMatchObject({ signed: { seq: 1 }, lines: [{ seq: 2 }, { seq: 3 }] })
  })

  it('holds no request and no reply while the disk does not answer, and is taken once it does, with those that came meanwhile', async () => {
    const key = await newDeviceKey()
    let answer!: () => void
    const disk = new Promise<void>(resolve => (answer = resolve))
    const writes: number[][] = []
    const history: ShareHistory = {
      ...NO_HISTORY,
      put: async (_created, rows) => {
        writes.push(rows.map(({ line }) => line.seq))
        await disk
        return rows.length
      },
    }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    const slips = await repliesWithSlips(key, 3)
    const ledger = () => world.state.credentials[0]!.ledger!
    for (const [index, signed] of [[3, slips.slice(0, 1)], [4, slips.slice(0, 2)], [5, slips]] as const) {
      const id = mint(16)
      const answered = await Promise.race([world.requests.start(world.ada, { id, request: ask(), signed }), quiet(1_000)])
      expect(answered, 'the request is served').toMatchObject({ ok: true })
      world.provider.calls[index]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
      await wholeOf(id)
      await until(() => expect(ledger().lines).toHaveLength(index + 1))
    }
    expect(ledger().signed).toBeNull()
    expect(writes).toEqual([[1]])
    answer()
    await until(() => expect(ledger()).toMatchObject({ signed: { seq: 3 }, lines: [{ seq: 4 }, { seq: 5 }, { seq: 6 }] }))
    expect(writes).toEqual([[1], [2, 3]])
  })

  it('for a line further on than any here leaves the lines that had no slip on the disk, as unsigned', async () => {
    const key = await newDeviceKey()
    const unsigned: { created: number; parties: BillParties; line: BillLine }[] = []
    const history: ShareHistory = { ...NO_HISTORY, addUnsigned: (created, parties, line) => void unsigned.push({ created, parties, line }) }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    await repliesWithSlips(key, 2)
    const { created, lines } = world.state.credentials[0]!.ledger!
    const parties = partiesOf(key.publicText)
    await world.requests.sign(world.ada, { signed: [await signSlip(key, parties, created, { ...lines[0]!, seq: 5 }, half, NOW)] })
    expect(world.state.credentials[0]).toMatchObject({ ledger: null, billLost: false })
    expect(unsigned).toEqual(lines.map(line => ({ created, parties, line })))
  })

  it('is held against what was counted of this person\u2019s request, also when another person gave theirs the same id', async () => {
    const [adaKey, bobKey] = [await newDeviceKey(), await newDeviceKey()]
    const kept: { place: string; note: SlipNote }[] = []
    let writes = false
    const history: ShareHistory = { ...NO_HISTORY, put: async (_created, rows) => (writes ? kept.push(...rows.map(({ slip, note }) => ({ place: slip.place, note }))) && rows.length : 0) }
    world = await setUp({ ada: { deviceKey: adaKey.publicText, knock: mint(16) }, history })
    world.state = { ...world.state, credentials: world.state.credentials.map(row => (row.id === world.bob.credentialId ? { ...row, deviceKey: bobKey.publicText, knock: mint(16) } : row)) }
    const id = mint(16)
    /** One reply to `caller` for the request named `id`, and the slip of a consumer that got all of it. */
    const slipOf = async (caller: Caller, key: typeof adaKey, content: string): Promise<Slip> => {
      const [index, from] = [world.provider.calls.length, world.parts.length]
      const messages = [{ role: 'user', content }]
      expect(await start(caller, { messages }, id)).toMatchObject({ ok: true })
      world.provider.calls[index]!.push([textDelta('Hello'), usageDelta(10, 1)], true)
      await until(() => expect(world.parts.slice(from).at(-1)?.done).toBe(true))
      const ledgerOf = () => world.state.credentials.find(row => row.id === caller.credentialId)!.ledger
      await until(() => expect(ledgerOf()?.lines.some(line => line.id === id)).toBe(true))
      const count = createReplyCount()
      for (const part of world.parts.slice(from)) for (const chunk of part.chunks) count.add(chunk)
      const trace = traceOf(1, requestNumbers(ask({ messages })), 0, count.numbers(true), WAY_DIRECT)
      return signSlip(key, partiesOf(key.publicText, caller), ledgerOf()!.created, ledgerOf()!.lines.find(line => line.id === id)!, { ...half, trace }, NOW)
    }
    const ofAda = await slipOf(world.ada, adaKey, 'Hello')
    const ofBob = await slipOf(world.bob, bobKey, 'Hello, and a good deal more than that')
    // One that could not be written is held against the same counts when it comes again.
    await world.requests.sign(world.ada, { signed: [ofAda] })
    writes = true
    await world.requests.sign(world.ada, { signed: [ofAda] })
    await world.requests.sign(world.bob, { signed: [ofBob] })
    expect(kept).toEqual([{ place: world.ada.credentialId, note: null }, { place: world.bob.credentialId, note: null }])
  })

  it('is a bill of the earlier form from an older app: the request is served all the same, and the bill by itself changes nothing', async () => {
    const id = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(id)
    const { created } = world.state.credentials[0]!.ledger!
    const earlier = { consumer: mint(65), sharer: world.fingerprint, place: world.ada.credentialId, space: world.state.invites[0]!.id, created, seq: 1, micros: 11, at: NOW, signature: mint(64) }
    await expect(world.requests.sign(world.ada, { signed: earlier })).rejects.toMatchObject({ code: 'bad_payload' })
    expect(await world.requests.start(world.ada, { id: mint(16), request: ask(), signed: earlier })).toMatchObject({ ok: true })
    expect(world.state.credentials[0]).toMatchObject({ billLost: false, ledger: { signed: null, lines: [{ seq: 1 }] } })
  })

  it('has its signature checked only when it could be taken, and the first that does not check out ends it', async () => {
    const key = await newDeviceKey()
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) } })
    for (const index of [0, 1, 2]) {
      const id = await started()
      world.provider.calls[index]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
      await wholeOf(id)
      await until(() => expect(world.state.credentials[0]!.ledger?.lines).toHaveLength(index + 1))
    }
    const { created, lines } = world.state.credentials[0]!.ledger!
    const parties = { consumer: key.publicText, sharer: world.fingerprint, place: world.ada.credentialId, space: world.state.invites[0]!.id }
    const half = { state: ACCEPTED, reason: 0, firstMs: 0, tookMs: 0, trace: NO_TRACE }
    const [first, second, third] = await Promise.all(lines.map(line => signSlip(key, parties, created, line, half, NOW))) as [Slip, Slip, Slip]
    const verify = vi.spyOn(crypto.subtle, 'verify')
    try {
      // Another bill's, and those that wait for the first.
      await world.requests.sign(world.ada, { signed: [{ ...first, created: created + 1 }, ...Array.from({ length: 50 }, () => third)] })
      expect(verify).toHaveBeenCalledTimes(0)
      await world.requests.sign(world.ada, { signed: Array.from({ length: 50 }, () => ({ ...first, signature: second.signature })) })
      expect(verify).toHaveBeenCalledTimes(1)
      expect(world.state.credentials[0]!.ledger).toMatchObject({ signed: null })
      await world.requests.sign(world.ada, { signed: [first, second, third] })
      expect(verify).toHaveBeenCalledTimes(4)
      expect(world.state.credentials[0]!.ledger).toMatchObject({ signed: { seq: 3 }, lines: [] })
    } finally {
      verify.mockRestore()
    }
  })

  it('for a line further on than any here makes way for a new bill while nothing hangs on it', async () => {
    const key = await newDeviceKey()
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) } })
    const id = await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(id)
    await until(() => expect(world.state.credentials[0]!.ledger?.lines).toHaveLength(1))
    const { created, lines } = world.state.credentials[0]!.ledger!
    const parties = { consumer: key.publicText, sharer: world.fingerprint, place: world.ada.credentialId, space: world.state.invites[0]!.id }
    const ahead = await signSlip(key, parties, created, { ...lines[0]!, seq: 5 }, { state: ACCEPTED, reason: 0, firstMs: 0, tookMs: 0, trace: NO_TRACE }, NOW)
    await world.requests.sign(world.ada, { signed: [ahead] })
    expect(world.state.credentials[0]).toMatchObject({ ledger: null, billLost: false })
  })
})

describe('whose a stream is', () => {
  it('is its connection\u2019s alone', async () => {
    const stream = await started()
    await world.requests.cancel(world.bob, { id: stream })
    world.requests.connectionEnded(world.bob.connectionId)
    await quiet(20)
    expect(world.provider.calls[0]!.cancelled).toBe(false)
    world.requests.connectionEnded(world.ada.connectionId)
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
  })

  it('has one reply for one id at a time', async () => {
    const id = await started()
    await expect(start(world.ada, {}, id)).rejects.toMatchObject({ code: 'bad_payload' })
    expect(refusal(await start(world.bob, {}, id))).toBeNull()
  })

  it('is not delivered any more once its connection ended, though it is over', async () => {
    world.behind = true
    await started()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await until(() => expect(world.rows).toHaveLength(1))
    world.requests.connectionEnded(world.ada.connectionId)
    world.behind = false
    await quiet(120)
    expect(world.parts).toEqual([])
    expect(world.rows[0]!.outcome).toBe('ok')
  })

  it('is not begun for a connection that takes no parts', async () => {
    world.deaf = true
    await expect(start()).rejects.toMatchObject({ code: 'bad_payload' })
    expect(world.provider.calls).toHaveLength(0)
  })

  it('stops reading the provider while nothing goes out', async () => {
    world = await setUp({ limits: { bufferBytes: 10 } })
    world.behind = true
    const id = await started()
    const [call] = world.provider.calls
    call!.push([textDelta('z'.repeat(20))])
    await quiet(20)
    call!.push([textDelta('later')], true)
    await quiet(20)
    expect(world.rows).toHaveLength(0)
    world.behind = false
    expect(await wholeOf(id)).toEqual([textDelta('z'.repeat(20)), textDelta('later')])
  })

  it('is of the place and not of one connection: the same computer cancels it over another', async () => {
    const stream = await started()
    await world.requests.cancel({ ...world.ada, connectionId: 'c-ada-2' }, { id: stream })
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
  })

  it('counts everything before turning off is done', async () => {
    await started()
    await started(world.bob)
    await world.requests.dispose()
    expect(world.rows.map(row => row.outcome)).toEqual(['aborted', 'aborted'])
    expect(refusal(await start())).toBe('busy')
  })
})

describe('a reply whose connection ended', () => {
  /** Ada's computer over another connection. */
  const again = (connectionId = 'c-ada-2'): Caller => ({ ...world.ada, connectionId })
  /** The id of a request that said it is taken up again. */
  const resuming = async (caller = world.ada): Promise<string> => {
    const id = mint(16)
    expect(await world.requests.start(caller, { id, request: ask(), resumes: true })).toMatchObject({ ok: true })
    return id
  }
  const sentTo = (connectionId: string, id: string): ModelShareReplyPart[] => (world.to.get(connectionId) ?? []).filter(part => part.id === id)

  it('goes on being read, and the rest goes to the connection that asks for it, counted once', async () => {
    const id = await resuming()
    const [call] = world.provider.calls
    call!.push([textDelta('one')])
    await until(() => expect(sentTo('c-ada', id)).toHaveLength(1))
    world.requests.connectionEnded('c-ada')
    expect(world.requests.isServing('c-ada')).toBe(false)
    call!.push([textDelta('two')])
    await quiet(30)
    expect(call!.cancelled).toBe(false)
    expect(partsOf(id)).toHaveLength(1)
    expect(await world.requests.resume(again(), { id, seq: 1 })).toEqual({ ok: true })
    expect(world.requests.isServing('c-ada-2')).toBe(true)
    await until(() => expect(sentTo('c-ada-2', id)).toMatchObject([{ seq: 1, chunks: [textDelta('two')], done: false }]))
    call!.push([textDelta('three'), usageDelta(1000, 500)], true)
    await until(() => expect(sentTo('c-ada-2', id).at(-1)).toMatchObject({ done: true }))
    expect(sentTo('c-ada-2', id).at(-1)).toHaveProperty('bill')
    expect(chunksOf(id)).toMatchObject([textDelta('one'), textDelta('two'), textDelta('three'), {}])
    expect(partsOf(id).map(({ seq }) => seq)).toEqual(partsOf(id).map((_part, index) => index))
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.rows[0]).toMatchObject({ outcome: 'ok', costMicros: 2000 })
    expect(world.state.credentials[0]!.ledger?.lines).toHaveLength(1)
    expect(world.requests.isServing('c-ada-2')).toBe(false)
  })

  it('sends again the parts that went out and are asked for', async () => {
    const id = await resuming()
    const [call] = world.provider.calls
    call!.push([textDelta('one')])
    await until(() => expect(sentTo('c-ada', id)).toHaveLength(1))
    call!.push([textDelta('two')])
    await until(() => expect(sentTo('c-ada', id)).toHaveLength(2))
    // Before anyone here knows that the first connection is gone.
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-ada-2', id)).toHaveLength(2))
    expect(sentTo('c-ada-2', id)).toEqual(sentTo('c-ada', id))
    call!.push([textDelta('three')])
    await until(() => expect(sentTo('c-ada-2', id)).toHaveLength(3))
    expect(sentTo('c-ada', id)).toHaveLength(2)
    // The connection it left may end: the reply is not there any more.
    world.requests.connectionEnded('c-ada')
    call!.push([usageDelta(10, 1)], true)
    await until(() => expect(sentTo('c-ada-2', id).at(-1)).toMatchObject({ seq: 3, done: true }))
  })

  it('has its end, with the bill as it is then, for one who did not get it', async () => {
    const id = await resuming()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await until(() => expect(sentTo('c-ada', id).at(-1)).toMatchObject({ done: true }))
    await until(() => expect(world.rows).toHaveLength(1))
    const last = sentTo('c-ada', id).length - 1
    world.requests.connectionEnded('c-ada')
    expect(await world.requests.resume(again(), { id, seq: last })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-ada-2', id)).toHaveLength(1))
    expect(sentTo('c-ada-2', id)[0]).toMatchObject({ seq: last, done: true, bill: { lines: [{ id }] } })
    expect(world.rows).toHaveLength(1)
    expect(world.state.credentials[0]!.ledger?.lines).toHaveLength(1)
  })

  it('is cancelled, and counted as that, when nobody asks for the rest in time', async () => {
    world = await setUp({ limits: { holdMs: 40 } })
    const id = await resuming()
    world.provider.calls[0]!.push([textDelta('y'.repeat(300))])
    await until(() => expect(partsOf(id)).toHaveLength(1))
    world.requests.connectionEnded('c-ada')
    await quiet(15)
    expect(world.provider.calls[0]!.cancelled).toBe(false)
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.rows[0]!.outcome).toBe('aborted')
    expect(await world.requests.resume(again(), { id, seq: 1 })).toEqual({ ok: false })
  })

  it('is kept no longer than that after its end went out', async () => {
    world = await setUp({ limits: { holdMs: 40 } })
    const id = await resuming()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(id)
    await quiet(80)
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: false })
    expect(world.rows).toHaveLength(1)
  })

  it('is cancelled at once when the request did not say that it is taken up again', async () => {
    const id = await started()
    world.requests.connectionEnded('c-ada')
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: false })
  })

  it('is given to nobody but the computer that asked, at its place', async () => {
    const id = await resuming()
    world.requests.connectionEnded('c-ada')
    // Security: another person, with the id of the request.
    expect(await world.requests.resume(world.bob, { id, seq: 0 })).toEqual({ ok: false })
    expect(await world.requests.resume(again(), { id: mint(16), seq: 0 })).toEqual({ ok: false })
    for (const odd of [null, { id }, { id, seq: -1 }, { id, seq: 0.5 }, { id, seq: 0, more: 1 }, { id: 'x', seq: 0 }]) {
      await expect(world.requests.resume(again(), odd)).rejects.toMatchObject({ code: 'bad_payload' })
    }
    // Security: another computer in the same place.
    const before = world.state
    world.state = { ...before, credentials: before.credentials.map(row => (row.id === world.ada.credentialId ? { ...row, deviceKey: world.bob.credentialId } : row)) }
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: false })
    world.state = { ...before, credentials: before.credentials.map(row => (row.id === world.ada.credentialId ? { ...row, status: 'revoked' as const, endedAt: NOW } : row)) }
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: false })
    world.state = before
    expect(world.provider.calls[0]!.cancelled).toBe(false)
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: true })
  })

  it('is cancelled at once for a computer whose access ended, also one that was kept', async () => {
    const revoked = (state: ShareState): ShareState =>
      ({ ...state, credentials: state.credentials.map(row => (row.id === world.ada.credentialId ? { ...row, status: 'revoked' as const, endedAt: NOW } : row)) })
    await resuming()
    world.state = revoked(world.state)
    world.requests.connectionEnded('c-ada')
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
    world = await setUp()
    await resuming()
    world.requests.connectionEnded('c-ada')
    await quiet(20)
    expect(world.provider.calls[0]!.cancelled).toBe(false)
    world.state = revoked(world.state)
    world.requests.peopleChanged()
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
  })

  it('is not cancelled by a computer that took the place of the one that asked', async () => {
    const id = await resuming()
    world.state = { ...world.state, credentials: world.state.credentials.map(row => (row.id === world.ada.credentialId ? { ...row, deviceKey: world.bob.credentialId } : row)) }
    await world.requests.cancel(again(), { id })
    await quiet(20)
    expect(world.provider.calls[0]!.cancelled).toBe(false)
  })

  it('is not served for somebody who asked for its rest before it was here, and was told that it is gone', async () => {
    const id = mint(16)
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: false })
    expect(await world.requests.start(world.ada, { id, request: ask(), resumes: true })).toMatchObject({ ok: true })
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
    // Another request is served as ever.
    await resuming()
    await quiet(20)
    expect(world.provider.calls[1]!.cancelled).toBe(false)
  })

  it('is kept no longer for being asked for again and again once its end went out', async () => {
    world = await setUp({ limits: { holdMs: 40 } })
    const id = await resuming()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(id)
    let given = true
    for (const started = Date.now(); given && Date.now() - started < 2000; await quiet(20)) {
      given = (await world.requests.resume(again(), { id, seq: 0 })).ok
    }
    expect(given).toBe(false)
  })

  it('goes out again whole when that takes longer than it is kept', async () => {
    world = await setUp({ limits: { holdMs: 200 } })
    const id = await resuming()
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(id)
    const count = partsOf(id).length
    await quiet(120)
    world.behind = true
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: true })
    // Past the end of the first time.
    await quiet(120)
    world.behind = false
    await until(() => expect(sentTo('c-ada-2', id)).toHaveLength(count))
    expect(sentTo('c-ada-2', id).at(-1)).toMatchObject({ done: true })
  })

  it('goes through the relay in few parts, whatever it was cut into for a direct connection', async () => {
    const id = await resuming()
    const [call] = world.provider.calls
    for (const [index, word] of ['one', 'two', 'three'].entries()) {
      call!.push([textDelta(word)])
      await until(() => expect(partsOf(id)).toHaveLength(index + 1))
    }
    world.requests.connectionEnded('c-ada')
    world.relays.add('c-ada-2')
    expect(await world.requests.resume(again(), { id, seq: 1 })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-ada-2', id)).toMatchObject([{ seq: 1, chunks: [textDelta('two'), textDelta('three')], done: false }]))
    call!.push([usageDelta(10, 1)], true)
    await until(() => expect(sentTo('c-ada-2', id).at(-1)).toMatchObject({ seq: 2, done: true }))
    // What went out there has the same number and content again.
    expect(await world.requests.resume(again(), { id, seq: 1 })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-ada-2', id)).toHaveLength(4))
    expect(sentTo('c-ada-2', id).slice(2)).toMatchObject(sentTo('c-ada-2', id).slice(0, 2).map(({ seq, chunks }) => ({ seq, chunks })))
    expect(await world.requests.resume(again('c-ada-3'), { id, seq: 0 })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-ada-3', id).at(-1)).toMatchObject({ seq: 2, done: true }))
  })

  it('keeps the numbers of parts that went to a direct connection which took it up', async () => {
    const id = await resuming()
    const [call] = world.provider.calls
    for (const [index, word] of ['one', 'two', 'three'].entries()) {
      call!.push([textDelta(word)])
      await until(() => expect(partsOf(id)).toHaveLength(index + 1))
    }
    expect(await world.requests.resume(again(), { id, seq: 1 })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-ada-2', id)).toHaveLength(2))
    world.relays.add('c-ada-3')
    expect(await world.requests.resume(again('c-ada-3'), { id, seq: 1 })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-ada-3', id)).toEqual(sentTo('c-ada-2', id)))
  })

  it('is kept when it began first and ended last', async () => {
    world = await setUp({ limits: { perPerson: 2 } })
    const long = await resuming()
    for (let index = 1; index < 4; index += 1) {
      const short = await resuming()
      world.provider.calls[index]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
      await wholeOf(short)
      await until(() => expect(world.rows).toHaveLength(index))
    }
    world.provider.calls[0]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
    await wholeOf(long)
    world.requests.connectionEnded('c-ada')
    expect(await world.requests.resume(again(), { id: long, seq: 0 })).toEqual({ ok: true })
  })

  it('is not served for somebody who cancelled it before it was here', async () => {
    const id = mint(16)
    await expect(world.requests.cancel(again(), { id: 'x'.repeat(1000) })).rejects.toMatchObject({ code: 'bad_payload' })
    await world.requests.cancel(again(), { id })
    expect(await world.requests.start(world.ada, { id, request: ask(), resumes: true })).toMatchObject({ ok: true })
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
  })

  it('is over when its rest is asked for too often', async () => {
    world = await setUp({ limits: { resumesPerReply: 2 } })
    const id = await resuming()
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: true })
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: true })
    expect(await world.requests.resume(again(), { id, seq: 0 })).toEqual({ ok: false })
    await until(() => expect(world.provider.calls[0]!.cancelled).toBe(true))
  })

  it('is over when what is asked for is kept no more, or was never made', async () => {
    world = await setUp({ limits: { keptBytes: 10 } })
    const id = await resuming()
    const [call] = world.provider.calls
    for (const [index, word] of ['one', 'two', 'three'].entries()) {
      call!.push([textDelta(word.repeat(10))])
      await until(() => expect(partsOf(id)).toHaveLength(index + 1))
    }
    // The last part is kept whatever its size.
    expect(await world.requests.resume(again(), { id, seq: 2 })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-ada-2', id)).toMatchObject([{ seq: 2 }]))
    expect(await world.requests.resume(again('c-ada-3'), { id, seq: 1 })).toEqual({ ok: false })
    await until(() => expect(call!.cancelled).toBe(true))
    const other = await resuming(world.bob)
    expect(await world.requests.resume({ ...world.bob, connectionId: 'c-bob-2' }, { id: other, seq: 1 })).toEqual({ ok: false })
    await until(() => expect(world.provider.calls[1]!.cancelled).toBe(true))
  })

  it('loses its first parts when all replies together are too many bytes, the oldest first, and never what is still to go out', async () => {
    // Room for three of the five parts.
    world = await setUp({ limits: { keptBytesInAll: 3.5 * JSON.stringify([textDelta('x'.repeat(30))]).length } })
    const first = await resuming()
    const second = await resuming(world.bob)
    const [one, two] = world.provider.calls
    for (let index = 0; index < 3; index += 1) {
      one!.push([textDelta('x'.repeat(30))])
      await until(() => expect(partsOf(first)).toHaveLength(index + 1))
    }
    for (let index = 0; index < 2; index += 1) {
      two!.push([textDelta('y'.repeat(30))])
      await until(() => expect(partsOf(second)).toHaveLength(index + 1))
    }
    expect(await world.requests.resume({ ...world.bob, connectionId: 'c-bob-2' }, { id: second, seq: 0 })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-bob-2', second)).toHaveLength(2))
    expect(await world.requests.resume(again(), { id: first, seq: 2 })).toEqual({ ok: true })
    expect(await world.requests.resume(again('c-ada-3'), { id: first, seq: 0 })).toEqual({ ok: false })
  })

  it('gives back what it held, and the place among the requests that run, when nobody takes it up', async () => {
    world = await setUp({ limits: { holdMs: 40, perPerson: 1 }, ada: { start: 60_000, budget: 'ada' } })
    world.state = withNewBudget({
      ...world.state,
      invites: world.state.invites.map(invite => ({ ...invite, rules: { ...invite.rules!, balance: { ...invite.rules!.balance, period: 'none' as const } } })),
    }, 'ada')
    await resuming()
    expect(world.state.budgets.ada!.held).toBeGreaterThan(0)
    world.requests.connectionEnded('c-ada')
    await until(() => expect(world.rows).toHaveLength(1))
    expect(world.spots.size).toBe(0)
    expect(world.state.budgets.ada!.held).toBe(0)
    expect(world.state.credentials[0]!.ledger?.lines).toHaveLength(1)
    await resuming()
  })

  it('is counted and on the bill when sharing ends while it is kept', async () => {
    const id = await resuming()
    world.provider.calls[0]!.push([textDelta('Hi')])
    await until(() => expect(partsOf(id)).toHaveLength(1))
    world.requests.connectionEnded('c-ada')
    await world.requests.dispose()
    expect(world.provider.calls[0]!.cancelled).toBe(true)
    expect(world.rows).toHaveLength(1)
    expect(world.state.credentials[0]!.ledger?.lines).toMatchObject([{ id }])
    expect(await world.requests.resume(again(), { id, seq: 1 })).toEqual({ ok: false })
  })

  it('has one line on the new bill, and its slip, when its bill makes way while it is kept', async () => {
    const key = await newDeviceKey()
    const unsigned: number[] = []
    const put: number[] = []
    const history: ShareHistory = {
      ...NO_HISTORY,
      put: async (_created, rows) => (put.push(...rows.map(({ line }) => line.seq)), rows.length),
      addUnsigned: (_created, _parties, line) => void unsigned.push(line.seq),
    }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    const id = await resuming()
    world.provider.calls[0]!.push([textDelta('one')])
    await until(() => expect(sentTo('c-ada', id)).toHaveLength(1))
    world.requests.connectionEnded('c-ada')
    const lines = Array.from({ length: 100 }, (_, at) => ({ seq: at + 1, id: mint(16), row: world.row, parts: [], micros: 0, started: NOW, ended: NOW, request: mint(32), reply: 0 }))
    world.state = changeLedger(world.state, world.ada.credentialId, () => ({ created: NOW, signed: null, lines }))
    world.provider.calls[0]!.push([usageDelta(10, 1)], true)
    await until(() => expect(world.state.credentials[0]!.ledger?.lines).toMatchObject([{ seq: 1, id }]))
    expect(unsigned).toHaveLength(100)
    expect(await world.requests.resume(again(), { id, seq: 1 })).toEqual({ ok: true })
    await until(() => expect(sentTo('c-ada-2', id).at(-1)).toMatchObject({ done: true, bill: { signed: null, lines: [{ seq: 1, id }] } }))
    const { created, lines: [line] } = world.state.credentials[0]!.ledger!
    const parties = { consumer: key.publicText, sharer: world.fingerprint, place: world.ada.credentialId, space: world.state.invites[0]!.id }
    const slip = await signSlip(key, parties, created, line!, { state: ACCEPTED, reason: 0, firstMs: 1, tookMs: 2, trace: NO_TRACE }, NOW)
    await world.requests.sign(again(), { signed: [slip] })
    await world.requests.sign(again(), { signed: [slip] })
    expect(put).toEqual([1])
    expect(world.rows).toHaveLength(1)
  })

  it('keeps the ends of only so many replies of one person', async () => {
    world = await setUp({ limits: { perPerson: 2 } })
    const ids: string[] = []
    for (let index = 0; index < 3; index += 1) {
      ids.push(await resuming())
      world.provider.calls[index]!.push([textDelta('Hi'), usageDelta(10, 1)], true)
      await wholeOf(ids[index]!)
      await until(() => expect(world.rows).toHaveLength(index + 1))
    }
    expect(await world.requests.resume(again(), { id: ids[0], seq: 0 })).toEqual({ ok: false })
    expect(await world.requests.resume(again(), { id: ids[2], seq: 0 })).toEqual({ ok: true })
  })

  it('is stated on the bill with the way its request came, whichever way the rest went', async () => {
    const key = await newDeviceKey()
    const kept: SlipNote[] = []
    const history: ShareHistory = { ...NO_HISTORY, put: async (_created, rows) => (kept.push(...rows.map(({ note }) => note)), rows.length) }
    world = await setUp({ ada: { deviceKey: key.publicText, knock: mint(16) }, history })
    world.relays.add('c-ada-2')
    const id = await resuming()
    const [call] = world.provider.calls
    call!.push([textDelta('one')])
    await until(() => expect(sentTo('c-ada', id)).toHaveLength(1))
    world.requests.connectionEnded('c-ada')
    expect(await world.requests.resume(again(), { id, seq: 1 })).toEqual({ ok: true })
    call!.push([textDelta('two'), usageDelta(10, 1)], true)
    await until(() => expect(sentTo('c-ada-2', id).at(-1)).toMatchObject({ done: true }))
    await until(() => expect(world.state.credentials[0]!.ledger?.lines).toHaveLength(1))
    const { created, lines } = world.state.credentials[0]!.ledger!
    const count = createReplyCount()
    for (const chunk of chunksOf(id)) count.add(chunk)
    const trace = traceOf(1, requestNumbers(ask()), 0, count.numbers(true), WAY_DIRECT)
    const parties = { consumer: key.publicText, sharer: world.fingerprint, place: world.ada.credentialId, space: world.state.invites[0]!.id }
    await world.requests.sign(again(), { signed: [await signSlip(key, parties, created, lines[0]!, { state: ACCEPTED, reason: 0, firstMs: 1, tookMs: 2, trace }, NOW)] })
    expect(world.state.credentials[0]!.ledger).toMatchObject({ signed: { seq: 1 }, lines: [] })
    expect(kept).toEqual([null])
  })
})
