import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DriverStreamEvent } from '../../../models/drivers/driverTypes'
import { ACCEPTED, NO_TRACE, REFUSED, ROUTED_PARTS_MAX, ROUTED_RATE_MAX, partsMicros, type BillLine, type BillStatement, type Slip, type SlipHalf } from '../../../browser/modelShare/bill/bill'
import type { ShareHistory, SlipNote } from '../../../browser/modelShare/bill/history'
import { lineHash } from '../../../browser/modelShare/bill/lines'
import { costMicros } from '../../../browser/modelShare/bill/price'
import { createBillKeeper } from '../../../browser/modelShare/consumer/billKeeper'
import { NEW_BOOK, acceptDisputed, readBook, takeStatement, withAsked, withMost, type BillBook, type Seen, type SeenCall } from '../../../browser/modelShare/consumer/billBook'
import { changeLedger, type ShareLedger } from '../../../browser/modelShare/sharer/ledger'
import { replaceDevice } from '../../../browser/modelShare/sharer/people'
import { agreedPrices } from '../../../browser/modelShare/consumer/sharedProviders'
import { viewOf } from '../../../browser/modelShare/consumer/sharedProvidersState'
import { sharedFailureOf } from '../../../utils/sharedProviderFailure'
import type { Link } from '../channel/harness'
import { quiet, until } from '../channel/harness'
import { mint, textDelta, usageDelta } from '../sharer/fixtures'
import { MODEL_ROW, addShared, consumerRig, sharerRig, type ConsumerRig, type SharerRig } from './rig'

const TIMES = { openMs: 1000, pairMs: 1000, replyMs: 1000 }
/** A twentieth of a day at three dollars: in input tokens of the model, whose price is a dollar a million. */
const RANGE = 150_000

let sharer: SharerRig
let consumer: ConsumerRig
let id: string
type Kept = { created: number; line: BillLine; slip: Slip; note: SlipNote }
/** What each side kept of the lines with their slips. */
let kept: { sharer: Kept[]; consumer: Kept[] }
/** The lines the sharer kept as given up without a slip. */
let unsigned: BillLine[]
const keeping = (rows: Kept[], givenUp: BillLine[] = []): ShareHistory => ({
  add: (created, line, slip, note = null) => void rows.push({ created, line, slip, note }),
  put: async (created, added) => (rows.push(...added.map(row => ({ created, ...row }))), added.length),
  addUnsigned: (_created, _parties, line) => void givenUp.push(line),
  settled: async () => undefined,
  close: async () => undefined,
})

const meet = async (enforceBills = true, model: Parameters<typeof sharerRig>[3] = {}): Promise<void> => {
  kept = { sharer: [], consumer: [] }
  unsigned = []
  // A reply whose connection ends is over, which leaves its line without a slip.
  sharer = await sharerRig({ holdMs: 0 }, undefined, enforceBills, model, { history: keeping(kept.sharer, unsigned) })
  consumer = await consumerRig(sharer, { timeouts: TIMES, enforceBills, history: keeping(kept.consumer) })
  // Not signed in, so three dollars of the six are theirs.
  id = await addShared(sharer, consumer, { dailyAllowance: 60_000 })
}
/** The slips that go back by themselves do not arrive. */
const loseSignatures = (): void => {
  const { registry } = sharer.hub
  const resolve = registry.resolve.bind(registry)
  vi.spyOn(registry, 'resolve').mockImplementation((cap, act) => {
    const entry = resolve(cap, act)
    return entry && act === 'sign' ? { ...entry, handle: async () => null } : entry
  })
}
// What has no slip yet is what most of this is about.
beforeEach(async () => {
  await meet()
  loseSignatures()
})
afterEach(async () => {
  vi.restoreAllMocks()
  consumer.service.dispose()
  await sharer.dispose()
})

type Run = { events: DriverStreamEvent[]; ended: Promise<void>; abort: AbortController }
const ask = (content = 'Hello', requestContext?: { sessionId?: string; agentId?: string; purpose: 'turn'; querySource: string }, systemPrompt?: string[]): Run => {
  const abort = new AbortController()
  const run: Run = { events: [], abort, ended: Promise.resolve() }
  run.ended = consumer.service.source.run({ providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content }], ...(systemPrompt ? { systemPrompt } : {}), ...(requestContext ? { requestContext } : {}) }, MODEL_ROW, {
    signal: abort.signal, checkOutgoing: () => undefined, answered: () => undefined, push: events => void run.events.push(...events),
  })
  return run
}
const call = async (index: number) => {
  await until(() => expect(sharer.provider.calls.length).toBeGreaterThan(index))
  return sharer.provider.calls[index]!
}
/** Long enough for `input` tokens to be believed. */
const long = (tokens: number): string => 'word '.repeat(tokens)
const failureOf = (run: Run) => {
  const last = run.events.at(-1)
  return last?.type === 'error' ? sharedFailureOf(last.message)?.kind : undefined
}
const book = () => consumer.store.get(id)!.bills
const ledger = (): ShareLedger | null => sharer.store.state.credentials[0]!.ledger
const exchange = async (input = 10, content = 'Hello', stop = 'end_turn'): Promise<Run> => {
  const index = sharer.provider.calls.length
  const before = book().asked.length
  const run = ask(content)
  const end = { ...usageDelta(input, 2), delta: { stop_reason: stop } }
  ;(await call(index)).push([textDelta('Hi'), end], true)
  await run.ended
  await until(() => expect(book().asked.length).toBeLessThanOrEqual(before))
  return run
}
/** One reply that comes whole, whatever becomes of its bill. */
const askOnce = async (input: number): Promise<Run> => {
  const index = sharer.provider.calls.length
  const run = ask()
  ;(await call(index)).push([textDelta('Hi'), usageDelta(input, 2)], true)
  await run.ended
  return run
}
/** Changes what the sharer's side says of the open lines, as a modified one would. */
const forge = (change: (ledger: ShareLedger) => ShareLedger): Promise<void> =>
  sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, own => own && change(own)))
