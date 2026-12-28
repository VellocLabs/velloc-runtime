/**
 * Contract: messages of any size over a data channel, which takes small ones
 * only (F-47). A part is one byte, 1 for the last of its message and 0 for
 * the others, and then data. The channel keeps the order.
 */
export const PART_BYTES = 64 * 1024

export function* partsOf(message: Uint8Array): Generator<Uint8Array<ArrayBuffer>> {
  const room = PART_BYTES - 1
  for (let from = 0; ; from += room) {
    const data = message.subarray(from, from + room)
    const last = from + room >= message.byteLength
    const part = new Uint8Array(data.byteLength + 1)
    part[0] = last ? 1 : 0
    part.set(data, 1)
    yield part
    if (last) return
  }
}

/** Puts parts together. Answers the message a part completes, null while more is to come; throws on what is no part or too large. */
export function createPartJoiner(maxBytes: number): (part: Uint8Array) => ArrayBuffer | null {
  let held: Uint8Array[] = []
  let bytes = 0
  return part => {
    const last = part[0] === 1
    // An empty part that is not the last would let the list grow without counting.
    if (part.byteLength === 0 || part[0]! > 1 || (!last && part.byteLength === 1)) throw new Error('not a part')
    bytes += part.byteLength - 1
    if (bytes > maxBytes) throw new RangeError('message too large')
    held.push(part.subarray(1))
    if (!last) return null
    const whole = new Uint8Array(bytes)
    let at = 0
    for (const piece of held) {
      whole.set(piece, at)
      at += piece.byteLength
    }
    held = []
    bytes = 0
    return whole.buffer
  }
}
