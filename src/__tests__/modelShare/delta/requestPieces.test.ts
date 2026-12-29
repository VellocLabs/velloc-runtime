import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { inPieces } from '../../../browser/modelShare/delta/requestPieces'
import { createPieceCollector, type PieceCollector } from '../../../browser/modelShare/sharer/pieceCollector'
import { isStreamStartPiece } from '../../../browser/modelShare/wire'
import { RuntimeRequestError } from '../../../browser/runtimeClient/RuntimeConnection'
import { enveloped, hashOf, pairOf, type Conversation, type Pair } from './pair'

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('cutting', () => {
  it('puts every character in one piece and all of the text in all of them', async () => {
    const text = 'a\u00e9\u4e2d\u{1f600}\ufeff'.repeat(5)
    for (const size of [4, 5, 7, 11]) {
      const pieces = (await inPieces(utf8(text), size))
      if (!pieces) continue
      expect(pieces.map(piece => piece.text).join('')).toBe(text)
      expect(pieces.every(piece => utf8(piece.text).byteLength <= size)).toBe(true)
    }
    expect((await inPieces(utf8(text), 11))?.length).toBeGreaterThan(5)
  })

  it('makes no more pieces than are taken', async () => {
    expect(await inPieces(utf8('x'.repeat(80)), 10)).toHaveLength(8)
    expect(await inPieces(utf8('x'.repeat(81)), 10)).toBeNull()
  })

  it('reads nothing else as a piece', async () => {
    const [piece] = (await inPieces(utf8('x'.repeat(20)), 10))!
    expect(isStreamStartPiece(piece)).toBe(true)
    for (const patch of [{ message: 'x' }, { piece: 0 }, { piece: 3 }, { piece: 1.5 }, { pieces: 1 }, { pieces: 9 }, { text: 1 }, { more: 1 }]) {
      expect(isStreamStartPiece({ ...piece, ...patch })).toBe(false)
    }
  })
})

describe('collecting', () => {
  let collector: PieceCollector
  beforeEach(() => {
    vi.useFakeTimers()
    collector = createPieceCollector({ requestBytes: 40, totalBytes: 50, idleMs: 1_000 })
  })
  afterEach(() => {
    collector.clear()
    vi.useRealTimers()
  })
  const cut = async (text: string) => (await inPieces(utf8(text), 10))!

  it('gives the text with the last piece, also when one comes twice', async () => {
    const [one, two, three] = await cut('0123456789abcdefghijABC')
    expect(await collector.collect('ada', one!)).toBe('more')
    expect(await collector.collect('ada', two!)).toBe('more')
    expect(await collector.collect('ada', two!)).toBe('more')
    expect(await collector.collect('ada', three!)).toEqual({ text: '0123456789abcdefghijABC' })
    expect(await collector.collect('ada', three!)).toBe('missing')
  })

  it('misses what came from another person, was skipped, idled away, was replaced or is not what the hash says', async () => {
    const [one, two, three] = await cut('0123456789abcdefghijABC')
    const [other] = await cut('zzzzzzzzzzzzzzz')
    await collector.collect('ada', one!)
    expect(await collector.collect('bob', two!)).toBe('missing')
    expect(await collector.collect('ada', three!)).toBe('missing')
    await vi.advanceTimersByTimeAsync(1_001)
    expect(await collector.collect('ada', two!)).toBe('missing')
    await collector.collect('ada', one!)
    await vi.advanceTimersByTimeAsync(900)
    expect(await collector.collect('ada', one!)).toBe('more')
    await vi.advanceTimersByTimeAsync(200)
    expect(await collector.collect('ada', two!)).toBe('missing')
    await collector.collect('ada', one!)
    await collector.collect('ada', other!)
    expect(await collector.collect('ada', two!)).toBe('missing')
    await collector.collect('ada', one!)
    await collector.collect('ada', two!)
    expect(await collector.collect('ada', { ...three!, text: 'ABD' })).toBe('missing')
  })

  it('stops at the size of a request and at the memory for all', async () => {
    const large = await cut('x'.repeat(45))
    for (const piece of large.slice(0, 4)) expect(await collector.collect('ada', piece)).toBe('more')
    expect(await collector.collect('ada', large[4]!)).toBe('too_large')
    for (const piece of large.slice(0, 4)) await collector.collect('ada', piece)
    expect(await collector.collect('bob', large[0]!)).toBe('more')
    expect(await collector.collect('bob', large[1]!)).toBe('full')
    collector.retain(person => person !== 'ada')
    expect(await collector.collect('bob', large[0]!)).toBe('more')
    expect(await collector.collect('bob', large[1]!)).toBe('more')
    expect(await collector.collect('ada', large[1]!)).toBe('missing')
  })
})

