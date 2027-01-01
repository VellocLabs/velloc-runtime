import { beforeAll, describe, expect, it } from 'vitest'

import { base64UrlDecode, base64UrlEncode } from '../../../browser/modelShare/base64url'
import {
  ACCEPTED, NO_TRACE, REFUSED, ROUTED_PARTS_MAX, ROUTED_RATE_MAX, isRoutedWithin, isSignedBy, partsMicros, readSlip, readStatement, routedParts, signSlip,
  type BillLine, type BillParties, type Slip, type SlipHalf,
} from '../../../browser/modelShare/bill/bill'
import { mostInput } from '../../../browser/modelShare/bill/expected'
import { HISTORY_LIMITS, bookText, createShareHistory, outdated, recordText, type HistoryFiles, type ShareHistory, type SignedRow } from '../../../browser/modelShare/bill/history'
import { lineBytes, lineHash, traceBytes, traceHash } from '../../../browser/modelShare/bill/lines'
import { WAY_DIRECT, WAY_RELAY, createReplyCount, kindOf, placesThatDiffer, requestNumbers, traceOf } from '../../../browser/modelShare/bill/trace'
import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import { billed, billsGone, changeLedger, firstOpen, isSignatureDue, readLedger, statementOf, takeSlip, takeSlipOf, type ShareLedger } from '../../../browser/modelShare/sharer/ledger'
import { standingOf } from '../../../browser/modelShare/sharer/people'
import type { ModelShareChunk } from '../../../browser/modelShare/wire'
import { until } from '../channel/harness'
import { newDeviceKey } from '../../deviceKey/memoryKeys'
import { NOW, credential, freshState, mint, shared } from '../sharer/fixtures'

const PRICE = { input: 1, output: 2, cacheRead: 0.1 }
const CREATED = NOW * 1000
const reply = (input: number, output = 0, price: typeof PRICE = PRICE) => ({
  id: mint(16), row: mint(16), parts: [{ price, tokens: { input, output, cacheRead: 0, cacheWrite: 0 } }],
  started: CREATED, ended: CREATED + 1_000, request: mint(32), reply: 2,
})
const ledgerOf = (...inputs: number[]): ShareLedger => inputs.reduce<ShareLedger | null>((ledger, input) => billed(ledger, CREATED, reply(input)), null)!
const HALF: SlipHalf = { state: ACCEPTED, reason: 0, firstMs: 300, tookMs: 2_000, trace: { v: 1, n: [1, 77, 0, 4] } }

let key: DeviceKey
let parties: BillParties
beforeAll(async () => {
  key = await newDeviceKey()
  parties = { consumer: key.publicText, sharer: base64UrlEncode(new Uint8Array(32).fill(3)), place: mint(16), space: mint(16) }
})
/** The slip for line `seq` of `ledger` as it was first. */
const slipFor = (ledger: ShareLedger, seq: number, half: SlipHalf = HALF): Promise<Slip> =>
  signSlip(key, parties, ledger.created, ledger.lines.find(line => line.seq === seq)!, half, NOW)
/** As the sharer takes a slip whose signature it checked. */
const taken = async (ledger: ShareLedger | null, slip: Slip): Promise<ReturnType<typeof takeSlip>> => {
  const line = firstOpen(ledger)
  return takeSlip(ledger, slip, line && line.seq === slip.seq ? await lineHash(line) : null)
}

describe('a slip', () => {
  it('holds for exactly what was signed, by whom, for whom', async () => {
    const ledger = ledgerOf(10, 20)
    const slip = await slipFor(ledger, 2)
    expect(await isSignedBy(parties, slip)).toBe(true)
    const others: Slip[] = [
      { ...slip, seq: 1 }, { ...slip, at: NOW + 1 }, { ...slip, created: CREATED + 1 }, { ...slip, state: REFUSED, reason: 3 }, { ...slip, firstMs: 301 },
      { ...slip, tookMs: 1 }, { ...slip, line: await lineHash(ledger.lines[0]!) }, { ...slip, trace: { v: 2, n: slip.trace.n } },
      { ...slip, trace: { v: 1, n: [1, 77, 0, 5] } }, { ...slip, trace: { v: 1, n: [1, 77, 0] } }, { ...slip, trace: NO_TRACE },
      { ...slip, sharer: mint(32) }, { ...slip, place: mint(16) }, { ...slip, space: mint(16) },
    ]
    for (const other of others) expect(await isSignedBy(parties, other)).toBe(false)
    expect(await isSignedBy({ ...parties, sharer: mint(32) }, slip)).toBe(false)
    // The same two at another place.
    expect(await isSignedBy({ ...parties, place: mint(16) }, slip)).toBe(false)
    expect(await isSignedBy({ ...parties, space: mint(16) }, slip)).toBe(false)
    const stranger = await newDeviceKey()
    expect(await isSignedBy({ ...parties, consumer: stranger.publicText }, slip)).toBe(false)
  })

  it('is over how the two met, both keys, the place, the space, the line\u2019s number, what is said of it and two hashes, 236 bytes in all', async () => {
    let message = new Uint8Array(0)
    let purpose = ''
    const sign: DeviceKey['sign'] = async (as, over) => {
      ;[purpose, message] = [as, over.slice()]
      return new Uint8Array(64)
    }
    const [, line] = ledgerOf(10, 20).lines as [BillLine, BillLine]
    const half: SlipHalf = { ...HALF, state: REFUSED, reason: 6 }
    await signSlip({ sign }, parties, CREATED, line, half, NOW)
    expect([purpose, message.byteLength, message[0]]).toEqual(['share-slip-v1', 236, 3])
    const part = (from: number, to: number): string => base64UrlEncode(message.slice(from, to))
    expect([part(1, 66), part(66, 98), part(98, 114)]).toEqual([parties.consumer, parties.sharer, parties.place])
    expect(part(114, 130)).toBe(parties.space)
    const view = new DataView(message.buffer)
    expect([130, 138, 148, 156, 228].map(at => Number(view.getBigUint64(at)))).toEqual([CREATED, 2, 300, 2_000, NOW])
    expect([message[146], message[147]]).toEqual([REFUSED, 6])
    expect([part(164, 196), part(196, 228)]).toEqual([await lineHash(line), await traceHash(half.trace)])
  })

  it('survives the wire, and what breaks the format is none', async () => {
    const slip = await slipFor(ledgerOf(10), 1)
    const sent = JSON.parse(JSON.stringify(slip)) as Slip
    expect(readSlip({ ...sent, note: 'x' })).toEqual(slip)
    expect(readSlip({ ...sent, state: REFUSED, reason: 2 })).not.toBeNull()
    const broken = [
      { seq: 0 }, { seq: 2 ** 40 + 1 }, { signature: 'AA' }, { created: 'x' }, { consumer: 'AA' }, { sharer: undefined }, { place: 'AA' }, { space: 'AA' }, { space: undefined }, { line: 'AA' },
      { state: 0 }, { state: 3 }, { reason: 1 }, { state: REFUSED }, { reason: 256, state: REFUSED }, { firstMs: -1 }, { tookMs: 1.5 }, { at: 'x' },
      { trace: undefined }, { trace: { v: -1, n: [] } }, { trace: { v: 65_536, n: [] } }, { trace: { v: 1, n: [1.5] } }, { trace: { v: 1, n: Array<number>(257).fill(0) } },
    ]
    for (const patch of broken) expect(readSlip({ ...sent, ...patch })).toBeNull()
  })
})

