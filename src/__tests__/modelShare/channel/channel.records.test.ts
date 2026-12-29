import { describe, expect, it, vi } from 'vitest'

import { INFLATE_SLICE_BYTES, deflateRaw, inflateRaw, type ByteStreamPair } from '../../../browser/modelShare/channel/compression'
import {
  FLAG_BINARY,
  FLAG_COMPRESSED,
  FLAG_FINAL,
  createRecordOpener,
  createRecordSealer,
} from '../../../browser/modelShare/channel/records'
import { fill, quiet, scriptedConsumer, text, until } from './harness'

describe('inflating with a limit', () => {
  it('gives back what was deflated', async () => {
    const data = text('round and round '.repeat(500))
    const packed = await deflateRaw(data)
    expect(packed.byteLength).toBeLessThan(data.byteLength)
    expect(await inflateRaw(packed, data.byteLength)).toEqual({ ok: true, bytes: data })
  })

  it('accepts data of exactly the limit and refuses one byte more', async () => {
    const packed = await deflateRaw(new Uint8Array(4096))
    expect((await inflateRaw(packed, 4096)).ok).toBe(true)
    expect(await inflateRaw(packed, 4095)).toMatchObject({ ok: false, reason: 'limit' })
  })

  it('refuses data that inflates far past the limit', async () => {
    const packed = await deflateRaw(new Uint8Array(16 * 1024 * 1024))
    const result = await inflateRaw(packed, 10_000)
    expect(result).toMatchObject({ ok: false, reason: 'limit' })
    if (!result.ok) expect(result.read).toBeLessThan(6 * 1024 * 1024)
  }, 20_000)

  it('stops feeding an inflater that expands each chunk at once, soon after the limit', async () => {
    // Stands for an inflater that turns every chunk it is given into its whole output before any of it is read.
    let produced = 0
    const eager = (): ByteStreamPair =>
      new TransformStream<BufferSource, Uint8Array>({
        transform(chunk, controller) {
          const out = new Uint8Array((chunk as Uint8Array).byteLength * 1000)
          produced += out.byteLength
          controller.enqueue(out)
        },
      }) as unknown as ByteStreamPair
    const packed = new Uint8Array(64 * INFLATE_SLICE_BYTES)
    const result = await inflateRaw(packed, 10_000, eager)
    expect(result).toMatchObject({ ok: false, reason: 'limit' })
    // Fed whole, it would have made 64 MB; fed in slices, a few slices' worth at most.
    if (!result.ok) expect(result.fed).toBeLessThanOrEqual(4 * INFLATE_SLICE_BYTES)
    expect(produced).toBeLessThanOrEqual(4 * INFLATE_SLICE_BYTES * 1000)
  })

  it('gives back everything from such an inflater when it fits', async () => {
    const eager = (): ByteStreamPair =>
      new TransformStream<BufferSource, Uint8Array>({
        transform(chunk, controller) {
          controller.enqueue(new Uint8Array((chunk as Uint8Array).byteLength * 2))
        },
      }) as unknown as ByteStreamPair
    const result = await inflateRaw(new Uint8Array(5 * INFLATE_SLICE_BYTES + 7), 1_000_000, eager)
    expect(result.ok && result.bytes.byteLength).toBe(2 * (5 * INFLATE_SLICE_BYTES + 7))
  })

  it.each([
    ['bytes that are not deflate data', (): Uint8Array => fill(200, 7).map(value => value | 0x06)],
    ['deflate data cut short', async (): Promise<Uint8Array> => (await deflateRaw(text('cut '.repeat(4000)))).slice(0, -4)],
    ['nothing at all', (): Uint8Array => new Uint8Array(0)],
  ])('reports %s as damaged', async (_name, make) => {
    expect(await inflateRaw(await make(), 1_000_000)).toMatchObject({ ok: false, reason: 'damaged' })
  })
})

describe('records', () => {
  const key = fill(32, 40)

  it('opens what was sealed, in order, and nothing out of order', async () => {
    const sealer = await createRecordSealer(key)
    const opener = await createRecordOpener(key)
    const first = await sealer.seal(0, text('first'))
    const second = await sealer.seal(FLAG_BINARY, Uint8Array.of(1, 2, 3))
    expect(first.byteLength).toBe(5 + 18)
    expect(await opener.open(second)).toBeNull()
    expect(await opener.open(first)).toEqual({ flags: 0, data: text('first') })
    expect(await opener.open(first)).toBeNull()
    expect(await opener.open(second)).toEqual({ flags: FLAG_BINARY, data: Uint8Array.of(1, 2, 3) })
  })

  it('does not open with the other direction\u2019s key', async () => {
    const sealer = await createRecordSealer(key)
    const opener = await createRecordOpener(fill(32, 41))
    expect(await opener.open(await sealer.seal(0, text('x')))).toBeNull()
  })
})

