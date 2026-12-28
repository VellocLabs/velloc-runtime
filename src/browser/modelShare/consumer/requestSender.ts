/**
 * Contract: gets one request to a sharer (F-47): as a change where the sharer
 * kept one to change, in pieces where it is too large for one message, and
 * whole, once, when the sharer says it could not use the change.
 *
 * Nothing runs at the sharer before the last piece, so `PiecesInterrupted`
 * says that the connection went before that and the same `Outgoing` may be
 * sent again; it then goes on after the pieces that arrived. Once the last
 * piece or a request in one message is out, no error allows that.
 */
import { isRuntimeRequestError } from '../../runtimeClient'
import { utf8 } from '../bytes'
import type { RequestBase, RequestBases } from '../delta/requestBases'
import { writeDelta } from '../delta/requestDelta'
import { PIECE_BYTES, inPieces } from '../delta/requestPieces'
import { MODEL_SHARE_STREAM_START_ACTION, type ModelShareStreamStartReply } from '../wire'
import { isMore, isNeedFull, isNeedPieces, readStartReply } from './replyReader'
import type { LiveConnection } from './sharerConnection'

/** Longer than a sharer lets a request wait for its turn. */
const START_TIMEOUT_MS = 60_000

export type Outgoing = {
  person: string
  row: string
  request: Record<string, unknown>
  whole: RequestBase
  /** The next piece the sharer has not confirmed, of the payload with this hash. */
  next?: { message: string; piece: number }
}

export class PiecesInterrupted extends Error {}

async function sendPayload(live: LiveConnection, outgoing: Outgoing, payload: unknown, encoded: Uint8Array, signal: AbortSignal): Promise<unknown> {
  const send = (part: unknown): Promise<unknown> => live.request(MODEL_SHARE_STREAM_START_ACTION, part, { timeoutMs: START_TIMEOUT_MS, signal })
  if (encoded.byteLength <= PIECE_BYTES) return send(payload)
  const pieces = await inPieces(encoded)
  if (!pieces) return { ok: false, refusal: 'request_too_large' }
  const { message } = pieces[0]!
  let piece = outgoing.next?.message === message ? outgoing.next.piece : 1
  for (let restarted = false; ; ) {
    const last = piece === pieces.length
    let answer: unknown
    try {
      answer = await send(pieces[piece - 1])
    } catch (error) {
      if (last || signal.aborted || live.failureOf(error) !== 'sharer_offline') throw error
      throw new PiecesInterrupted()
    }
    if (isNeedPieces(answer) && !restarted) {
      restarted = true
      piece = 1
    } else if (last || !isMore(answer)) return answer
    else piece += 1
    outgoing.next = { message, piece }
  }
}

/** The sharer's answer; null for one that nobody understands. */
export async function sendRequest(live: LiveConnection, outgoing: Outgoing, bases: RequestBases, signal: AbortSignal): Promise<ModelShareStreamStartReply | null> {
  const { person, request, whole } = outgoing
  const delta = writeDelta(bases.of(person), whole, request)
  let answer: unknown = null
  if (delta) {
    try {
      answer = await sendPayload(live, outgoing, delta, utf8(JSON.stringify(delta)), signal)
    } catch (error) {
      // A sharer that went back to a version without changes.
      if (!isRuntimeRequestError(error) || error.code !== 'bad_payload') throw error
      answer = { ok: false, needFull: true }
    }
    if (isNeedFull(answer)) bases.drop(person, delta.base)
  }
  if (!delta || isNeedFull(answer)) answer = await sendPayload(live, outgoing, request, whole.encoded, signal)
  const reply = readStartReply(answer)
  if (reply?.kept) bases.keep(person, whole)
  return reply
}