describe('what a slip names a line and a trace by', () => {
  it('is of fixed bytes for each line, with every figure of every part', () => {
    const [line] = ledgerOf(10).lines as [BillLine]
    expect(lineBytes(line).byteLength).toBe(170)
    expect(lineBytes({ ...line, parts: [...line.parts, ...line.parts] }).byteLength).toBe(234)
    const view = new DataView(lineBytes(line).buffer)
    expect([0, 40, 48, 56, 96].map(at => Number(view.getBigUint64(at)))).toEqual([1, line.micros, CREATED, CREATED + 1_000, 2])
    // The tokens, then the price in millionths of a dollar for a million of them; a cache write costs what input does.
    expect([106, 114, 122, 130, 138, 146, 154, 162].map(at => Number(view.getBigUint64(at)))).toEqual([10, 0, 0, 0, 1_000_000, 2_000_000, 100_000, 1_000_000])
  })

  it('is the same for the same line, and another for anything else', async () => {
    const [line] = ledgerOf(10).lines as [BillLine]
    const hash = await lineHash(line)
    expect(base64UrlDecode(hash)!.byteLength).toBe(32)
    expect(await lineHash(JSON.parse(JSON.stringify(line)) as BillLine)).toBe(hash)
    const others: BillLine[] = [
      { ...line, seq: 2 }, { ...line, micros: line.micros + 1 }, { ...line, reply: 3 }, { ...line, started: CREATED + 1 }, { ...line, request: mint(32) },
      { ...line, id: mint(16) }, { ...line, row: mint(16) }, { ...line, parts: [{ ...line.parts[0]!, price: { ...PRICE, cacheRead: 0.2 } }] },
    ]
    for (const other of others) expect(await lineHash(other)).not.toBe(hash)
  })

  it('writes a trace as its version, how many numbers it has, and the numbers, whatever they mean', async () => {
    expect(traceBytes(NO_TRACE)).toEqual(new Uint8Array(4))
    const bytes = traceBytes({ v: 7, n: [1, 2 ** 40] })
    expect(bytes.byteLength).toBe(20)
    const view = new DataView(bytes.buffer)
    expect([view.getUint16(0), view.getUint16(2), Number(view.getBigUint64(4)), Number(view.getBigUint64(12))]).toEqual([7, 2, 1, 2 ** 40])
    const hash = await traceHash({ v: 1, n: [1, 2] })
    expect(await traceHash({ v: 1, n: [1, 2] })).toBe(hash)
    for (const other of [{ v: 2, n: [1, 2] }, { v: 1, n: [1, 3] }, { v: 1, n: [1, 2, 0] }, { v: 1, n: [1] }]) expect(await traceHash(other)).not.toBe(hash)
    // A line is not taken for a trace, nor the other way round.
    expect(await traceHash(NO_TRACE)).not.toBe(await lineHash(ledgerOf(1).lines[0]!))
  })
})