const requestsOn = (link: Link): { count: number } => {
  const seen = { count: 0 }
  const pass = link.tamper ?? ((_from, message) => [message])
  link.tamper = (from, message, at) => {
    if (from === 'consumer') seen.count += 1
    return pass(from, message, at)
  }
  return seen
}

describe('the slip for a line', () => {
  it('goes back at once, in one message, and nothing follows', async () => {
    vi.restoreAllMocks()
    await exchange()
    await until(() => expect(ledger()).toMatchObject({ signed: { seq: 1, state: ACCEPTED }, lines: [] }))
    const seen = requestsOn(sharer.relay.links.at(-1)!)
    await exchange()
    await until(() => expect(ledger()).toMatchObject({ signed: { seq: 2, state: ACCEPTED }, lines: [] }))
    await quiet(100)
    // The request and the slip.
    expect(seen.count).toBe(2)
  })

  it.each([null, -10_000])('accepts a reply that cost more than the person had, down to a floor of %s', async floor => {
    vi.restoreAllMocks()
    await sharer.hub.change(state => ({
      ok: true,
      value: null,
      state: {
        ...state,
        invites: state.invites.map(invite => (invite.rules ? { ...invite, start: 0, rules: { ...invite.rules, balance: { ...invite.rules.balance, floor } } } : invite)),
        credentials: state.credentials.map(credential => ({ ...credential, start: 0 })),
      },
    }))
    // All of nothing is used, and there is still room.
    await until(() => expect(consumer.store.get(id)).toMatchObject({ status: 'online', offer: { balance: { start: 0, floor, usedPercent: 100, usedUp: false } } }))
    await exchange()
    await until(() => expect(ledger()).toMatchObject({ signed: { seq: 1, state: ACCEPTED }, lines: [] }))
    expect(book()).toMatchObject({ dispute: null, refused: 0 })
  })

  it('accepts a reply that the allowance had room for when it was asked for, and has none for by its end', async () => {
    const run = ask(long(6_000))
    const upstream = await call(0)
    // From here on, less than this reply costs.
    await sharer.hub.change(state => ({
      ok: true,
      value: null,
      state: {
        ...state,
        invites: state.invites.map(invite => (invite.rules ? { ...invite, start: 10 } : invite)),
        credentials: state.credentials.map(credential => ({ ...credential, start: 10 })),
      },
    }))
    await until(() => expect(consumer.store.get(id)!.offer!.balance.start).toBeLessThanOrEqual(10))
    upstream.push([textDelta('Hi'), usageDelta(6_000, 2)], true)
    await run.ended
    await until(() => expect(book()).toMatchObject({ asked: [], seq: 1, micros: 6_004, refused: 0, dispute: null }))
  })

  it('goes with the next request when it was lost, and is kept until the sharer shows that it has it', async () => {
    await exchange()
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1, micros: 14 }] })
    expect(book()).toMatchObject({ seq: 1, micros: 14, slips: [{ seq: 1 }] })
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 1 }, lines: [{ seq: 2 }] })
    expect(book()).toMatchObject({ seq: 2, micros: 28, slips: [{ seq: 2 }] })
  })

  it('is asked for when too much is open, and the request then goes on by itself', async () => {
    const lost = ask(long(RANGE))
    ;(await call(0)).push([textDelta('Half')])
    await until(() => expect(lost.events.length).toBeGreaterThan(0))
    sharer.relay.links.at(-1)!.cut()
    await lost.ended
    await until(() => expect(ledger()?.lines[0]?.micros).toBeGreaterThan(RANGE))
    const run = await exchange()
    expect(run.events.at(-1)?.type).toBe('finish')
    expect(ledger()).toMatchObject({ signed: { seq: 1 }, lines: [{ seq: 2 }] })
    expect(sharer.provider.calls).toHaveLength(2)
  })
})

describe('a reply that did not end well', () => {
  it('is billed for what was used until it was cancelled', async () => {
    const run = ask()
    const upstream = await call(0)
    upstream.push([textDelta('Half of it')])
    await until(() => expect(run.events.length).toBeGreaterThan(0))
    run.abort.abort()
    await run.ended
    await until(() => expect(book()).toMatchObject({ asked: [], dispute: null, seq: 1 }))
    expect(book().micros).toBe(ledger()!.lines[0]!.micros)
    // Nothing says that it came to its end.
    expect(book().slips[0]!.trace.n[31]).toBe(0)
  })

  it('is billed with the next reply when the connection broke', async () => {
    const run = ask()
    const upstream = await call(0)
    upstream.push([textDelta('Half')])
    await until(() => expect(run.events.length).toBeGreaterThan(0))
    sharer.relay.links.at(-1)!.cut()
    await run.ended
    await until(() => expect(ledger()?.lines).toHaveLength(1))
    expect(book().seq).toBe(0)
    await exchange()
    expect(book()).toMatchObject({ asked: [], dispute: null, seq: 2 })
  })
})

describe('someone who does not sign', () => {
  it('gets nothing more once the open amount is over the range', async () => {
    await exchange(RANGE + 1, long(RANGE))
    const calls = sharer.provider.calls.length
    const save = consumer.store.update.bind(consumer.store)
    consumer.store.update = (row, patch) => save(row, patch.bills ? { ...patch, bills: { ...NEW_BOOK, asked: patch.bills.asked } } : patch)
    await save(id, { bills: NEW_BOOK })
    const run = ask()
    await run.ended
    expect(failureOf(run)).toBe('busy')
    expect(sharer.provider.calls).toHaveLength(calls)
  })
})

it('a small budget leaves as much unsigned as one of a dollar, on both sides', async () => {
  consumer.service.dispose()
  await sharer.dispose()
  kept = { sharer: [], consumer: [] }
  sharer = await sharerRig({}, undefined, true, {}, { history: keeping(kept.sharer) })
  consumer = await consumerRig(sharer, { timeouts: TIMES, enforceBills: true, history: keeping(kept.consumer) })
  // Half of it is theirs: ten cents, of which a twentieth is less than the second reply costs.
  id = await addShared(sharer, consumer, { dailyAllowance: 2_000, period: 'none' })
  loseSignatures()
  await exchange()
  await exchange(6_000, long(6_000))
  // The slip for the first reply is what shows, later, that the record after it is gone.
  expect(ledger()).toMatchObject({ signed: { seq: 1 }, lines: [{ seq: 2, micros: 6_004 }] })
  await consumer.store.update(id, { bills: NEW_BOOK })
  const run = await exchange()
  expect(run.events.at(-1)?.type).toBe('finish')
  expect(book()).toMatchObject({ dispute: null, seq: 3 })
})