it('gives the memory of a request that stands still to one that goes on', async () => {
  vi.useFakeTimers()
  try {
    const collector = createPieceCollector({ requestBytes: 40, totalBytes: 50, idleMs: 60_000, stalledMs: 1_000 })
    const pieces = (await inPieces(utf8('x'.repeat(40)), 10))!
    for (const person of ['ada', 'bob']) for (const piece of pieces.slice(0, 2)) await collector.collect(person, piece)
    vi.advanceTimersByTime(600)
    await collector.collect('bob', pieces[2]!)
    // Nobody has stood still for long enough yet.
    expect(await collector.collect('cat', pieces[0]!)).toBe('full')
    vi.advanceTimersByTime(600)
    expect(await collector.collect('cat', pieces[0]!)).toBe('more')
    expect(await collector.collect('ada', pieces[2]!)).toBe('missing')
    expect(await collector.collect('bob', pieces[2]!)).toBe('more')
    collector.clear()
  } finally {
    vi.useRealTimers()
  }
})

describe('a large request', () => {
  const large = (mark: string, bytes = 5 * 1024 * 1024): Conversation['messages'] =>
    [{ role: 'user', content: mark + '"\\\u4e2d'.repeat(bytes / 7) }] as Conversation['messages']
  const lost = (): RuntimeRequestError => new RuntimeRequestError({ code: 'cancelled', message: 'gone' } as never, 'modelShare.streamStart')
  let pair: Pair
  beforeEach(async () => { pair = await pairOf() })
  const piecesOf = (payloads: Record<string, unknown>[]): unknown[] => payloads.map(payload => payload.piece)

  it('arrives as it was, and the next one is a change of it', async () => {
    const sent = await pair.send({ messages: large('a') })
    expect(sent).toMatchObject({ exact: true, failure: null })
    expect(new Set(sent.how)).toEqual(new Set(['piece']))
    expect(sent.payloads.length).toBeGreaterThan(2)
    for (const payload of sent.payloads) expect(utf8(JSON.stringify(payload)).byteLength).toBeLessThan(4.1 * 1024 * 1024)
    const next = await pair.send({ messages: [...large('a'), { role: 'user', content: 'And?' }] as Conversation['messages'] })
    expect(next).toMatchObject({ exact: true, how: ['change'] })
  })

  it('goes in pieces as a change too', async () => {
    await pair.send({ messages: [{ role: 'user', content: 'Hello' }] as Conversation['messages'] })
    const sent = await pair.send({ messages: [{ role: 'user', content: 'Hello' }, ...large('b')] as Conversation['messages'] })
    expect(sent).toMatchObject({ exact: true, failure: null })
    expect(new Set(sent.how)).toEqual(new Set(['piece']))
  })

  it('goes on after the pieces that arrived when the connection goes', async () => {
    let cut = false
    pair.between = async (payload, pass) => {
      const answer = await pass()
      if (payload.piece !== 2 || cut) return answer
      cut = true
      throw lost()
    }
    const sent = await pair.send({ messages: large('c') })
    expect(sent).toMatchObject({ exact: true, failure: null })
    expect(piecesOf(sent.payloads).slice(0, 4)).toEqual([1, 2, 2, 3])
  })

  it('starts again, once, when the sharer has lost the earlier pieces', async () => {
    pair.between = async (payload, pass) => {
      if (payload.piece === 2 && !restarted) {
        restarted = true
        await pair.restart()
      }
      return pass()
    }
    let restarted = false
    const sent = await pair.send({ messages: large('d') })
    expect(sent).toMatchObject({ exact: true, failure: null })
    expect(piecesOf(sent.payloads).slice(0, 4)).toEqual([1, 2, 1, 2])
  })

  it('is not sent again when the connection goes after the last piece', async () => {
    pair.between = async (payload, pass) => {
      const answer = await pass()
      if (payload.piece === payload.pieces) throw lost()
      return answer
    }
    const sent = await pair.send({ messages: large('e') })
    expect(sent.failure).toBe('sharer_offline')
    expect(piecesOf(sent.payloads).filter(piece => piece === 1)).toHaveLength(1)
    expect(pair.provider.calls).toHaveLength(1)
  })

  it('is given up when the connection keeps going away', async () => {
    pair.between = async () => { throw lost() }
    const sent = await pair.send({ messages: large('f') })
    expect(sent.failure).toBe('sharer_offline')
    expect(sent.payloads).toHaveLength(4)
    expect(pair.provider.calls).toHaveLength(0)
  })

  it('waits between its pieces as long as the sharer asks for, and is refused nothing', async () => {
    // About 5 MiB over the limit at a time, paid back in a second or two.
    pair = await pairOf({ upload: { bytesPerSecond: 4 * 1024 * 1024, burstBytes: 1024 } })
    const from = pair.clock.ms
    const realFrom = performance.now()
    const ticking = setInterval(() => { pair.clock.ms = from + performance.now() - realFrom }, 5)
    const waits: unknown[] = []
    pair.between = async (_payload, pass) => {
      const answer = (await pass()) as Record<string, unknown>
      if (answer.more) waits.push(answer.waitSeconds)
      return answer
    }
    const sent = await pair.send({ messages: large('i') })
    clearInterval(ticking)
    expect(sent).toMatchObject({ exact: true, failure: null })
    expect(waits.length).toBe(sent.payloads.length - 1)
    expect(waits.every(seconds => Number(seconds) >= 1)).toBe(true)
  }, 20_000)

  it('is one that is over 2 MiB, not one that is exactly that', async () => {
    const of = (length: number): Conversation => ({ messages: [{ role: 'user', content: 'x'.repeat(length) }] as Conversation['messages'] })
    const { wholeBytes } = await pair.send(of(1))
    const room = 2 * 1024 * 1024 - wholeBytes + 1
    expect((await (await pairOf()).send(of(room))).how).toEqual(['whole'])
    expect((await (await pairOf()).send(of(room + 1))).how).toEqual(['piece', 'piece'])
  })

  it('is busy, not another version, when its pieces are lost again and again', async () => {
    pair.between = async (payload, pass) => (payload.piece === 2 ? { ok: false, needPieces: true } : pass())
    expect((await pair.send({ messages: large('j') })).failure).toBe('busy')
  })

  it('leaves no piece behind when the access ends', async () => {
    const caller = { connectionId: 'c', credentialId: pair.credentialId, signal: new AbortController().signal }
    const message = await hashOf(['some', 'text'])
    expect(await pair.requests().start(caller, enveloped({ message, piece: 1, pieces: 2, text: '["some",' }))).toEqual({ ok: true, more: true })
    const before = pair.state
    pair.state = { ...before, credentials: before.credentials.map(row => ({ ...row, status: 'revoked' as const, endedAt: 1 })) }
    pair.requests().peopleChanged()
    pair.state = before
    expect(await pair.requests().start(caller, enveloped({ message, piece: 2, pieces: 2, text: '"text"]' }))).toEqual({ ok: false, needPieces: true })
  })

  it('counts as one request, and text that is no request is refused', async () => {
    pair = await pairOf({ perMinute: 2 })
    expect((await pair.send({ messages: large('g') })).failure).toBeNull()
    const caller = { connectionId: 'c', credentialId: pair.credentialId, signal: new AbortController().signal }
    const message = await hashOf(['not', 'one'])
    const [one, two] = ['["not",', '"one"]']
    expect(await pair.requests().start(caller, enveloped({ message, piece: 1, pieces: 2, text: one }))).toEqual({ ok: true, more: true })
    await expect(pair.requests().start(caller, enveloped({ message, piece: 2, pieces: 2, text: two }))).rejects.toMatchObject({ code: 'bad_payload' })
    expect((await pair.send({ messages: large('h') })).failure).toBe('busy')
  })
})

describe('two requests at the same time', () => {
  const said = (...lines: string[]): Conversation => ({ messages: lines.map(content => ({ role: 'user', content })) as Conversation['messages'] })
  const first = 'The same beginning. '.repeat(200)

  it('go one after the other, the second as a change of the first', async () => {
    const pair = await pairOf()
    const [, both] = await Promise.all([pair.send(said(first)), pair.send(said(first, 'And more'))])
    expect(both.how).toEqual(['whole', 'change'])
    expect(pair.provider.calls).toHaveLength(2)
  })

  it('do not wait for one that was given up while it was sent', async () => {
    const pair = await pairOf()
    pair.between = () => new Promise(() => undefined)
    const abort = new AbortController()
    const given = pair.send(said('One'), abort.signal)
    await vi.waitFor(() => expect(pair.between).not.toBeNull())
    const next = pair.send(said('Two'))
    pair.between = (payload, pass) => (JSON.stringify(payload).includes('One') ? new Promise(() => undefined) : pass())
    abort.abort()
    await given
    expect((await next).failure).toBeNull()
    expect(pair.provider.calls).toHaveLength(1)
  })
})