describe('a trace', () => {
  const ask = {
    row: mint(16),
    system: ['Be brief', 'ok'],
    tools: [{ name: 'Read', parameters: { type: 'object' } }],
    thinkingTier: 'high',
    maxOutputTokens: 4_000,
    messages: [
      { role: 'user', content: 'Hi \u4f60' },
      { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool-call', toolCallId: 'a', toolName: 'Read', args: {} }, { type: 'tool-call', toolCallId: 'b', toolName: 'SuperEdit', args: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', result: 'gone', isError: true }, { type: 'tool-result', toolCallId: 'b', toolName: 'SuperEdit', result: [{ type: 'image', image: 'QUJD' }] }] },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c', toolName: 'PowerShell', args: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c', result: 'no', isError: true }] },
      { role: 'user', content: [{ type: 'image', image: 'QUJD' }, 'x'] },
    ],
  }

  it('has a number for every caller it knows, and 0 for any other', () => {
    expect(['sdk', 'agent_tool', 'compact', 'rename_generate_name', 'composer_hint', 'mod_model_fork'].map(kindOf)).toEqual([1, 2, 3, 4, 5, 14])
    expect([kindOf('model_share'), kindOf(undefined), kindOf('toString')]).toEqual([0, 0, 0])
  })

  it('counts a request: its messages, its text, what its tools brought back since the model spoke last, and what was asked for', () => {
    expect(requestNumbers(ask)).toEqual([
      // Six messages; "Hi \u4f60", "ok" and "x"; the three results as JSON.
      6, 9, ['gone', [{ type: 'image', image: 'QUJD' }], 'no'].reduce((sum, result) => sum + JSON.stringify(result).length, 0),
      // One result since the model spoke last, which failed, and was a command line's.
      1, 1, 0, 0, 1,
      2, 10, 1, JSON.stringify(ask.tools).length, 5, 4_000,
    ])
    expect(requestNumbers({ messages: [{ role: 'user', content: 'x' }] })).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(requestNumbers({ messages: [], thinkingTier: 'odd', system: 'abc' }).slice(9)).toEqual([3, 0, 0, 99, 0])
    expect(requestNumbers(null)).toHaveLength(14)
  })

  it('counts a reply as it comes: its words, its calls by kind, and how it ended', () => {
    const count = createReplyCount()
    const call = (toolName: string, args: unknown): ModelShareChunk => ({ type: 'content_block_start', index: 0, content_block: { type: 'tool-call', toolCallId: 't', toolName, args } })
    const chunks: ModelShareChunk[] = [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'hm' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'm' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'long' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: 'Hi' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: ' \u4f60' } },
      call('Read', { path: 'a' }), call('Read', { path: 'a', offset: 3 }), call('SuperEdit', { code: 'x()' }), call('SuperEdit', { code: 'y()', inputs: { find: 'a' } }),
      call('SuperShell', {}), call('PowerShell', {}), call('Agent', {}), call('Grep', {}),
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    ]
    for (const chunk of chunks) count.add(chunk)
    const calls = ['Read{"path":"a"}', 'Read{"path":"a","offset":3}', 'SuperEdit{"code":"x()"}', 'SuperEdit{"code":"y()","inputs":{"find":"a"}}', 'SuperShell{}', 'PowerShell{}', 'Agent{}', 'Grep{}']
    const callBytes = calls.join('').length
    expect(count.numbers(true)).toEqual([6, 3, callBytes, 8, 2, 1, 2, 1, 1, 1, 1, 1, 2, 1, 6, 12])
    expect(count.bytes()).toBe(6 + 3 + callBytes)
    expect(count.numbers(false)[13]).toBe(0)
  })

  it('is compared by the sharer in the places it can work out itself', () => {
    const [request, reply] = [requestNumbers(ask), createReplyCount().numbers(true)]
    const trace = traceOf(1, request, 40, reply, WAY_DIRECT)
    expect([trace.v, trace.n.length]).toEqual([2, 35])
    expect(trace.n.slice(0, 3)).toEqual([1, 0, 0])
    expect(placesThatDiffer(trace, request, reply, WAY_DIRECT)).toEqual([])
    // The kind of caller, what it has in common with another and whether it came whole are the consumer\u2019s to say.
    expect(placesThatDiffer(traceOf(9, request, 0, reply, WAY_DIRECT), request, createReplyCount().numbers(false), WAY_DIRECT)).toEqual([])
    // A number that would tell which requests belong together does not belong in it.
    expect(placesThatDiffer({ v: 2, n: trace.n.map((count, at) => (at === 1 || at === 2 ? 7 : count)) }, request, reply, WAY_DIRECT)).toEqual([1, 2])
    const more = request.map((count, at) => (at === 1 ? count + 1 : count))
    expect(placesThatDiffer(trace, more, reply, WAY_DIRECT)).toEqual([4])
    const longer = reply.map((count, at) => (at === 0 || at === 15 ? count + 1 : count))
    expect(placesThatDiffer(trace, request, longer, WAY_DIRECT)).toEqual([18, 33])
    // The sharer knows which connection a request came over.
    expect(trace.n[34]).toBe(WAY_DIRECT)
    expect(placesThatDiffer(trace, request, reply, WAY_RELAY)).toEqual([34])
    // Of a reply that did not come to its end, only the request and the way it took are looked at.
    expect(placesThatDiffer(traceOf(1, request, 0, createReplyCount().numbers(false), WAY_RELAY), more, longer, WAY_RELAY)).toEqual([4])
    expect(placesThatDiffer(traceOf(1, request, 0, createReplyCount().numbers(false), WAY_RELAY), more, longer, WAY_DIRECT)).toEqual([4, 34])
    // One of another version, or with other places than these, is not read.
    expect(placesThatDiffer({ v: 1, n: trace.n.slice(0, 34) }, request, reply, WAY_DIRECT)).toBeNull()
    expect(placesThatDiffer({ v: 2, n: trace.n.slice(0, 34) }, request, reply, WAY_DIRECT)).toBeNull()
    expect(placesThatDiffer(NO_TRACE, request, reply, WAY_DIRECT)).toBeNull()
  })
})

describe('a statement', () => {
  it('has lines that follow the last slip, each with all that is said of a reply', async () => {
    const whole = ledgerOf(1, 2, 3)
    const ledger = (await taken(whole, await slipFor(whole, 1))) as ShareLedger
    const other = await slipFor(ledgerOf(7), 1)
    const statement = statementOf(ledgerOf(1, 2))!
    expect(readStatement(JSON.parse(JSON.stringify(statement)))).toEqual(statement)
    expect(ledger.signed?.seq).toBe(1)
    expect(readStatement(JSON.parse(JSON.stringify(statementOf(ledger))))).toEqual(statementOf(ledger))
    expect(readStatement({ ...statement, lines: statement.lines.slice(1) })).toBeNull()
    expect(readStatement({ ...statement, signed: { ...other, created: CREATED + 1 } })).toBeNull()
    for (const patch of [{ request: 'AA' }, { started: -1 }, { ended: undefined }, { reply: 1.5 }]) {
      expect(readStatement({ ...statement, lines: [{ ...statement.lines[0], ...patch }, statement.lines[1]] })).toBeNull()
    }
  })
})

