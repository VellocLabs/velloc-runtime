/**
 * Contract: raw DEFLATE for the channel's records (F-47). `inflateRaw` never
 * returns more than `limit` bytes. It feeds the packed data in small slices,
 * counts what comes out, and stops feeding as soon as the limit is passed.
 *
 * Security: the limit bounds what a small record from the other side can make
 * this side allocate. A stream may inflate a whole chunk it was given before
 * anything is read, so the bound comes from how little is fed at a time: a
 * stream takes the next slice only once the output of the one before was
 * read.
 */
import { concatBytes, source } from '../bytes'

/** Packed bytes fed per step; one step inflates to about a megabyte at most. */
export const INFLATE_SLICE_BYTES = 1024

export type InflateResult =
  | { ok: true; bytes: Uint8Array }
  /** `read` is how many inflated bytes had come out, `fed` how many packed bytes had gone in, when it stopped. */
  | { ok: false; reason: 'limit' | 'damaged'; read: number; fed: number }

/** The two ends of a compression or decompression stream. */
export type ByteStreamPair = { readable: ReadableStream<Uint8Array>; writable: WritableStream<BufferSource> }

export async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const pair = new CompressionStream('deflate-raw') as unknown as ByteStreamPair
  const writer = pair.writable.getWriter()
  // Written without waiting to be read, so a full buffer cannot stall the reader below.
  const written = writer
    .write(source(data))
    .then(() => writer.close())
    .then(
      () => true,
      () => false,
    )
  const reader = pair.readable.getReader()
  const chunks: Uint8Array[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  if (!(await written)) throw new Error('deflate failed')
  return concatBytes(...chunks)
}

const inflater = (): ByteStreamPair => new DecompressionStream('deflate-raw') as unknown as ByteStreamPair

/** `makeStream` stands in for the platform's inflater in tests. */
export async function inflateRaw(
  data: Uint8Array,
  limit: number,
  makeStream: () => ByteStreamPair = inflater,
): Promise<InflateResult> {
  const pair = makeStream()
  const writer = pair.writable.getWriter()
  let fed = 0
  let stop = false
  const feeding = (async (): Promise<boolean> => {
    try {
      while (fed < data.byteLength && !stop) {
        const slice = data.subarray(fed, fed + INFLATE_SLICE_BYTES)
        await writer.write(source(slice))
        fed += slice.byteLength
      }
      if (stop) return true
      await writer.close()
      return true
    } catch {
      return false
    }
  })()

  const reader = pair.readable.getReader()
  const chunks: Uint8Array[] = []
  let read = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      read += value.byteLength
      if (read > limit) {
        stop = true
        void writer.abort().catch(() => undefined)
        await reader.cancel().catch(() => undefined)
        await feeding
        return { ok: false, reason: 'limit', read, fed }
      }
      chunks.push(value)
    }
  } catch {
    stop = true
    await feeding
    return { ok: false, reason: 'damaged', read, fed }
  }
  // Data that stops before the stream's end fails the feeding side, not always the reading side.
  if (!(await feeding)) return { ok: false, reason: 'damaged', read, fed }
  return { ok: true, bytes: concatBytes(...chunks) }
}
