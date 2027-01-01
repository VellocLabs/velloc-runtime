import { beforeEach, describe, expect, it } from 'vitest'

import { LinkError } from '../../../browser/modelShare/consumer/relayDial'
import { createSharedSource, type SharedSourcePorts } from '../../../browser/modelShare/consumer/sharedSource'
import type { LiveConnection, ReplyTaker } from '../../../browser/modelShare/consumer/sharerConnection'
import { createRequestBases } from '../../../browser/modelShare/delta/requestBases'
import { RuntimeRequestError } from '../../../browser/runtimeClient/RuntimeConnection'
import type { DriverStreamEvent } from '../../../models/drivers/driverTypes'
import { sharedFailureOf } from '../../../utils/sharedProviderFailure'
import { quiet, until } from '../channel/harness'
import { mint, textDelta } from '../sharer/fixtures'

const ROW = mint(16)
const END = { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
type Call = { action: string; payload: unknown; mayWait: boolean }
type Fake = LiveConnection & { calls: Call[]; taker: ReplyTaker | null; part(seq: number, chunks: unknown[], done?: boolean): void }

/** A connection whose sharer answers as `answers` says; an action that is not in it is answered with nothing for ever. */
const link = (answers: Record<string, () => Promise<unknown>>, more: Partial<LiveConnection> = {}): Fake => {
  const made: Fake = {
    way: 'relay',
    calls: [],
    taker: null,
    part: (seq, chunks, done = false) => made.taker?.part({ seq, chunks, done }),
    request(action, payload, { mayWait = false }) {
      made.calls.push({ action, payload, mayWait })
      return answers[action]?.() ?? new Promise(() => undefined)
    },
    onReply(_id, taker) {
      made.taker = taker
      return () => { made.taker = null }
    },
    ping: async () => true,
    ensureAlive: async () => undefined,
    offer: new Promise(() => undefined),
    failureOf: error => (error instanceof LinkError ? error.failure : 'sharer_offline'),
    ...more,
  }
  return made
}
const ok = async (): Promise<unknown> => ({ ok: true })
const lost = (): LinkError => new LinkError('sharer_offline')

/** What each use of the connection gets, in turn: a connection, or that none is reached. The last one stays. */
let links: (Fake | null)[]
let uses: number[]
let events: DriverStreamEvent[]
let stop: AbortController
let heldMs: number
let isRemoved: boolean
let isClosed: boolean

const run = (resumeAgainMs = 1): Promise<void> => {
  const began = Date.now()
  const ports = {
    record: () => (isRemoved ? null : { credentialId: mint(16), offer: { resumeSeconds: 60, models: [] } }),
    nameOf: () => 'Sam',
    connection: () => isClosed ? (() => { throw lost() })() : ({
      heldMs: () => heldMs,
      async use(task: (live: LiveConnection, fresh: boolean) => Promise<unknown>) {
        const next = links[Math.min(uses.length, links.length - 1)]!
        uses.push(Date.now() - began)
        if (!next) throw lost()
        return task(next, uses.length === 1)
      },
    }),
    bases: createRequestBases(),
    bills: {
      begin: () => ({ id: mint(16), sent: () => undefined, got: () => undefined, over: () => undefined, refused: () => undefined }),
      toSend: async () => undefined,
      take: async () => undefined,
      isDisputed: () => false,
    },
    ended: () => undefined,
    resumeAgainMs,
  } as unknown as SharedSourcePorts
  return createSharedSource(ports).run({ providerId: 'p', model: ROW, messages: [{ role: 'user', content: 'Hello' }] }, ROW, {
    signal: stop.signal, checkOutgoing: () => undefined, answered: () => undefined, push: more => void events.push(...more),
  })
}
const text = (): string => events.filter(event => event.type === 'text_delta').map(event => (event as { text: string }).text).join('')
const failure = (): string | undefined => {
  const last = events.at(-1)
  return last?.type === 'error' ? sharedFailureOf(last.message)?.kind : undefined
}

beforeEach(() => {
  uses = []
  events = []
  stop = new AbortController()
  heldMs = 0
  isRemoved = false
  isClosed = false
})

/** Half a reply over `first`, whose connection then ends. */
const half = async (first: Fake): Promise<void> => {
  await until(() => expect(first.taker).not.toBeNull())
  first.part(0, [textDelta('Half')])
  await until(() => expect(text()).toBe('Half'))
  first.taker!.ended('sharer_offline')
}

describe('asking for the rest of a reply', () => {
  it('asks first whether a connection that was there is alive, and sends nothing over a dead one', async () => {
    const first = link({ streamStart: ok })
    const dead = link({}, { ensureAlive: async () => { throw lost() } })
    const next = link({ streamResume: ok })
    links = [first, dead, next]
    const ended = run()
    await half(first)
    await until(() => expect(next.calls).toHaveLength(1))
    expect(dead.calls).toEqual([])
    // It ends no connection that other conversations use, however long the answer takes.
    expect(next.calls[0]).toMatchObject({ action: 'streamResume', payload: { seq: 1 }, mayWait: true })
    await quiet(5)
    next.part(1, [textDelta(' and half'), END], true)
    await ended
    expect(text()).toBe('Half and half')
    expect(events.at(-1)?.type).toBe('finish')
  })

  it('has its end when that came while the question had no answer yet', async () => {
    const first = link({ streamStart: ok })
    let refuse: (error: unknown) => void = () => undefined
    const next = link({ streamResume: () => new Promise((_resolve, reject) => { refuse = reject }) })
    links = [first, next]
    const ended = run()
    await half(first)
    await until(() => expect(next.calls).toHaveLength(1))
    next.part(1, [textDelta(' and half'), END], true)
    refuse(lost())
    await ended
    expect(text()).toBe('Half and half')
    expect(events.at(-1)?.type).toBe('finish')
    expect(uses).toHaveLength(2)
  })

  it('tries five times, each after twice the wait of the one before, when nobody is reached', async () => {
    const first = link({ streamStart: ok })
    links = [first, null]
    const ended = run(20)
    await half(first)
    await ended
    expect(failure()).toBe('sharer_offline')
    expect(uses).toHaveLength(6)
    // 20, 40, 80 and 160 ms; a timer may be a little early.
    expect(uses[5]! - uses[1]!).toBeGreaterThanOrEqual(290)
  })

  it('waits until the relay may be dialled again, and gives up at once when that is too late', async () => {
    const first = link({ streamStart: ok })
    const next = link({ streamResume: ok })
    links = [first, null, next]
    heldMs = 80
    const ended = run()
    await half(first)
    await until(() => expect(next.calls).toHaveLength(1))
    expect(uses[2]! - uses[1]!).toBeGreaterThanOrEqual(75)
    heldMs = 61_000
    links = [first, null, next, null]
    next.taker!.ended('sharer_offline')
    await ended
    expect(failure()).toBe('sharer_offline')
    expect(uses).toHaveLength(4)
  })

  it('tries no more once the share is removed', async () => {
    const first = link({ streamStart: ok })
    links = [first, null]
    const ended = run()
    await until(() => expect(first.taker).not.toBeNull())
    isRemoved = true
    first.taker!.ended('sharer_offline')
    await ended
    expect(uses).toHaveLength(1)
  })

  it('ends as any other when there are no connections any more', async () => {
    const first = link({ streamStart: ok })
    links = [first]
    const ended = run()
    await until(() => expect(first.taker).not.toBeNull())
    isClosed = true
    first.taker!.ended('sharer_offline')
    await ended
    expect(failure()).toBe('sharer_offline')
  })

  it('is asked of a sharer that does not know it without it, and its reply is over with the connection', async () => {
    let starts = 0
    const first = link({ streamStart: async () => {
      starts += 1
      if (starts === 1) throw new RuntimeRequestError({ code: 'bad_payload', message: 'no', retryable: false }, 'modelShare.streamStart')
      return { ok: true }
    } })
    links = [first]
    const ended = run()
    await until(() => expect(first.calls).toHaveLength(2))
    expect(first.calls.map(({ payload }) => (payload as { resumes?: true }).resumes)).toEqual([true, undefined])
    await half(first)
    await ended
    expect(failure()).toBe('sharer_offline')
    expect(uses).toHaveLength(1)
  })

  it('goes on over eight connections at most, and has the sharer stop then', async () => {
    const all = Array.from({ length: 9 }, (_, at) => link({ streamStart: ok, streamResume: ok, streamCancel: ok }, { way: at % 2 ? 'direct' : 'relay' }))
    const last = link({ streamCancel: ok })
    links = [...all, last]
    const ended = run()
    for (const [at, one] of all.entries()) {
      await until(() => expect(one.taker).not.toBeNull())
      await quiet(5)
      one.part(at, [textDelta(`${at}`)])
      await until(() => expect(text()).toHaveLength(at + 1))
      one.taker!.ended('sharer_offline')
    }
    await ended
    expect(text()).toBe('012345678')
    expect(failure()).toBe('sharer_offline')
    await until(() => expect(last.calls.map(({ action }) => action)).toEqual(['streamCancel']))
  })

  it('has the sharer stop over another connection when it is cancelled and its own is dead', async () => {
    const first = link({ streamStart: ok, streamCancel: async () => { throw lost() } })
    const dead = link({}, { ensureAlive: async () => { throw lost() } })
    const next = link({ streamCancel: ok })
    links = [first, dead, next]
    const ended = run()
    await until(() => expect(first.taker).not.toBeNull())
    first.part(0, [textDelta('Half')])
    await until(() => expect(text()).toBe('Half'))
    stop.abort()
    await ended
    await until(() => expect(next.calls.map(({ action }) => action)).toEqual(['streamCancel']))
    expect(dead.calls).toEqual([])
  })
})
