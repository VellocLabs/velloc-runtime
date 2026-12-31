import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DriverStreamEvent } from '../../../models/drivers/driverTypes'
import type { BillStatement } from '../../../browser/modelShare/bill/bill'
import { costMicros } from '../../../browser/modelShare/bill/price'
import { NEW_BOOK, takeStatement, withAsked } from '../../../browser/modelShare/consumer/billBook'
import { changeLedger, type ShareLedger } from '../../../browser/modelShare/sharer/ledger'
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

const meet = async (enforceBills = true, model: Parameters<typeof sharerRig>[3] = {}): Promise<void> => {
  sharer = await sharerRig({}, undefined, enforceBills, model)
  consumer = await consumerRig(sharer, { timeouts: TIMES, enforceBills })
  // Not signed in, so three dollars of the six are theirs.
  id = await addShared(sharer, consumer, { dailyAllowance: 60_000 })
}
/** The signatures that go back by themselves do not arrive. */
const loseSignatures = (): void => {
  const { registry } = sharer.hub
  const resolve = registry.resolve.bind(registry)
  vi.spyOn(registry, 'resolve').mockImplementation((cap, act) => {
    const entry = resolve(cap, act)
    return entry && act === 'sign' ? { ...entry, handle: async () => null } : entry
  })
}
// What is not signed is what most of this is about.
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
const ask = (content = 'Hello'): Run => {
  const abort = new AbortController()
  const run: Run = { events: [], abort, ended: Promise.resolve() }
  run.ended = consumer.service.source.run({ providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content }] }, MODEL_ROW, {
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

describe('the signature', () => {
  it('goes back at once, in one message, and nothing follows', async () => {
    vi.restoreAllMocks()
    await exchange()
    await until(() => expect(ledger()).toMatchObject({ signed: { seq: 1, micros: 14 }, lines: [] }))
    const seen = requestsOn(sharer.relay.links.at(-1)!)
    await exchange()
    await until(() => expect(ledger()).toMatchObject({ signed: { seq: 2, micros: 28 }, lines: [] }))
    await quiet(100)
    // The request and the signature.
    expect(seen.count).toBe(2)
  })

  it('goes with the next request when it was lost, for everything up to then', async () => {
    await exchange()
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1, micros: 14 }] })
    expect(book()).toMatchObject({ total: { seq: 1, micros: 14 } })
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 1, micros: 14 }, lines: [{ seq: 2 }] })
    expect(book()).toMatchObject({ total: { seq: 2, micros: 28 } })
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
    await until(() => expect(book()).toMatchObject({ asked: [], dispute: null, total: { seq: 1 } }))
    expect(book().total.micros).toBe(ledger()!.lines[0]!.micros)
  })

  it('is billed with the next reply when the connection broke', async () => {
    const run = ask()
    const upstream = await call(0)
    upstream.push([textDelta('Half')])
    await until(() => expect(run.events.length).toBeGreaterThan(0))
    sharer.relay.links.at(-1)!.cut()
    await run.ended
    await until(() => expect(ledger()?.lines).toHaveLength(1))
    expect(book().total.seq).toBe(0)
    await exchange()
    expect(book()).toMatchObject({ asked: [], dispute: null, total: { seq: 2 } })
  })
})

describe('someone who does not sign', () => {
  it('gets nothing more once the open amount is over the range', async () => {
    await exchange(RANGE + 1, long(RANGE))
    const calls = sharer.provider.calls.length
    const save = consumer.store.update.bind(consumer.store)
    consumer.store.update = (row, patch) => save(row, patch.bills ? { ...patch, bills: { ...patch.bills, created: null, total: NEW_BOOK.total, dispute: null } } : patch)
    await save(id, { bills: NEW_BOOK })
    const run = ask()
    await run.ended
    expect(failureOf(run)).toBe('busy')
    expect(sharer.provider.calls).toHaveLength(calls)
  })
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
    expect(book().total.seq).toBe(0)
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
    expect(ledger()).toMatchObject({ signed: { seq: 1 } })
    expect(book()).toMatchObject({ dispute: null, total: { seq: 3 } })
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

  it('on the sharer\u2019s side, put back from an older copy, goes on from the total that was signed', async () => {
    await exchange()
    const old = ledger()!
    await exchange()
    await exchange()
    await sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, () => old))
    await exchange()
    expect(ledger()).toMatchObject({ created: old.created, signed: { seq: 3, micros: 42 }, lines: [{ seq: 4 }] })
    expect(book()).toMatchObject({ dispute: null, total: { seq: 4, micros: 56 } })
  })

  it('on the person\u2019s side goes on from what they signed, and takes the replies since', async () => {
    await exchange()
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 1 }, lines: [{ seq: 2 }] })
    await consumer.store.update(id, { bills: NEW_BOOK })
    await exchange()
    expect(book()).toMatchObject({ dispute: null, total: { seq: 3, micros: 42 } })
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 3, micros: 42 }, lines: [{ seq: 4 }] })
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
    expect(book()).toMatchObject({ total: { seq: 1, micros: 14 }, dispute: { reason: 'unknown_request', line: { seq: 2 } } })
  })

  it('stays the same however often a statement comes', async () => {
    await exchange()
    const statement = (): BillStatement => ({ created: ledger()!.created, signed: ledger()!.signed, lines: ledger()!.lines })
    const before = statement()
    await exchange()
    const { total } = book()
    // An answer that was held up on the way.
    await forge(own => ({ ...own, signed: before.signed, lines: [...before.lines, ...own.lines] }))
    await exchange()
    expect(book().total.seq).toBe(total.seq + 1)
    expect(book().dispute).toBeNull()
  })
})

