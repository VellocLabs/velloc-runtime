/**
 * Packed event payloads (P-3): a large `evt` payload as gzip-compressed UTF-8
 * JSON, carried in a blob. Contract: `unpackPayload(await packPayload(x))`
 * deep-equals `JSON.parse(JSON.stringify(x))`; both reject on malformed input.
 */

/** Estimated payload size at or above which the hub packs an event for a client that accepts it. */
export const PACKED_EVENT_MIN_BYTES = 256 * 1024

async function drain(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  let length = 0
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    length += value.byteLength
  }
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

function through(bytes: Uint8Array, transform: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const source = new Blob([bytes as BlobPart]).stream()
  return drain(source.pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array>))
}

/** Never throws synchronously: a failure (an unserializable payload, no compressor) is a rejection. */
export async function packPayload(payload: unknown): Promise<Uint8Array> {
  const json = JSON.stringify(payload ?? null)
  return through(new TextEncoder().encode(json), new CompressionStream('gzip'))
}

export async function unpackPayload(bytes: Uint8Array): Promise<unknown> {
  const json = await through(bytes, new DecompressionStream('gzip'))
  return JSON.parse(new TextDecoder().decode(json))
}