describe('what a channel does with records the other side sends', () => {
  const sealerTo = async (consumer: Awaited<ReturnType<typeof scriptedConsumer>>) =>
    createRecordSealer(consumer.keyToConsumer)

  it('delivers text and binary, compressed or not, and an empty text', async () => {
    const consumer = await scriptedConsumer()
    const sealer = await sealerTo(consumer)
    const long = text('long text '.repeat(1000))
    consumer.link.sharer.send(await sealer.seal(0, text('plain')))
    consumer.link.sharer.send(await sealer.seal(FLAG_COMPRESSED, await deflateRaw(long)))
    consumer.link.sharer.send(await sealer.seal(FLAG_BINARY | FLAG_COMPRESSED, await deflateRaw(new Uint8Array(3000))))
    consumer.link.sharer.send(await sealer.seal(0, new Uint8Array(0)))
    await until(() => expect(consumer.seen.messages).toHaveLength(4))
    expect(consumer.seen.messages[0]).toBe('plain')
    expect(consumer.seen.messages[1]).toBe('long text '.repeat(1000))
    expect(new Uint8Array(consumer.seen.messages[2] as ArrayBuffer)).toEqual(new Uint8Array(3000))
    expect(consumer.seen.messages[3]).toBe('')
  })

  it('closes with the limit code when a small record inflates past the limit', async () => {
    const consumer = await scriptedConsumer({ inflateLimit: 50_000 })
    const sealer = await sealerTo(consumer)
    const bomb = await deflateRaw(new Uint8Array(16 * 1024 * 1024))
    expect(bomb.byteLength).toBeLessThan(50_000)
    consumer.link.sharer.send(await sealer.seal(FLAG_COMPRESSED, bomb))
    await until(() => expect(consumer.seen.closes).toHaveLength(1))
    expect(consumer.seen.closes[0]).toEqual({ code: 4412, reason: '', wasClean: false })
    expect(consumer.seen.messages).toEqual([])
    expect(consumer.link.consumer.closeCode).toBe(4412)
  }, 20_000)

  it('closes with the record code on a record larger than one may be', async () => {
    const consumer = await scriptedConsumer()
    const huge = new Uint8Array(1 + 16 * 1024 * 1024 + 1 + 16)
    huge[0] = 0x10
    consumer.link.sharer.send(huge)
    await until(() => expect(consumer.seen.closes).toHaveLength(1))
    expect(consumer.seen.closes[0]).toEqual({ code: 4411, reason: '', wasClean: false })
  }, 20_000)

  it.each([
    ['damaged compressed data', async () => ({ flags: FLAG_COMPRESSED, data: fill(100, 3).map(value => value | 0x06) })],
    ['compressed data cut short', async () => ({ flags: FLAG_COMPRESSED, data: (await deflateRaw(text('cut '.repeat(4000)))).slice(0, -4) })],
    ['a flag it does not know', async () => ({ flags: 0x08, data: text('x') })],
    ['text that is not UTF-8', async () => ({ flags: 0, data: Uint8Array.of(0xff, 0xfe) })],
  ])('closes with the record code on %s', async (_name, make) => {
    const consumer = await scriptedConsumer()
    const sealer = await sealerTo(consumer)
    const { flags, data } = await make()
    consumer.link.sharer.send(await sealer.seal(flags, data))
    await until(() => expect(consumer.seen.closes).toHaveLength(1))
    expect(consumer.seen.closes[0]).toEqual({ code: 4411, reason: '', wasClean: false })
    expect(consumer.seen.messages).toEqual([])
  })

  it('closes with the record code on a message of another type', async () => {
    const consumer = await scriptedConsumer()
    consumer.link.sharer.send(Uint8Array.of(0x02, 1, 2, 3))
    await until(() => expect(consumer.seen.closes).toHaveLength(1))
    expect(consumer.seen.closes[0].code).toBe(4411)
  })

  it('takes a final record as the end, with its reason, and refuses anything after it', async () => {
    const consumer = await scriptedConsumer()
    const sealer = await sealerTo(consumer)
    consumer.link.sharer.send(await sealer.seal(0, text('body')))
    consumer.link.sharer.send(await sealer.seal(FLAG_FINAL, text('quota used up')))
    await until(() => expect(consumer.seen.messages).toEqual(['body']))
    await quiet()
    expect(consumer.seen.closes).toEqual([])
    consumer.link.sharer.close(4420)
    await until(() => expect(consumer.seen.closes).toHaveLength(1))
    expect(consumer.seen.closes[0]).toEqual({ code: 4420, reason: 'quota used up', wasClean: true })

    const second = await scriptedConsumer()
    const secondSealer = await sealerTo(second)
    second.link.sharer.send(await secondSealer.seal(FLAG_FINAL, new Uint8Array(0)))
    second.link.sharer.send(await secondSealer.seal(0, text('after the end')))
    await until(() => expect(second.seen.closes).toHaveLength(1))
    expect(second.seen.closes[0]).toEqual({ code: 4411, reason: '', wasClean: false })
    expect(second.seen.messages).toEqual([])
  })

  it('counts a final record that arrives while this side closes, and delivers nothing', async () => {
    const consumer = await scriptedConsumer()
    const sealer = await sealerTo(consumer)
    const late = await sealer.seal(0, text('late'))
    const final = await sealer.seal(FLAG_FINAL, text('all sent'))
    consumer.socket.close(1000, 'bye')
    consumer.link.consumer.arrive(late)
    consumer.link.consumer.arrive(final)
    await until(() => expect(consumer.seen.closes).toHaveLength(1))
    expect(consumer.seen.closes[0]).toEqual({ code: 1000, reason: 'all sent', wasClean: true })
    expect(consumer.seen.messages).toEqual([])
  })

  it('keeps its own code when a record it was already reading turns out damaged', async () => {
    const consumer = await scriptedConsumer()
    const opener = await createRecordOpener(consumer.keyFromConsumer)
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle)
    const reading = vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce((...given) => {
      consumer.socket.close(1000, 'bye')
      return decrypt(...given)
    })
    try {
      consumer.link.consumer.arrive(Uint8Array.of(0x10, ...fill(60, 9)))
      await until(() => expect(consumer.seen.closes).toHaveLength(1))
    } finally {
      reading.mockRestore()
    }
    expect(consumer.seen.closes[0]).toEqual({ code: 1000, reason: '', wasClean: false })
    const last = consumer.link.sent.consumer.at(-1) as Uint8Array
    expect(await opener.open(last)).toEqual({ flags: FLAG_FINAL, data: text('bye') })
  })

  it.each([
    ['a record that does not open', () => fill(60, 9)],
    ['a text', () => 'not a record'],
    ['a message longer than a record may be', () => 'x'.repeat(17 * 1024 * 1024)],
  ])('still sends its own final record when %s arrives while it closes', async (_name, make) => {
    const consumer = await scriptedConsumer()
    const opener = await createRecordOpener(consumer.keyFromConsumer)
    consumer.socket.close(1000, 'bye')
    consumer.link.consumer.arrive(make())
    await until(() => expect(consumer.seen.closes).toHaveLength(1))
    expect(consumer.seen.closes[0]).toEqual({ code: 1000, reason: '', wasClean: false })
    const last = consumer.link.sent.consumer.at(-1) as Uint8Array
    expect(await opener.open(last)).toEqual({ flags: FLAG_FINAL, data: text('bye') })
  })

  it.each([
    ['far too long', 'a'.repeat(17 * 1024 * 1024), 'a'.repeat(123)],
    ['exactly as long as fits', 'a'.repeat(123), 'a'.repeat(123)],
    ['cut inside a character of two bytes', 'a'.repeat(122) + '\u00e9', 'a'.repeat(122)],
    ['cut inside a character of four bytes', 'a'.repeat(122) + String.fromCodePoint(0x1f600), 'a'.repeat(122)],
  ])('ends with its final record when the reason is %s', async (_name, given, sent) => {
    // Without compression, so the longest reason is over what one record may hold.
    const consumer = await scriptedConsumer({ compressionThreshold: Infinity })
    const opener = await createRecordOpener(consumer.keyFromConsumer)
    consumer.socket.close(1000, given)
    await until(() => expect(consumer.seen.closes).toHaveLength(1))
    expect(consumer.seen.closes[0].code).toBe(1000)
    const last = consumer.link.sent.consumer.at(-1) as Uint8Array
    expect(await opener.open(last)).toEqual({ flags: FLAG_FINAL, data: text(sent) })
  })

  it('sends records the other side can open, compressed above the threshold it was given', async () => {
    const consumer = await scriptedConsumer({ compressionThreshold: 10 })
    const opener = await createRecordOpener(consumer.keyFromConsumer)
    const before = consumer.link.sent.consumer.length
    consumer.socket.send('short')
    consumer.socket.send('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    consumer.socket.close(1000, 'bye')
    await until(() => expect(consumer.link.sent.consumer.length).toBe(before + 3))
    const [short, long, final] = consumer.link.sent.consumer.slice(before) as Uint8Array[]
    expect(await opener.open(short)).toEqual({ flags: 0, data: text('short') })
    const packed = await opener.open(long)
    expect(packed?.flags).toBe(FLAG_COMPRESSED)
    expect(await inflateRaw(packed!.data, 1000)).toEqual({ ok: true, bytes: text('a'.repeat(80)) })
    expect(await opener.open(final)).toEqual({ flags: FLAG_FINAL, data: text('bye') })
  })
})