describe('a sharer who states too much', () => {
  /** More tokens than the 100 KB asked have bytes, and still below what may be used unsigned. */
  const STATED = 120_000
  const inflated = (own: ShareLedger): ShareLedger => ({
    ...own,
    lines: own.lines.map(line => {
      const parts = line.parts.map(({ price, tokens }) => ({ price, tokens: { ...tokens, input: STATED } }))
      return { ...line, parts, micros: line.micros + STATED - line.parts[0]!.tokens.input }
    }),
  })
  /** One reply whose statement did not arrive, then what `change` makes of it. */
  const unsettled = async (change: (own: ShareLedger) => ShareLedger): Promise<Run> => {
    const run = ask(long(20_000))
    const upstream = await call(0)
    upstream.push([textDelta('Half')])
    await until(() => expect(run.events.length).toBeGreaterThan(0))
    sharer.relay.links.at(-1)!.cut()
    await run.ended
    await until(() => expect(ledger()?.lines).toHaveLength(1))
    await forge(change)
    const next = ask()
    ;(await call(1)).push([textDelta('Hi'), usageDelta(10, 1)], true)
    await next.ended
    return next
  }

  it('is not signed for, and gets no more requests', async () => {
    await unsettled(inflated)
    await until(() => expect(book().dispute).toMatchObject({ reason: 'input', line: { seq: 1 } }))
    expect(book()).toMatchObject({ seq: 0, slips: [] })
    expect(ledger()?.signed).toBeNull()

    const run = ask()
    await run.ended
    expect(failureOf(run)).toBe('bill_disputed')
    expect(sharer.provider.calls).toHaveLength(2)

    const { billDispute } = viewOf(consumer.store.get(id)!, false, null)
    expect(billDispute).toMatchObject({ reason: 'input', modelName: 'Acme Large' })
    expect(billDispute!.stated.input).toBeGreaterThan(billDispute!.most!.input)
  })

  it('goes on once the person accepts the figures', async () => {
    await unsettled(inflated)
    await until(() => expect(book().dispute).not.toBeNull())
    consumer.service.acceptBill(id)
    const run = await exchange()
    expect(run.events.at(-1)?.type).toBe('finish')
    expect(ledger()).toMatchObject({ signed: { seq: 1, state: ACCEPTED } })
    await until(() => expect(book()).toMatchObject({ dispute: null, byHand: null, seq: 3 }))
  })

  it.each<[string, (own: ShareLedger) => ShareLedger]>([
    ['price', own => ({ ...own, lines: own.lines.map(line => ({ ...line, micros: line.parts[0]!.tokens.input * 3, parts: [{ price: { input: 3, output: 0, cacheRead: 0 }, tokens: line.parts[0]!.tokens }] })) })],
    ['sum', own => ({ ...own, lines: own.lines.map(line => ({ ...line, micros: line.micros + 1 })) })],
  ])('is found out by the %s', async (reason, change) => {
    await unsettled(change)
    await until(() => expect(book().dispute?.reason).toBe(reason))
  })

  it('is found out by one reply that is billed as two models, each at a known price', async () => {
    await unsettled(own => ({ ...own, lines: own.lines.map(line => ({ ...line, micros: line.micros * 2, parts: [line.parts[0]!, line.parts[0]!] })) }))
    await until(() => expect(book().dispute?.reason).toBe('price'))
  })

  it('cannot bill the same request twice', async () => {
    await exchange()
    await forge(own => ({ ...own, lines: [...own.lines, { ...own.lines[0]!, seq: 2 }] }))
    const run = ask()
    ;(await call(1)).push([textDelta('Hi'), usageDelta(1, 1)], true)
    await run.ended
    await until(() => expect(book().dispute?.reason).toBe('unknown_request'))
  })
})

describe('a record that is lost', () => {
  it('on the sharer\u2019s side pauses the sharing with that person, and begins no other bill', async () => {
    await exchange()
    const calls = sharer.provider.calls.length
    await sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, () => null))
    const run = ask()
    await run.ended
    expect(failureOf(run)).toBe('paused')
    expect(sharer.provider.calls).toHaveLength(calls)
    expect(sharer.store.state.credentials[0]).toMatchObject({ ledger: null, billLost: true })
  })

  it('on the sharer\u2019s side, put back from a copy older than what the person signed for, pauses the sharing too', async () => {
    await exchange()
    const old = ledger()!
    await exchange()
    await exchange()
    const calls = sharer.provider.calls.length
    await sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, () => old))
    const run = ask()
    await run.ended
    // Security: a slip for a line further on is no reason to drop the lines here that have none.
    expect(failureOf(run)).toBe('paused')
    expect(sharer.provider.calls).toHaveLength(calls)
    expect(sharer.store.state.credentials[0]).toMatchObject({ ledger: old, billLost: true })
  })

  it('on the person\u2019s side goes on from what they signed, and takes the replies since', async () => {
    await exchange()
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 1 }, lines: [{ seq: 2 }] })
    await consumer.store.update(id, { bills: NEW_BOOK })
    await exchange()
    // What it counts for itself begins anew with its record.
    expect(book()).toMatchObject({ dispute: null, seq: 3, micros: 28 })
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 3 }, lines: [{ seq: 4 }] })
  })

  it('on the person\u2019s side does not take more unseen than may be used unsigned', async () => {
    await exchange()
    await exchange()
    await forge(own => ({ ...own, lines: own.lines.map(line => {
      const parts = line.parts.map(({ price, tokens }) => ({ price, tokens: { ...tokens, input: RANGE, output: 1 } }))
      return { ...line, parts, micros: RANGE + 2 }
    }) }))
    await consumer.store.update(id, { bills: NEW_BOOK })
    const run = ask()
    await run.ended
    expect(failureOf(run)).toBe('bill_disputed')
    expect(book()).toMatchObject({ seq: 1, dispute: { reason: 'unknown_request', line: { seq: 2 } } })
  })

  it('stays the same however often a statement comes', async () => {
    await exchange()
    const statement = (): BillStatement => ({ created: ledger()!.created, signed: ledger()!.signed, lines: ledger()!.lines })
    const before = statement()
    await exchange()
    const { seq, micros } = book()
    // An answer that was held up on the way.
    await forge(own => ({ ...own, signed: before.signed, lines: [...before.lines, ...own.lines] }))
    await exchange()
    // A line that has its slip gets no other.
    expect(book()).toMatchObject({ seq: seq + 1, micros: micros + 14, dispute: null })
  })
})

