import { describe, expect, it } from 'vitest'

import { ACCEPTED, NO_TRACE, type Trace, type BillLine, type Slip } from '../../../browser/modelShare/bill/bill'
import { WAY_DIRECT, WAY_RELAY, traceOf } from '../../../browser/modelShare/bill/trace'
import { readShareState, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { SPEEDS_KEPT, readSpeeds, speedOf, speedOfReply, withSpeeds } from '../../../browser/modelShare/sharer/speeds'
import { NOW, credential, freshState, mint, shared } from './fixtures'

const reply = (output: number): Pick<BillLine, 'parts'> =>
  ({ parts: [{ price: { input: 1, output: 2, cacheRead: 0 }, tokens: { input: 10, output, cacheRead: 0, cacheWrite: 0 } }] })

/** Of a reply with that much text; `isWhole`: it came to its end. */
const trace = ({ text = 200, isWhole = true, way = WAY_DIRECT } = {}): Trace =>
  traceOf(1, Array<number>(14).fill(0), 0, [text, 0, 50, 1, ...Array<number>(9).fill(0), isWhole ? 1 : 0, 0, 0], way)

describe('the speed of one reply', () => {
  it('is the wait for its first content, and its tokens over the time they came in', () => {
    expect(speedOfReply(reply(300), { firstMs: 1_500, tookMs: 4_500, trace: trace() })).toEqual({ first: 1_500, rate: 100 })
  })

  it('counts the second in which the first words waited at the relay', () => {
    expect(speedOfReply(reply(300), { firstMs: 1_500, tookMs: 3_500, trace: trace({ way: WAY_RELAY }) })).toEqual({ first: 1_500, rate: 100 })
  })

  it.each([['is short', 20, 2_900], ['came all at once', 300, 900]])('has no rate when it %s', (_what, output, tookMs) => {
    expect(speedOfReply(reply(output), { firstMs: 900, tookMs, trace: trace() })).toEqual({ first: 900, rate: null })
  })

  it.each([
    ['does not say when it began', 0, 0, trace()],
    ['ended before it began', 2_000, 1_000, trace()],
    ['began after more than an hour', 3_600_001, 3_600_002, trace()],
    ['was cut short', 900, 2_900, trace({ isWhole: false })],
    ['is tool calls alone', 900, 2_900, trace({ text: 0 })],
    ['has a trace that cannot be read', 900, 2_900, NO_TRACE],
  ])('is none when it %s', (_what, firstMs, tookMs, seen) => {
    expect(speedOfReply(reply(300), { firstMs, tookMs, trace: seen })).toBeNull()
  })
})

describe('the speed of a person', () => {
  it('is the median of both figures, and none without a reply that was timed', () => {
    expect(speedOf([])).toBeNull()
    expect(speedOf([{ first: 900, rate: null }])).toEqual({ firstTokenMs: 900 })
    expect(speedOf([{ first: 9_000, rate: 50.4 }, { first: 1_000, rate: null }, { first: 2_000, rate: 900 }, { first: 1_500, rate: 80 }]))
      .toEqual({ firstTokenMs: 1_500, tokensPerSecond: 80 })
  })

  it('is kept of the last replies whose slip was taken, and read back', async () => {
    const made = shared(await freshState())
    const one = credential(made.value.id)
    const slip = (seq: number): Slip => ({
      consumer: mint(65), sharer: mint(32), place: one.id, space: made.value.id, created: NOW * 1000, seq,
      state: ACCEPTED, reason: 0, firstMs: seq * 100, tookMs: seq * 100 + 1_000, trace: trace(), line: mint(32), at: NOW, signature: mint(64),
    })
    const line = (seq: number): BillLine => ({ ...reply(50), seq, id: mint(16), row: mint(16), micros: 1, started: 1, ended: 2, request: mint(32), reply: 1 })
    const count = SPEEDS_KEPT + 2
    const rows = Array.from({ length: count }, (_, at) => ({ line: line(at + 1), slip: slip(at + 1) }))
    const signedTo = (seq: number): ShareState =>
      ({ ...made.state, credentials: [{ ...one, ledger: { created: NOW * 1000, signed: seq === 0 ? null : slip(seq), lines: [] } }] })
    const after = withSpeeds(signedTo(0), signedTo(count), one.id, rows)
    expect(after.credentials[0]!.speeds).toHaveLength(SPEEDS_KEPT)
    expect(after.credentials[0]!.speeds!.at(-1)).toEqual({ first: count * 100, rate: 50 })
    // Only what this change took.
    expect(withSpeeds(signedTo(count - 1), signedTo(count), one.id, rows).credentials[0]!.speeds).toEqual([{ first: count * 100, rate: 50 }])
    const same = signedTo(count)
    expect(withSpeeds(same, same, one.id, rows)).toBe(same)
    const stored = readShareState(JSON.parse(JSON.stringify({ ...after, credentials: after.credentials.map(row => ({ ...row, ledger: null })) })))!
    expect(stored.credentials[0]!.speeds).toEqual(after.credentials[0]!.speeds)
  })

  it('leaves out what cannot be read', () => {
    expect(readSpeeds([null, 7, { first: -1, rate: 2 }, { first: 5, rate: 'x' }, { first: 6, rate: 7 }])).toEqual([{ first: 5, rate: null }, { first: 6, rate: 7 }])
  })
})