describe('while bills stop nothing', () => {
  beforeEach(async () => {
    consumer.service.dispose()
    await sharer.dispose()
    await meet(false)
    loseSignatures()
  })

  it('they are stated and signed all the same', async () => {
    await exchange()
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 1, micros: 14 }, lines: [{ seq: 2 }] })
    expect(book().total).toEqual({ seq: 2, micros: 28 })
  })

  it('a signature that cannot be made keeps no request waiting', async () => {
    await exchange()
    const sign = vi.spyOn(crypto.subtle, 'sign').mockImplementation(() => new Promise(() => undefined))
    const run = await askOnce(10)
    sign.mockRestore()
    expect(run.events.at(-1)?.type).toBe('finish')
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1 }, { seq: 2 }] })
  }, 10_000)

  it('figures that do not match are counted, signed, and told nobody', async () => {
    await exchange(1_000_000)
    expect(book()).toMatchObject({ dispute: null, total: { seq: 1 } })
    const run = await exchange()
    expect(run.events.at(-1)?.type).toBe('finish')
    expect(ledger()).toMatchObject({ signed: { seq: 1 } })
    expect(viewOf(consumer.store.get(id)!, false, null).billDispute).toBeNull()
  })

  it('a bill the sharer lost and began again is followed and signed', async () => {
    await exchange()
    const lost = ledger()!.created
    sharer.clock.ms += 1_000
    await sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, () => null))
    await exchange()
    expect(ledger()!.created).toBeGreaterThan(lost)
    expect(book()).toMatchObject({ created: ledger()!.created, total: { seq: 1, micros: 14 } })
    await exchange()
    expect(ledger()).toMatchObject({ signed: { seq: 1, micros: 14 }, lines: [{ seq: 2 }] })
  })

  it('a bill that is lost, and one that nobody signs, keep nobody waiting', async () => {
    await exchange()
    await sharer.store.keep(state => changeLedger(state, state.credentials[0]!.id, () => null))
    for (let n = 0; n < 3; n++) expect((await askOnce(RANGE + 1)).events.at(-1)?.type).toBe('finish')
    expect(ledger()).toMatchObject({ signed: null, lines: [{ seq: 1 }, { seq: 2 }, { seq: 3 }] })
    expect(sharer.store.state.credentials[0]!.billLost).toBe(false)
  })
})

it('takes no reply of a router that costs more than a whole day may', () => {
  const [reply, row] = [mint(16), mint(16)]
  const asked = withAsked(NEW_BOOK, { id: reply, row, input: 1_000, output: 1_000 })
  const price = { input: 1_000, output: 1_000, cacheRead: 1_000 }
  const line = { seq: 1, id: reply, row, parts: [{ price, tokens: { input: 1_000, output: 0, cacheRead: 0, cacheWrite: 0 } }], micros: 1_000_000 }
  const take = (lineMax: number) => takeStatement(asked, { created: 1, signed: null, lines: [line] }, false, () => null, 0, lineMax)
  expect(take(1_000_000)).toMatchObject({ dispute: null, total: { seq: 1, micros: 1_000_000 } })
  expect(take(999_999)).toMatchObject({ dispute: { reason: 'price' }, total: { seq: 0 } })
})

it('takes the higher price only for a prompt that was long enough', () => {
  const short = { input: 1, output: 2, cacheRead: 0.1 }
  const long = { input: 3, output: 5, cacheRead: 0.3 }
  const offered = { ...short, longer: [{ above: 1_000, ...long }] }
  const take = (price: typeof short, input: number, cacheRead: number) => {
    const [reply, row] = [mint(16), mint(16)]
    const asked = withAsked(NEW_BOOK, { id: reply, row, input: 2_000, output: 100 })
    const tokens = { input, output: 100, cacheRead, cacheWrite: 0 }
    const line = { seq: 1, id: reply, row, parts: [{ price, tokens }], micros: costMicros(price, tokens) }
    return takeStatement(asked, { created: 1, signed: null, lines: [line] }, false, () => offered, 0).dispute?.reason ?? null
  }
  expect(take(short, 500, 500)).toBeNull()
  expect(take(long, 500, 500)).toBe('price')
  // What was read from the cache counts to the length.
  expect(take(long, 501, 500)).toBeNull()
  expect(take(short, 501, 500)).toBe('price')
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
  await until(() => expect(book()).toMatchObject({ dispute: null, asked: [], total: { seq: 4 } }))
  // 5001x3 + 2x5, 10x1 + 2x2, 5000x1 + 2x2, 6000x3 + 2x5
  expect([...ledger()!.lines].map(({ micros }) => micros).sort((a, b) => a - b)).toEqual([14, 5_004, 15_013, 18_010])
  expect(book().total.micros).toBe(38_041)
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
  expect(book()).toMatchObject({ dispute: null, total: { seq: 1, micros: 14 } })
})