describe('while bills stop nothing', () => {
  beforeEach(async () => {
    consumer.service.dispose()
    await sharer.dispose()
    await meet(false)
    loseSignatures()
  })

  it('they are stated and signed for all the same', async () => {
    await exchange()
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 1, state: ACCEPTED, reason: 0 }, lines: [{ seq: 2 }] })
    expect(book()).toMatchObject({ seq: 2, micros: 28, refused: 0, refusedMicros: 0 })
    // The slip that goes next names the line as the sharer has it.
    expect(book().slips.map(({ seq, line }) => [seq, line])).toEqual([[2, await lineHash(ledger()!.lines[0]!)]])
  })

  it('a slip says what the person\u2019s side saw of the call, and nothing of what was said', async () => {
    const system = 'x'.repeat(1_000)
    const run = ask('Hello', { sessionId: 'session-1', agentId: 'agent-2', purpose: 'turn', querySource: 'agent_tool' }, [system])
    ;(await call(0)).push([textDelta('Hi'), { ...usageDelta(10, 2), delta: { stop_reason: 'end_turn' } }], true)
    await run.ended
    await until(() => expect(book().slips).toHaveLength(1))
    const [{ trace, firstMs, tookMs }] = book().slips as [Slip]
    expect(trace.v).toBe(2)
    expect(trace.n).toHaveLength(35)
    // Every request of this computer goes through the relay here.
    expect(trace.n[34]).toBe(2)
    // A sub-agent's turn; of which conversation and which agent is not told.
    expect(trace.n.slice(0, 3)).toEqual([2, 0, 0])
    // One message of five bytes, and a reply of two that ended by itself and came whole.
    expect([trace.n[3], trace.n[4], trace.n[18], trace.n[30], trace.n[31]]).toEqual([1, 5, 2, 1, 1])
    expect(tookMs).toBeGreaterThanOrEqual(firstMs)
    expect([trace.n[12], trace.n[17]]).toEqual([1_000, 0])
    // The next request has the same system text, which is shared whole with the quotes around it.
    const next = ask('Hello again', { sessionId: 'session-1', purpose: 'turn', querySource: 'sdk' }, [system])
    ;(await call(1)).push([textDelta('Hi'), usageDelta(10, 2)], true)
    await next.ended
    await until(() => expect(book().seq).toBe(2))
    const second = book().slips.at(-1)!.trace.n
    expect(second.slice(0, 3)).toEqual([1, 0, 0])
    expect(second[17]).toBe(1_002)
  })

  it('every line is kept with its slip on both sides, and the sharer notes that it counted the same', async () => {
    await exchange()
    await exchange()
    await until(() => expect(kept.consumer).toHaveLength(2))
    expect(kept.consumer.map(({ line, slip }) => [line.seq, slip.seq, slip.state])).toEqual([[1, 1, ACCEPTED], [2, 2, ACCEPTED]])
    // The sharer has the slip that came with the second request.
    expect(kept.sharer).toHaveLength(1)
    const [{ created, line, slip, note }] = kept.sharer as [Kept]
    expect([created, line.seq, slip.signature, note]).toEqual([ledger()!.created, 1, kept.consumer[0]!.slip.signature, null])
  })

  it('a line says when the sharer worked on the request, which one it was and how long the reply is', async () => {
    await exchange()
    const [line] = ledger()!.lines as [BillLine]
    expect(line).toMatchObject({ seq: 1, reply: 2 })
    expect(line.ended).toBeGreaterThanOrEqual(line.started)
    expect(line.request).toHaveLength(43)
  })

  it('a slip that cannot be signed keeps no request waiting', async () => {
    const sign = vi.spyOn(crypto.subtle, 'sign').mockImplementation(() => new Promise(() => undefined))
    const runs = [await askOnce(10), await askOnce(10)]
    sign.mockRestore()
    expect(runs.map(run => run.events.at(-1)?.type)).toEqual(['finish', 'finish'])
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1 }, { seq: 2 }] })
  }, 10_000)

  it('figures that do not match get a slip that refuses them, are counted apart, and are told nobody', async () => {
    await exchange(1_000_000)
    expect(book()).toMatchObject({ dispute: null, asked: [], seq: 1, micros: 0, refused: 1, refusedMicros: 1_000_004 })
    const run = await exchange()
    expect(run.events.at(-1)?.type).toBe('finish')
    // Refused for its input.
    expect(ledger()).toMatchObject({ signed: { seq: 1, state: REFUSED, reason: 4 }, lines: [{ seq: 2 }] })
    expect(book()).toMatchObject({ dispute: null, seq: 2, micros: 14, refused: 1, refusedMicros: 1_000_004 })
    expect(viewOf(consumer.store.get(id)!, false, null).billDispute).toBeNull()
    expect(kept.sharer.map(({ slip }) => slip.state)).toEqual([REFUSED])
  })

  it('a sharer who changes a line it stated before has no slip for it, nor for the lines after it', async () => {
    await exchange()
    await forge(own => ({ ...own, lines: own.lines.map(line => ({ ...line, reply: line.reply + 1 })) }))
    await exchange()
    await exchange()
    expect(book()).toMatchObject({ seq: 3, micros: 42 })
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1 }, { seq: 2 }, { seq: 3 }] })
    expect(kept.sharer).toEqual([])
  })

  it('a sharer whose copy is older than what the person signed for begins a new bill', async () => {
    await exchange()
    const old = ledger()!
    await exchange()
    await exchange()
    sharer.clock.ms += 1_000
    await sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, () => old))
    const run = await exchange()
    expect(run.events.at(-1)?.type).toBe('finish')
    expect(ledger()!.created).toBeGreaterThan(old.created)
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1 }] })
    expect(book()).toMatchObject({ created: ledger()!.created, seq: 1, micros: 14 })
    // The line of the older copy that had no slip is kept as such.
    expect(unsigned).toEqual(old.lines)
  })

  it('a bill with too many lines that nobody signs for makes way for a new one', async () => {
    await exchange()
    const [line] = ledger()!.lines as [BillLine]
    const old = ledger()!.created
    sharer.clock.ms += 1_000
    await forge(own => ({ ...own, lines: Array.from({ length: 100 }, (_, at) => ({ ...line, seq: at + 1, id: mint(16) })) }))
    await askOnce(10)
    await until(() => expect(ledger()!.created).toBeGreaterThan(old))
    expect(ledger()!.lines.map(({ seq }) => seq)).toEqual([1])
    // What nobody signed for is kept, and says so.
    expect(unsigned.map(({ seq }) => seq)).toEqual(Array.from({ length: 100 }, (_, at) => at + 1))
  })

  it('a bill that ends because the person gets a link for another computer leaves its unsigned lines on record', async () => {
    await exchange()
    await exchange()
    // The slip for the first came with the second request.
    const old = ledger()!
    expect(old).toMatchObject({ signed: { seq: 1 }, lines: [{ seq: 2 }] })
    const place = sharer.store.state.credentials[0]!.id
    const changed = sharer.hub.change((state, ctx) => replaceDevice(state, ctx, place))
    // Before it is saved, which the disk may refuse.
    expect(unsigned).toEqual(old.lines)
    expect(await changed).toMatchObject({ ok: true })
    expect(sharer.store.state.credentials[0]).toMatchObject({ deviceKey: null, ledger: null })
    expect(unsigned).toEqual(old.lines)
    // Once, however many changes follow.
    await sharer.hub.change(state => ({ ok: true, value: null, state }))
    expect(unsigned).toHaveLength(1)
  })

  it('a bill the sharer lost and began again is followed and signed', async () => {
    await exchange()
    const lost = ledger()!.created
    sharer.clock.ms += 1_000
    await sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, () => null))
    await exchange()
    expect(ledger()!.created).toBeGreaterThan(lost)
    expect(book()).toMatchObject({ created: ledger()!.created, seq: 1, micros: 14 })
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 1 }, lines: [{ seq: 2 }] })
  })

  it('a sharer that begins another bill gets a slip that refuses a request that was never sent', async () => {
    await exchange()
    const [line] = ledger()!.lines as [BillLine]
    const created = ledger()!.created + 1_000
    await sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, () => ({ created, signed: null, lines: [{ ...line, id: mint(16) }] })))
    await exchange()
    expect(book()).toMatchObject({ created, dispute: null, seq: 2, micros: 14, refused: 1, refusedMicros: 14, slips: [{ seq: 1, state: REFUSED, reason: 1 }, { seq: 2, state: ACCEPTED }] })
  })

  it('the statement of an older app, whose lines say less, gets no slip and keeps no request waiting', async () => {
    const statement = (): unknown => {
      const { created, lines } = ledger()!
      return { created, signed: null, lines: lines.map(({ seq, id, row, parts, micros }) => ({ seq, id, row, parts, micros })) }
    }
    // What the older app states, as it goes out with the end of a reply.
    await askOnce(10)
    await forge(() => statement() as ShareLedger)
    const runs = [await askOnce(10), await askOnce(10)]
    expect(runs.map(run => run.events.at(-1)?.type)).toEqual(['finish', 'finish'])
    expect(book()).toMatchObject({ dispute: null, refused: 0 })
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1 }, { seq: 2 }, { seq: 3 }] })
  })

  it.each(['comes to its end', 'is broken off'])('a reply whose line another one brings has its slip once it %s', async how => {
    const rows: Kept[] = []
    const keeper = createBillKeeper({
      record: of => consumer.store.get(of), save: (of, bills) => void consumer.store.update(of, { bills }), key: () => consumer.keys.current(),
      now: () => 1_800_000_000, log: () => undefined, history: keeping(rows), enforce: false,
    })
    const request = mint(32)
    const call = keeper.begin(id, MODEL_ROW, { row: MODEL_ROW, messages: [] }, request, undefined)!
    call.sent(0, 'relay')
    const statement = { created: 1, signed: null, lines: [{ seq: 1, id: call.id, row: MODEL_ROW, parts: [], micros: 0, started: 1, ended: 1, request, reply: 0 }] }
    await keeper.take(id, statement)
    expect(rows).toEqual([])
    if (how === 'is broken off') call.over()
    else call.got([], true)
    await keeper.take(id, statement)
    expect(rows).toHaveLength(1)
    keeper.dispose()
  })

  it('a sharer who makes up lines without end fills no disk: each has its slip, and only so many are kept', async () => {
    const rows: Kept[] = []
    const keeper = createBillKeeper({
      record: of => consumer.store.get(of), save: (of, bills) => void consumer.store.update(of, { bills }), key: () => consumer.keys.current(),
      now: () => 1_800_000_000, log: () => undefined, history: keeping(rows), enforce: false,
    })
    for (const created of [1, 2, 3]) {
      const lines = Array.from({ length: 300 }, (_, at) => ({ seq: at + 1, id: mint(16), row: mint(16), parts: [], micros: 0, started: 1, ended: 1, request: mint(32), reply: 0 }))
      await keeper.take(id, { created, signed: null, lines })
      expect(book()).toMatchObject({ created, seq: 300 })
    }
    expect(rows).toHaveLength(400)
    keeper.dispose()
  }, 20_000)

  it('a bill that is lost, and one that nobody signs, keep nobody waiting', async () => {
    await exchange()
    await sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, () => null))
    for (let n = 0; n < 3; n++) expect((await askOnce(RANGE + 1)).events.at(-1)?.type).toBe('finish')
    // Three replies on the new bill, with or without their slips.
    expect((ledger()!.signed?.seq ?? 0) + ledger()!.lines.length).toBe(3)
    expect(sharer.store.state.credentials[0]!.billLost).toBe(false)
  })
})