describe('what the sharer keeps', () => {
  it('takes a slip for the first line that has none, and keeps the later ones', async () => {
    const ledger = ledgerOf(10, 20, 30)
    const first = (await taken(ledger, await slipFor(ledger, 1))) as ShareLedger
    expect(first.signed).toMatchObject({ seq: 1 })
    expect(first.lines.map(({ seq }) => seq)).toEqual([2, 3])
    // The same again changes nothing, and one for a line further on waits for those before it.
    expect(await taken(first, await slipFor(ledger, 1))).toBe(first)
    expect(await taken(first, await slipFor(ledger, 3))).toBe(first)
    expect(billed(first, 1, reply(5))!.lines.map(({ seq }) => seq)).toEqual([2, 3, 4])
    const second = (await taken(first, await slipFor(ledger, 2, { ...HALF, state: REFUSED, reason: 4 }))) as ShareLedger
    // Whether the person accepts a line is theirs to say.
    expect(second).toMatchObject({ signed: { seq: 2, state: REFUSED, reason: 4 }, lines: [{ seq: 3 }] })
  })

  it('does not take a slip for another line, another bill, or one that names other figures', async () => {
    const ledger = ledgerOf(10, 20)
    const slip = await slipFor(ledger, 1)
    expect(await taken(ledger, { ...slip, created: CREATED + 1 })).toBe(ledger)
    // The hash is of what was stated here: a slip that names anything else is for nothing.
    expect(takeSlip(ledger, slip, null)).toBe(ledger)
    expect(takeSlip(ledger, slip, await lineHash(ledger.lines[1]!))).toBe(ledger)
    expect(takeSlip(ledger, { ...slip, line: await lineHash({ ...ledger.lines[0]!, micros: 1 }) }, await lineHash(ledger.lines[0]!))).toBe(ledger)
    expect(takeSlip(ledger, slip, await lineHash(ledger.lines[0]!))).not.toBe(ledger)
  })

  it('knows when its record is an older one, and has none when it is lost', async () => {
    const whole = ledgerOf(10, 20, 30)
    const slip = await slipFor(whole, 3)
    expect(await taken(null, slip)).toBeNull()
    expect(await taken(ledgerOf(10), slip)).toBe('behind')
    const { state, value } = shared(await freshState())
    const [ada, bob] = [credential(value.id), credential(value.id, { ledger: ledgerOf(10) })]
    const both = { ...state, credentials: [ada, bob] }
    // While nothing hangs on it the older record makes way for a new bill; once it does, nothing more is served.
    expect(takeSlipOf(both, bob.id, slip, null, false).credentials[1]).toMatchObject({ ledger: null, billLost: false })
    expect(takeSlipOf(both, bob.id, slip, null, true).credentials[1]).toMatchObject({ ledger: bob.ledger, billLost: true })
  })

  it('tells which bills a change ended while lines of theirs had no slip', async () => {
    const { state, value } = shared(await freshState())
    const open = ledgerOf(10, 20)
    const [ada, bob] = [credential(value.id, { ledger: open, deviceKey: mint(65) }), credential(value.id, { ledger: ledgerOf(10) })]
    const both = { ...state, credentials: [ada, bob] }
    expect(billsGone(both, both)).toEqual([])
    const without = { ...both, credentials: [{ ...ada, deviceKey: null, ledger: null }, bob] }
    // With the key of the computer it was with, which the person's place may have no more.
    expect(billsGone(both, without)).toEqual([{ credentialId: ada.id, consumer: ada.deviceKey, ledger: open }])
    // Another bill in its place is as good as none; a slip for one of its lines is not.
    expect(billsGone(both, { ...both, credentials: [{ ...ada, ledger: { ...open, created: open.created + 1 } }, bob] })).toHaveLength(1)
    expect(billsGone(both, { ...both, credentials: [{ ...ada, ledger: { ...open, lines: open.lines.slice(1) } }, bob] })).toEqual([])
    // Nothing was open on it.
    expect(billsGone({ ...both, credentials: [{ ...ada, ledger: { ...open, lines: [] } }] }, without)).toEqual([])
  })

  it('wants a signature once more than a twentieth of the day is open, or too many replies are', () => {
    // A dollar a day: five cents.
    expect(isSignatureDue(null, 10_000)).toBe(false)
    expect(isSignatureDue(ledgerOf(50_000), 10_000)).toBe(false)
    expect(isSignatureDue(ledgerOf(50_000, 1), 10_000)).toBe(true)
    expect(isSignatureDue(ledgerOf(...Array<number>(100).fill(1)), 10_000)).toBe(true)
  })

  it('has no line for a reply that used nothing', () => {
    expect(billed(null, CREATED, reply(0))).toBeNull()
  })

  it('comes back from disk as it was, and not at all when it is not whole', async () => {
    const whole = ledgerOf(1, 2)
    const ledger = (await taken(whole, await slipFor(whole, 1))) as ShareLedger
    const stored = JSON.parse(JSON.stringify(ledger)) as ShareLedger
    expect(readLedger(stored)).toEqual(ledger)
    // The last slip is worth keeping without the lines after it.
    const broken = [{ ...stored.lines[0], seq: 5 }]
    expect(readLedger({ ...stored, lines: broken })).toEqual({ ...ledger, lines: [] })
    expect(readLedger({ ...stored, signed: null, lines: broken })).toBeNull()
    expect(readLedger(undefined)).toBeNull()
  })

  it('begins anew when what is on disk is a bill of an earlier form', () => {
    const earlier = { created: CREATED, signed: { ...parties, created: CREATED, seq: 1, micros: 10, floor: 0, refused: 0, refusedMicros: 0, root: mint(32), at: NOW, signature: base64UrlEncode(new Uint8Array(64)) }, lines: [] }
    expect(readLedger(earlier)).toBeNull()
    expect(readLedger({ created: CREATED, signed: null, lines: [{ seq: 1, id: mint(16), row: mint(16), parts: [], micros: 0 }] })).toBeNull()
  })

  it('says that a bill the person signed for is not here, and leaves the others alone', async () => {
    const { state, value } = shared(await freshState())
    const [ada, bob] = [credential(value.id), credential(value.id, { ledger: ledgerOf(10) })]
    const both = { ...state, credentials: [ada, bob] }
    const slip = await slipFor(ledgerOf(10), 1)
    for (const isEnforced of [true, false]) {
      expect(takeSlipOf(both, ada.id, slip, null, isEnforced).credentials).toEqual([{ ...ada, billLost: true }, bob])
      expect(takeSlipOf(both, bob.id, slip, null, isEnforced).credentials[1]).toMatchObject({ billLost: false })
    }
    expect(standingOf(takeSlipOf(both, ada.id, slip, null, true), { ...ada, billLost: true }, NOW)).toBe('paused')
  })

  it('is one person\u2019s alone', async () => {
    const { state, value } = shared(await freshState())
    const [ada, bob] = [credential(value.id), credential(value.id)]
    const next = changeLedger({ ...state, credentials: [ada, bob] }, bob.id, () => ledgerOf(1))
    expect(next.credentials.map(({ ledger }) => ledger?.lines.length ?? 0)).toEqual([0, 1])
  })
})

