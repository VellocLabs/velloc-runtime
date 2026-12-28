/**
 * Contract: a `streamStart` payload too large for one message, cut into pieces
 * that are put together again in order (F-47). A piece never splits a
 * character. The hash of the whole names the payload the pieces belong to.
 */
import { MODEL_SHARE_PIECES_MAX, type ModelShareStreamStartPiece } from '../wire'
import { requestHash } from './requestDelta'

/** UTF-8 bytes of one piece. Written as a JSON string it may double, and still fits the relay's largest message. */
export const PIECE_BYTES = 2 * 1024 * 1024

/** The pieces of `encoded`, the UTF-8 of a payload's JSON; null when there would be too many. */
export async function inPieces(encoded: Uint8Array, pieceBytes = PIECE_BYTES): Promise<ModelShareStreamStartPiece[] | null> {
  const texts: string[] = []
  // A piece may begin with U+FEFF, which is part of the text.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  for (let from = 0; from < encoded.byteLength; ) {
    if (texts.length === MODEL_SHARE_PIECES_MAX) return null
    let to = Math.min(from + pieceBytes, encoded.byteLength)
    while (to < encoded.byteLength && (encoded[to]! & 0xc0) === 0x80) to -= 1
    texts.push(decoder.decode(encoded.subarray(from, to)))
    from = to
  }
  const message = await requestHash(encoded)
  return texts.map((text, index) => ({ message, piece: index + 1, pieces: texts.length, text }))
}