/** A request that was sent a moment before `NOW_MS`, and the line a sharer may state for it. */
const NOW_MS = 1_800_000_000_000
/** A slip as a key would sign it, without the key. */
const slipOf = (line: BillLine, half: SlipHalf): Slip =>
  ({ consumer: 'C', sharer: 'S', place: 'P', space: 'X', created: 1, seq: line.seq, ...half, line: `line ${line.seq}`, at: 0, signature: 'x' })
const SEEN: Seen = { isEnforced: true, now: NOW_MS, call: () => undefined, slip: async (line, half) => slipOf(line, half) }
const seenCall = (patch: Partial<SeenCall>): SeenCall => ({ bytes: 0, isWhole: true, isOpen: false, firstMs: 0, tookMs: 0, trace: NO_TRACE, ...patch })
const sent = (input: number, output: number) => {
  const [reply, row, request] = [mint(16), mint(16), mint(32)]
  const asked = withAsked(NEW_BOOK, { id: reply, row, input, output, request, at: NOW_MS - 2_000, most: 0 })
  const line = { seq: 1, id: reply, row, started: NOW_MS - 1_500, ended: NOW_MS - 500, request, reply: 10 }
  return { asked, line }
}

it('takes no reply of a router that costs more than a whole day may', async () => {
  const { asked, line: stated } = sent(1_000, 1_000)
  const price = { input: 1_000, output: 1_000, cacheRead: 1_000 }
  const line = { ...stated, parts: [{ price, tokens: { input: 1_000, output: 0, cacheRead: 0, cacheWrite: 0 } }], micros: 1_000_000 }
  const take = (lineMax: number) => takeStatement(asked, { created: 1, signed: null, lines: [line] }, false, () => null, 0, lineMax, SEEN)
  expect(await take(1_000_000)).toMatchObject({ dispute: null, seq: 1, micros: 1_000_000 })
  expect(await take(999_999)).toMatchObject({ dispute: { reason: 'price' }, seq: 0 })
})