describe('the lines kept with their slips', () => {
  const DAY = 24 * 60 * 60 * 1000
  const memory = (): { files: HistoryFiles; stored: Map<string, string>; writes: string[] } => {
    const stored = new Map<string, string>()
    const writes: string[] = []
    return {
      stored,
      writes,
      files: {
        list: async () => [...stored.keys()],
        read: async name => stored.get(name) ?? null,
        append: async (name, text) => {
          writes.push(name)
          stored.set(name, (stored.get(name) ?? '') + text)
        },
        remove: async name => void stored.delete(name),
      },
    }
  }
  const quick = { ...HISTORY_LIMITS, writeAfterMs: 5 }
  const rowsOf = (text: string): Record<string, unknown>[] => text.trim().split('\n').map(row => JSON.parse(row) as Record<string, unknown>)

  it('are one JSON object to a row: the bill once, then each line with what the person said of it and their signature', async () => {
    const { files, stored } = memory()
    const history = createShareHistory(files, 'sharer', () => CREATED, () => undefined, quick)
    const ledger = ledgerOf(10, 20)
    const [first, second] = [await slipFor(ledger, 1), await slipFor(ledger, 2, { ...HALF, state: REFUSED, reason: 6 })]
    history.add(CREATED, ledger.lines[0]!, first)
    history.add(CREATED, ledger.lines[1]!, second, { differs: [4, 18] })
    await history.settled()
    const day = new Date(CREATED).toISOString().slice(0, 10)
    expect([...stored.keys()]).toEqual([`sharer-${day}-1.jsonl`])
    const rows = rowsOf(stored.get(`sharer-${day}-1.jsonl`)!)
    expect(rows).toEqual([
      { book: { k: 1, pair: 3, ...parties, created: CREATED } },
      { k: 1, a: ledger.lines[0], b: { state: ACCEPTED, reason: 0, firstMs: 300, tookMs: 2_000, at: NOW, trace: HALF.trace }, sig: first.signature },
      { k: 1, a: ledger.lines[1], b: { state: REFUSED, reason: 6, firstMs: 300, tookMs: 2_000, at: NOW, trace: HALF.trace }, sig: second.signature, differs: [4, 18] },
    ])
    expect(rowsOf(bookText(3, parties, CREATED))[0]).toEqual({ book: { k: 3, pair: 3, ...parties, created: CREATED } })
    expect(rowsOf(recordText(2, ledger.lines[0]!, first, { unchecked: true }))[0]).toMatchObject({ k: 2, unchecked: true })
  })

  it('go on in the day\u2019s file after a restart, with another bill under a number of its own', async () => {
    const { files, stored } = memory()
    const ledger = ledgerOf(10, 20)
    const before = createShareHistory(files, 'consumer', () => CREATED, () => undefined, quick)
    before.add(CREATED, ledger.lines[0]!, await slipFor(ledger, 1))
    await before.settled()
    const after = createShareHistory(files, 'consumer', () => CREATED, () => undefined, quick)
    after.add(CREATED, ledger.lines[1]!, await slipFor(ledger, 2))
    after.add(CREATED + 5, ledger.lines[1]!, await slipFor(ledger, 2))
    await after.settled()
    expect(stored.size).toBe(1)
    const rows = rowsOf([...stored.values()][0]!)
    expect(rows.map(row => ('book' in row ? `book ${(row.book as { k: number }).k}` : `line ${String(row.k)}`))).toEqual(['book 1', 'line 1', 'line 1', 'book 2', 'line 2'])
  })

  it('begin a new file when one is full or the day is over, and drop the files of more than a month ago', async () => {
    const { files, stored } = memory()
    let now = CREATED
    const old = `sharer-${new Date(CREATED - 31 * DAY).toISOString().slice(0, 10)}-1.jsonl`
    const recent = `sharer-${new Date(CREATED - 29 * DAY).toISOString().slice(0, 10)}-1.jsonl`
    stored.set(old, '{}\n')
    stored.set(recent, '{}\n')
    stored.set('consumer-2020-01-01-1.jsonl', '{}\n')
    const history = createShareHistory(files, 'sharer', () => now, () => undefined, { ...quick, fileBytes: 600 })
    const ledger = ledgerOf(10, 20, 30)
    for (const seq of [1, 2]) history.add(CREATED, ledger.lines[seq - 1]!, await slipFor(ledger, seq))
    await history.settled()
    const day = new Date(CREATED).toISOString().slice(0, 10)
    expect([...stored.keys()].sort()).toEqual(['consumer-2020-01-01-1.jsonl', recent, `sharer-${day}-1.jsonl`, `sharer-${day}-2.jsonl`].sort())
    // Each file says which bill its lines are of.
    expect(rowsOf(stored.get(`sharer-${day}-2.jsonl`)!).map(row => Object.keys(row)[0])).toEqual(['book', 'k'])
    now += DAY
    history.add(CREATED, ledger.lines[2]!, await slipFor(ledger, 3))
    await history.settled()
    expect(stored.has(`sharer-${new Date(now).toISOString().slice(0, 10)}-1.jsonl`)).toBe(true)
  })

  it('says what could not be written, and writes it with the next one', async () => {
    const { files, stored } = memory()
    const logged: string[] = []
    let fails = true
    const flaky: HistoryFiles = { ...files, append: async (name, text) => (fails ? Promise.reject(new Error('disk')) : files.append(name, text)) }
    const history = createShareHistory(flaky, 'sharer', () => CREATED, message => logged.push(message), quick)
    const ledger = ledgerOf(10, 20)
    history.add(CREATED, ledger.lines[0]!, await slipFor(ledger, 1))
    await history.settled()
    expect(logged).toHaveLength(1)
    fails = false
    history.add(CREATED, ledger.lines[1]!, await slipFor(ledger, 2))
    await history.settled()
    expect(rowsOf([...stored.values()][0]!).map(row => (row.a as BillLine | undefined)?.seq)).toEqual([undefined, 1, 2])
  })

  it('are written once the disk takes them again, also when so many waited that some were given up', async () => {
    const { files, stored } = memory()
    let fails = true
    const flaky: HistoryFiles = { ...files, append: async (name, text) => (fails ? Promise.reject(new Error('disk')) : files.append(name, text)) }
    const history = createShareHistory(flaky, 'sharer', () => CREATED, () => undefined, { ...quick, fileBytes: 10 * 1024 * 1024 })
    const ledger = ledgerOf(10)
    const slip = await slipFor(ledger, 1)
    for (let row = 0; row < 1_000; row += 1) history.add(CREATED, ledger.lines[0]!, slip)
    await history.settled()
    fails = false
    // The row itself has no room any more; those that wait are written by it.
    history.add(CREATED, ledger.lines[0]!, slip)
    await until(() => expect(stored.size).toBe(1))
    expect(rowsOf([...stored.values()][0]!)).toHaveLength(1_001)
  })

  it('are written with those that are to be on the disk at once, also when so many waited that there was no room', async () => {
    const { files, stored } = memory()
    let fails = true
    const flaky: HistoryFiles = { ...files, append: async (name, text) => (fails ? Promise.reject(new Error('disk')) : files.append(name, text)) }
    const history = createShareHistory(flaky, 'sharer', () => CREATED, () => undefined, { ...quick, writeAfterMs: 60_000, fileBytes: 10 * 1024 * 1024 })
    const ledger = ledgerOf(10)
    const row: SignedRow = { line: ledger.lines[0]!, slip: await slipFor(ledger, 1), note: null }
    for (let at = 0; at < 1_000; at += 1) history.addUnsigned(CREATED, parties, row.line)
    expect(await history.put(CREATED, [row])).toBe(0)
    fails = false
    expect(await history.put(CREATED, [row])).toBe(1)
    expect(rowsOf([...stored.values()][0]!)).toHaveLength(1_002)
  })

  it('are not written twice when the disk took some of them and then failed', async () => {
    const { files, stored } = memory()
    let most = 0
    const short: HistoryFiles = {
      ...files,
      async append(name, text) {
        await files.append(name, text.split('\n').slice(0, most).join('\n'))
        throw new Error('full')
      },
    }
    const ledger = ledgerOf(10, 20, 30, 40)
    const rows = await Promise.all(ledger.lines.map(async (line, at): Promise<SignedRow> => ({ line, slip: await slipFor(ledger, at + 1), note: null })))
    // The bill and two rows, the second without the end of its line.
    most = 3
    expect(await createShareHistory(short, 'sharer', () => CREATED, () => undefined, quick).put(CREATED, rows)).toBe(2)
    expect(await createShareHistory(files, 'sharer', () => CREATED, () => undefined, quick).put(CREATED, rows.slice(2))).toBe(2)
    expect(rowsOf([...stored.values()][0]!).map(row => (row.a as BillLine | undefined)?.seq)).toEqual([undefined, 1, 2, 3, 4])
  })

  it('name their bill anew when another one was given the same number after it', async () => {
    const { files, stored } = memory()
    const ledger = ledgerOf(10)
    const row: SignedRow = { line: ledger.lines[0]!, slip: await slipFor(ledger, 1), note: null }
    const name = `sharer-${new Date(CREATED).toISOString().slice(0, 10)}-1.jsonl`
    stored.set(name, `${bookText(1, parties, CREATED)}\n${bookText(1, parties, CREATED + 5)}\n`)
    const history = createShareHistory(files, 'sharer', () => CREATED, () => undefined, quick)
    expect(await history.put(CREATED, [row])).toBe(1)
    expect(await history.put(CREATED + 5, [row])).toBe(1)
    expect(rowsOf(stored.get(name)!).slice(2).map(({ book, k }) => (book as { k: number; created: number } | undefined) ?? k)).toMatchObject([{ k: 2, created: CREATED }, 2, 1])
  })

  it('stay when another runtime of the same key writes too, each bill under one number', async () => {
    const { files, stored } = memory()
    const [one, other] = [0, 1].map(() => createShareHistory(files, 'sharer', () => CREATED, () => undefined, quick)) as [ShareHistory, ShareHistory]
    const ledger = ledgerOf(10, 20, 30)
    const slips = await Promise.all([1, 2, 3].map(seq => slipFor(ledger, seq)))
    one.add(CREATED, ledger.lines[0]!, slips[0]!)
    await one.settled()
    other.add(CREATED + 5, ledger.lines[1]!, slips[1]!)
    await other.settled()
    one.add(CREATED, ledger.lines[2]!, slips[2]!)
    await one.settled()
    const rows = rowsOf([...stored.values()][0]!)
    expect(rows.map(row => ('book' in row ? `book ${(row.book as { k: number }).k}` : `line ${(row.a as BillLine).seq} of ${String(row.k)}`)))
      .toEqual(['book 1', 'line 1 of 1', 'book 2', 'line 2 of 2', 'line 3 of 1'])
  })

  it('are on the disk once it is closed, and nothing is written after that', async () => {
    const { files, stored, writes } = memory()
    const history = createShareHistory(files, 'sharer', () => CREATED, () => undefined, { ...quick, writeAfterMs: 60_000 })
    const ledger = ledgerOf(10, 20)
    history.add(CREATED, ledger.lines[0]!, await slipFor(ledger, 1))
    await history.close()
    expect(rowsOf([...stored.values()][0]!)).toHaveLength(2)
    history.add(CREATED, ledger.lines[1]!, await slipFor(ledger, 2))
    await history.settled()
    expect(writes).toHaveLength(1)
  })

  it('are on the disk at once when that is asked for, and the answer says when they are not', async () => {
    const { files, stored } = memory()
    let fails = false
    const flaky: HistoryFiles = { ...files, append: async (name, text) => (fails ? Promise.reject(new Error('disk')) : files.append(name, text)) }
    const history = createShareHistory(flaky, 'sharer', () => CREATED, () => undefined, { ...quick, writeAfterMs: 60_000 })
    const ledger = ledgerOf(10, 20, 30)
    const rowFor = async (seq: number, note: SignedRow['note'] = null): Promise<SignedRow> => ({ line: ledger.lines[seq - 1]!, slip: await slipFor(ledger, seq), note })
    expect(await history.put(CREATED, [await rowFor(1, { differs: [4] })])).toBe(1)
    expect(rowsOf([...stored.values()][0]!)).toMatchObject([{ book: { k: 1 } }, { k: 1, a: { seq: 1 }, differs: [4] }])
    fails = true
    expect(await history.put(CREATED, [await rowFor(2)])).toBe(0)
    fails = false
    // Whoever asked comes again with the slip, so the row that failed is not written with another.
    expect(await history.put(CREATED, [await rowFor(3)])).toBe(1)
    expect(rowsOf([...stored.values()][0]!).map(row => (row.a as BillLine | undefined)?.seq)).toEqual([undefined, 1, 3])
    await history.close()
    expect(await history.put(CREATED, [await rowFor(2)])).toBe(0)
    expect(rowsOf([...stored.values()][0]!)).toHaveLength(3)
  })

  it('that come together are written together, and the answer says how many are on the disk when it gives out', async () => {
    const { files, stored, writes } = memory()
    let left = 1
    const full: HistoryFiles = { ...files, append: async (name, text) => ((left -= 1) < 0 ? Promise.reject(new Error('full')) : files.append(name, text)) }
    const ledger = ledgerOf(...Array.from({ length: 50 }, () => 10))
    const rows = await Promise.all(ledger.lines.map(async (line, at): Promise<SignedRow> => ({ line, slip: await slipFor(ledger, at + 1), note: null })))
    expect(await createShareHistory(full, 'sharer', () => CREATED, () => undefined, quick).put(CREATED, rows)).toBe(50)
    expect(writes).toHaveLength(1)
    // With room for two in a file, the second file is the one that fails.
    stored.clear()
    left = 1
    const small = createShareHistory(full, 'sharer', () => CREATED, () => undefined, { ...quick, fileBytes: 1_200 })
    const kept = await small.put(CREATED, rows)
    expect(kept).toBeGreaterThan(0)
    expect(kept).toBeLessThan(50)
    expect(rowsOf([...stored.values()][0]!).slice(1).map(row => (row.a as BillLine).seq)).toEqual(Array.from({ length: kept }, (_, at) => at + 1))
    left = 1_000
    expect(await small.put(CREATED, rows.slice(kept))).toBe(50 - kept)
    expect([...stored.values()].flatMap(rowsOf).filter(row => 'a' in row)).toHaveLength(50)
  })

  it('stay as they were when a later write is broken off, and go on after it on a line of their own', async () => {
    const { files, stored } = memory()
    let breaksOff = false
    const torn: HistoryFiles = {
      ...files,
      async append(name, text) {
        await files.append(name, breaksOff ? text.slice(0, 40) : text)
        if (breaksOff) throw new Error('the app ended')
      },
    }
    const ledger = ledgerOf(10, 20, 30)
    const rowFor = async (seq: number): Promise<SignedRow> => ({ line: ledger.lines[seq - 1]!, slip: await slipFor(ledger, seq), note: null })
    expect(await createShareHistory(torn, 'sharer', () => CREATED, () => undefined, quick).put(CREATED, [await rowFor(1)])).toBe(1)
    const before = [...stored.values()][0]!
    breaksOff = true
    expect(await createShareHistory(torn, 'sharer', () => CREATED, () => undefined, quick).put(CREATED, [await rowFor(2)])).toBe(0)
    expect([...stored.values()][0]!.startsWith(before)).toBe(true)
    breaksOff = false
    expect(await createShareHistory(torn, 'sharer', () => CREATED, () => undefined, quick).put(CREATED, [await rowFor(2), await rowFor(3)])).toBe(2)
    const lines = [...stored.values()][0]!.trim().split('\n')
    expect(lines).toHaveLength(5)
    expect(() => JSON.parse(lines[2]!) as unknown).toThrow()
    expect([1, 3, 4].map(at => (JSON.parse(lines[at]!) as { k: number; a: BillLine })).map(({ k, a }) => [k, a.seq])).toEqual([[1, 1], [1, 2], [1, 3]])
  })

  it('have a line that was given up without a slip too, under its bill, marked as unsigned', async () => {
    const { files, stored } = memory()
    const history = createShareHistory(files, 'sharer', () => CREATED, () => undefined, quick)
    const ledger = ledgerOf(10, 20)
    const slip = await slipFor(ledger, 2)
    history.addUnsigned(CREATED, parties, ledger.lines[0]!)
    history.add(CREATED, ledger.lines[1]!, slip)
    await history.settled()
    expect(rowsOf([...stored.values()][0]!)).toEqual([
      { book: { k: 1, pair: 3, ...parties, created: CREATED } },
      { k: 1, a: ledger.lines[0], unsigned: true },
      { k: 1, a: ledger.lines[1], b: { state: ACCEPTED, reason: 0, firstMs: 300, tookMs: 2_000, at: NOW, trace: HALF.trace }, sig: slip.signature },
    ])
  })

  it('take no more than so many files, whatever the other side sends', () => {
    const day = new Date(CREATED).toISOString().slice(0, 10)
    const names = Array.from({ length: 12 }, (_, at) => `consumer-${day}-${at + 1}.jsonl`)
    const limits = { keepDays: 30, files: 10 }
    expect(outdated('consumer', [...names].reverse(), CREATED, limits)).toEqual(names.slice(0, 2))
    expect(outdated('sharer', names, CREATED, limits)).toEqual([])
    expect(outdated('consumer', ['shared-providers.json', `consumer-${day}-1.jsonl.tmp`], CREATED + 90 * DAY, limits)).toEqual([])
  })
})