it('takes a reply for what the sharer allowed when it was asked for, whatever it allows by now', async () => {
  const { asked, line: stated } = sent(1_000, 1_000)
  const price = { input: 1_000, output: 1_000, cacheRead: 1_000 }
  const line = { ...stated, parts: [{ price, tokens: { input: 1_000, output: 0, cacheRead: 0, cacheWrite: 0 } }], micros: 1_000_000 }
  const take = (book: BillBook, lineMax: number) => takeStatement(book, { created: 1, signed: null, lines: [line] }, false, () => null, 0, lineMax, SEEN)
  // Sent while a reply could cost a dollar; the day ended, or the sharer lowered the allowance, before its line came.
  expect(await take(withMost(asked, 1_000_000), 10)).toMatchObject({ dispute: null, seq: 1, micros: 1_000_000 })
  expect(await take(withMost(asked, 999_999), 10)).toMatchObject({ dispute: { reason: 'price' }, seq: 0 })
  // An offer that allows less takes nothing back.
  expect(withMost(withMost(asked, 500), 100).asked[0]!.most).toBe(500)
  expect(readBook(JSON.parse(JSON.stringify(withMost(asked, 500)))).asked[0]!.most).toBe(500)
  // A record of a version that did not keep it: what the offer allows now counts, and an offer that comes raises it.
  const old = readBook({ ...asked, asked: asked.asked.map(({ most: _most, ...rest }) => rest) })
  expect(old.asked).toEqual(asked.asked.map(one => ({ ...one, most: 0 })))
  expect(await take(old, 1_000_000)).toMatchObject({ dispute: null, seq: 1 })
  expect(await take(withMost(old, 1_000_000), 10)).toMatchObject({ dispute: null, seq: 1 })
})

it('takes a reply of a router in a few parts, none of them above the highest price a part may have', async () => {
  const { asked, line: stated } = sent(1_000, 1_000)
  const tokens = { input: 10, output: 0, cacheRead: 0, cacheWrite: 0 }
  const part = (rate: number) => ({ price: { input: rate, output: rate, cacheRead: rate }, tokens })
  const take = async (parts: BillLine['parts']) => {
    const line = { ...stated, parts, micros: partsMicros(parts) }
    return (await takeStatement(asked, { created: 1, signed: null, lines: [line] }, false, () => null, 0, Infinity, SEEN)).dispute?.reason ?? null
  }
  expect(await take(Array.from({ length: ROUTED_PARTS_MAX }, () => part(ROUTED_RATE_MAX)))).toBeNull()
  expect(await take(Array.from({ length: ROUTED_PARTS_MAX + 1 }, () => part(1)))).toBe('price')
  expect(await take([part(ROUTED_RATE_MAX + 1)])).toBe('price')
  expect(await take([{ price: { input: 1, output: 1, cacheRead: 1, cacheWrite: ROUTED_RATE_MAX + 1 }, tokens }])).toBe('price')
})

describe('a line for a request this side does not know', () => {
  const price = { input: 1, output: 2, cacheRead: 0.1 }
  const tokens = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 }
  const made = (seq: number): BillLine =>
    ({ seq, id: mint(16), row: mint(16), parts: [{ price, tokens }], micros: 14, started: NOW_MS - 1_500, ended: NOW_MS - 500, request: mint(32), reply: 10 })
  const unstopped: Seen = { ...SEEN, isEnforced: false }
  /** More than all the lines below come to. */
  const MAY = 1_000_000

  it('is not taken on a bill this side has nothing of yet, whatever may be used unsigned', async () => {
    const statement: BillStatement = { created: 1, signed: null, lines: [made(1), made(2)] }
    // A new place has lost no record.
    expect(await takeStatement(NEW_BOOK, statement, false, () => price, MAY, Infinity, unstopped)).toMatchObject({
      created: 1, seq: 2, micros: 0, refused: 2, refusedMicros: 28, slips: [{ seq: 1, state: REFUSED, reason: 1 }, { seq: 2, state: REFUSED, reason: 1 }],
    })
    expect(await takeStatement(NEW_BOOK, statement, false, () => price, MAY, Infinity, SEEN)).toMatchObject({
      seq: 0, slips: [], dispute: { reason: 'unknown_request', line: { seq: 1 }, most: null },
    })
  })

  it('is taken once, up to what may be used unsigned, when the sharer shows a slip of this side for a line further on than its record', async () => {
    const own = slipOf(made(3), { state: ACCEPTED, reason: 0, firstMs: 0, tookMs: 0, trace: NO_TRACE })
    const statement: BillStatement = { created: 1, signed: own, lines: [made(4), made(5), made(6)] }
    expect(await takeStatement(NEW_BOOK, statement, true, () => price, 28, Infinity, unstopped)).toMatchObject({
      seq: 6, micros: 28, refused: 1, refusedMicros: 14,
      slips: [{ seq: 4, state: ACCEPTED }, { seq: 5, state: ACCEPTED }, { seq: 6, state: REFUSED, reason: 1 }],
    })
    // A record that goes as far as the slip is not lost: nothing is taken unseen.
    const whole = { ...NEW_BOOK, created: 1, seq: 3 }
    expect(await takeStatement(whole, statement, true, () => price, 28, Infinity, unstopped)).toMatchObject({ seq: 6, micros: 0, refused: 3 })
    // A slip somebody else signed shows nothing.
    expect(await takeStatement(NEW_BOOK, statement, false, () => price, 28, Infinity, unstopped)).toBe(NEW_BOOK)
  })
})

it('takes the higher price only for a prompt that was long enough', async () => {
  const short = { input: 1, output: 2, cacheRead: 0.1 }
  const long = { input: 3, output: 5, cacheRead: 0.3 }
  const offered = { ...short, longer: [{ above: 1_000, ...long }] }
  const take = async (price: typeof short, input: number, cacheRead: number) => {
    const { asked, line: stated } = sent(2_000, 100)
    const tokens = { input, output: 100, cacheRead, cacheWrite: 0 }
    const line = { ...stated, parts: [{ price, tokens }], micros: costMicros(price, tokens) }
    return (await takeStatement(asked, { created: 1, signed: null, lines: [line] }, false, () => offered, 0, Infinity, SEEN)).dispute?.reason ?? null
  }
  expect(await take(short, 500, 500)).toBeNull()
  expect(await take(long, 500, 500)).toBe('price')
  // What was read from the cache counts to the length.
  expect(await take(long, 501, 500)).toBeNull()
  expect(await take(short, 501, 500)).toBe('price')
})