describe('the parts of a router\u2019s reply, as its line states them', () => {
  const sent = (input: number, price: BillLine['parts'][number]['price'] = PRICE) => ({ price, tokens: { input, output: 0, cacheRead: 0, cacheWrite: 0 } })

  it('are as they were when they are few and none is dear', () => {
    const parts = [sent(5), sent(7, { ...PRICE, cacheWrite: ROUTED_RATE_MAX })]
    expect(isRoutedWithin(parts)).toBe(true)
    expect(routedParts(parts)).toEqual(parts)
  })

  it('have no rate above the highest a part may have', () => {
    const dear = [sent(3, { input: 5_000, output: 2, cacheRead: 2_000, cacheWrite: 3_000 }), sent(3, { input: 5_000, output: 1, cacheRead: 1 })]
    expect(isRoutedWithin(dear)).toBe(false)
    const stated = routedParts(dear)
    expect(stated.map(({ price }) => price)).toEqual([
      { input: ROUTED_RATE_MAX, output: 2, cacheRead: ROUTED_RATE_MAX, cacheWrite: ROUTED_RATE_MAX },
      // A cache write without a rate of its own goes on costing what input does.
      { input: ROUTED_RATE_MAX, output: 1, cacheRead: 1 },
    ])
    expect(isRoutedWithin(stated)).toBe(true)
    expect(partsMicros(stated)).toBe(6_000)
  })

  it('are the dearest of too many, in the order they came', () => {
    const inputs = [3, 11, 1, 9, 2, 10, 4, 8, 5, 7, 6]
    const parts = inputs.map(input => sent(input))
    expect(isRoutedWithin(parts)).toBe(false)
    const stated = routedParts(parts)
    expect(stated).toHaveLength(ROUTED_PARTS_MAX)
    expect(stated.map(({ tokens }) => tokens.input)).toEqual([11, 9, 10, 4, 8, 5, 7, 6])
    expect(isRoutedWithin(stated)).toBe(true)
  })
})

describe('the most a request can have been', () => {
  const ask = (content: unknown) => mostInput({ messages: [{ role: 'user', content }] })

  it('is over the count of any model, also where a token is a single character or byte', () => {
    for (const text of ['The quick brown fox. ', '\u8fd9\u662f\u4e00\u53e5\u8bdd', '{"a":[1,2]}', '\u{1f600}']) {
      const long = text.repeat(5_000)
      expect(ask(long)).toBeGreaterThan(new TextEncoder().encode(long).length)
    }
  })

  it('is no more than what was sent and what a provider may add', () => {
    expect(ask('x'.repeat(100_000))).toBeLessThan(111_000)
  })

  it('has no use for the size of a document, whose pages may be read as pictures', () => {
    expect(ask([{ type: 'document', data: 'QUJD', mimeType: 'application/pdf' }])).toBeGreaterThan(2_000_000)
  })

  it('has room for a small picture', () => {
    expect(ask([{ type: 'image', image: 'QUJD', mimeType: 'image/png' }]) - ask([{ type: 'text', text: '' }])).toBeGreaterThan(7_900)
  })
})