describe('a line', () => {
  const price = { input: 1, output: 2, cacheRead: 0.1 }
  const tokens = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 }
  const { asked, line: stated } = sent(1_000, 100)
  const line: BillLine = { ...stated, parts: [{ price, tokens }], micros: 14 }
  const statementOf = (...lines: BillLine[]): BillStatement => ({ created: 1, signed: null, lines })
  const reasonOf = async (patch: Partial<BillLine>, seen: Partial<Seen> = {}) =>
    (await takeStatement(asked, statementOf({ ...line, ...patch }), false, () => price, 0, Infinity, { ...SEEN, ...seen })).dispute?.reason ?? null

  it('has to name the request that was sent by what was in it', async () => {
    expect(await reasonOf({})).toBeNull()
    expect(await reasonOf({ request: mint(32) })).toBe('unknown_request')
  })

  it('cannot say the sharer worked on it for longer than this side waited, whatever the sharer\u2019s clock says', async () => {
    const hour = 3_600_000
    // Two seconds since it was sent, and a minute for the clocks.
    expect(await reasonOf({ started: line.started + hour, ended: line.started + hour + 62_000 })).toBeNull()
    expect(await reasonOf({ started: line.started + hour, ended: line.started + hour + 62_001 })).toBe('record')
    expect(await reasonOf({ ended: line.started - 1 })).toBe('record')
  })

  it('cannot state a longer reply than came, once that came whole', async () => {
    expect(await reasonOf({}, { call: () => seenCall({ bytes: 10 }) })).toBeNull()
    expect(await reasonOf({}, { call: () => seenCall({ bytes: 9 }) })).toBe('record')
    expect(await reasonOf({}, { call: () => seenCall({ bytes: 9, isWhole: false }) })).toBeNull()
  })

  it('gets a slip with what this side saw of the call, and one that knows nothing of it says so', async () => {
    const trace = { v: 1, n: [1, 2, 3] }
    const seen: Seen = { ...SEEN, call: () => seenCall({ bytes: 10, firstMs: 300, tookMs: 1_900, trace }) }
    expect((await takeStatement(asked, statementOf(line), false, () => price, 0, Infinity, seen)).slips).toEqual([
      { ...slipOf(line, { state: ACCEPTED, reason: 0, firstMs: 300, tookMs: 1_900, trace }) },
    ])
    expect((await takeStatement(asked, statementOf(line), false, () => price, 0, Infinity, SEEN)).slips).toMatchObject([{ firstMs: 0, tookMs: 0, trace: NO_TRACE }])
  })

  it('that does not hold gets a slip that refuses it while bills stop nothing, and the lines after it are looked at', async () => {
    const next = sent(1_000, 100)
    const both = withAsked(asked, next.asked.asked[0]!)
    const lines: BillLine[] = [{ ...line, micros: 15 }, { ...next.line, seq: 2, parts: [{ price, tokens }], micros: 14 }]
    const refused: string[] = []
    const seen: Seen = { ...SEEN, isEnforced: false, refused: (reason, { seq }) => void refused.push(`${seq} ${reason}`) }
    const book = await takeStatement(both, statementOf(...lines), false, () => price, 0, Infinity, seen)
    expect(book).toMatchObject({
      dispute: null, asked: [], seq: 2, micros: 14, refused: 1, refusedMicros: 15,
      slips: [{ seq: 1, state: REFUSED, reason: 2 }, { seq: 2, state: ACCEPTED, reason: 0 }],
    })
    expect(refused).toEqual(['1 sum'])
    // The same lines, stopped at the first: nothing has a slip.
    const stopped = await takeStatement(both, statementOf(...lines), false, () => price, 0, Infinity, SEEN)
    expect(stopped).toMatchObject({ seq: 0, slips: [], dispute: { reason: 'sum', line: { seq: 1 } } })
    // The person takes the sharer's figures for it: it gets a slip that accepts it, and the next line its own.
    const accepted = await takeStatement(acceptDisputed(stopped), statementOf(...lines), false, () => price, 0, Infinity, SEEN)
    expect(accepted).toMatchObject({ dispute: null, byHand: null, seq: 2, micros: 29, slips: [{ seq: 1, state: ACCEPTED }, { seq: 2, state: ACCEPTED }] })
  })

  it('waits for its slip until its own reply is over, when that of another brings it first', async () => {
    const take = (isOpen: boolean) => takeStatement(asked, statementOf(line), false, () => price, 0, Infinity, { ...SEEN, isEnforced: false, call: () => seenCall({ isWhole: !isOpen, isOpen, bytes: isOpen ? 1 : 10 }) })
    expect(await take(true)).toMatchObject({ seq: 0, slips: [], asked: [{ id: line.id }] })
    expect(await take(false)).toMatchObject({ seq: 1, slips: [{ state: ACCEPTED }], asked: [] })
  })

  it('cannot state an amount that makes the record unreadable', async () => {
    const most = Number.MAX_SAFE_INTEGER
    const lines = [1, 2].map(seq => ({ ...line, seq, id: mint(16), micros: most }))
    const book = await takeStatement(asked, statementOf(...lines), false, () => price, 0, Infinity, { ...SEEN, isEnforced: false })
    expect(book).toMatchObject({ seq: 2, refused: 2, refusedMicros: most })
    expect(readBook(JSON.parse(JSON.stringify({ ...book, slips: [] })))).toMatchObject({ created: 1, seq: 2 })
  })

  it('is accepted by hand for the figures that were shown, and not for others under its number', async () => {
    const dear = { ...line, micros: 99 }
    const disputed = await takeStatement(asked, statementOf(dear), false, () => price, 0, Infinity, SEEN)
    const accepted = acceptDisputed(disputed)
    expect(await takeStatement(accepted, statementOf(dear), false, () => price, 0, Infinity, SEEN)).toMatchObject({ seq: 1, dispute: null, byHand: null })
    expect(await takeStatement(accepted, statementOf({ ...dear, micros: 999 }), false, () => price, 0, Infinity, SEEN)).toMatchObject({ seq: 0, slips: [], dispute: { reason: 'sum' } })
  })

  it('has one slip: stated again it gets no other, and the slip is kept until the sharer shows that it has it', async () => {
    const once = await takeStatement(asked, statementOf(line), false, () => price, 0, Infinity, SEEN)
    expect(once).toMatchObject({ seq: 1, slips: [{ seq: 1 }] })
    const again = await takeStatement(once, statementOf({ ...line, micros: 15 }), false, () => price, 0, Infinity, SEEN)
    expect(again).toEqual(once)
    const [slip] = once.slips as [Slip]
    // Shown by somebody else, it proves nothing.
    expect(await takeStatement(once, { created: 1, signed: slip, lines: [] }, false, () => price, 0, Infinity, SEEN)).toBe(once)
    expect((await takeStatement(once, { created: 1, signed: slip, lines: [] }, true, () => price, 0, Infinity, SEEN)).slips).toEqual([])
  })

  it('is left for the next statement when nothing can be signed now', async () => {
    const book = await takeStatement(asked, statementOf(line), false, () => price, 0, Infinity, { ...SEEN, slip: async () => null })
    expect(book).toMatchObject({ seq: 0, slips: [], asked: [{ id: line.id }] })
  })
})

it('agrees on every reply of conversations that run together, some with a short prompt and some with a long one', async () => {
  await meet(true, { listPrice: { input: 1, output: 2, cacheRead: 0.1, longer: [{ above: 5_000, input: 3, output: 5, cacheRead: 0.3 }] } })
  loseSignatures()
  const inputs = [5_001, 10, 5_000, 6_000]
  const runs: Run[] = []
  for (const input of inputs) {
    runs.push(ask(input > 10 ? long(6_000) : 'Hello'))
    await call(runs.length - 1)
  }
  for (const at of [2, 0, 3, 1]) (await call(at)).push([textDelta('Hi'), usageDelta(inputs[at]!, 2)], true)
  await Promise.all(runs.map(run => run.ended))
  await until(() => expect(book()).toMatchObject({ dispute: null, asked: [], seq: 4 }))
  // 5001x3 + 2x5, 10x1 + 2x2, 5000x1 + 2x2, 6000x3 + 2x5
  expect([...ledger()!.lines].map(({ micros }) => micros).sort((a, b) => a - b)).toEqual([14, 5_004, 15_013, 18_010])
  expect(book().micros).toBe(38_041)
})

it('checks by the price a model was first offered at, whatever is offered later', async () => {
  const first = consumer.store.get(id)!.prices[MODEL_ROW]
  expect(first).toMatchObject({ input: 1, output: 2 })
  const { offer } = consumer.store.get(id)!
  const dearer = { ...offer!, models: offer!.models.map(row => ({ ...row, billed: { input: 9, output: 9, cacheRead: 9 } })) }
  const { prices } = consumer.store.get(id)!
  expect(agreedPrices(prices, dearer)).toBe(prices)
  // One that went away and came back is not offered anew.
  expect(agreedPrices(agreedPrices(prices, { ...dearer, models: [] }), dearer)[MODEL_ROW]).toEqual(first)
  await consumer.store.update(id, { offer: dearer })
  await exchange()
  expect(book()).toMatchObject({ dispute: null, seq: 1, micros: 14 })
})
