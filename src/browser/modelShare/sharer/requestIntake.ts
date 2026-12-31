/**
 * Contract: turns a `streamStart` payload into the request it stands for
 * (F-47): one that came in pieces is put together, one that came as a change
 * is rebuilt, and the whole is read in the closed format, checked for size and
 * kept for the next change. Until then nothing is reserved or sent.
 */
import { wireError } from '../../runtimeProtocol'
import { utf8 } from '../bytes'
import { createRequestBases, type RequestBasesLimits } from '../delta/requestBases'
import { rebuildRequest, requestBase, type RebuiltRequest } from '../delta/requestDelta'
import { isStreamStartDelta, isStreamStartPiece, type ModelShareStreamStartAnswer, type ModelShareStreamStartDelta, type ShareRefusal } from '../wire'
import { requestNumbers } from '../bill/trace'
import { createPieceCollector } from './pieceCollector'
import { readShareRequest, type ShareRequest } from './requestReader'

export type RequestIntakeLimits = {
  /** Largest payload as JSON. */
  requestBytes: number
  /** UTF-8 bytes of unfinished requests kept for everyone. */
  piecesBytes: number
  /** How long an unfinished request waits for its next piece. */
  pieceIdleMs: number
  /** What is kept of each person's requests; absent: the usual limits. */
  bases?: RequestBasesLimits
}

export type RequestIntake = {
  /** The request, the hash of its JSON, what a trace counts of it and whether it was kept, or what to answer instead. */
  take(credentialId: string, payload: unknown): Promise<{ request: ShareRequest; hash: string; counted: number[]; kept: boolean } | { answer: ModelShareStreamStartAnswer } | { refusal: ShareRefusal }>
  /** Someone's access may be over: what is kept of theirs goes. */
  peopleChanged(): void
  dispose(): void
}

export function createRequestIntake(limits: RequestIntakeLimits, hasAccess: (credentialId: string) => boolean): RequestIntake {
  const bases = createRequestBases(limits.bases)
  const pieces = createPieceCollector({ requestBytes: limits.requestBytes, totalBytes: limits.piecesBytes, idleMs: limits.pieceIdleMs })
  let disposed = false

  /** The whole request a change stands for; null when it has to be sent whole. */
  const rebuild = async (credentialId: string, delta: ModelShareStreamStartDelta): Promise<RebuiltRequest | 'too_large' | null> => {
    const base = bases.find(credentialId, delta.base)
    if (!base) return null
    const rebuilt = await rebuildRequest(base, delta, limits.requestBytes)
    if (!rebuilt) bases.drop(credentialId, delta.base)
    return rebuilt
  }

  const parsed = (text: string): unknown => {
    try {
      return JSON.parse(text)
    } catch {
      throw wireError('bad_payload', 'not a shared model request')
    }
  }

  return {
    async take(credentialId, sent) {
      let payload = sent
      if (isStreamStartPiece(sent)) {
        const collected = await pieces.collect(credentialId, sent)
        if (collected === 'more') return { answer: { ok: true, more: true } }
        if (collected === 'missing') return { answer: { ok: false, needPieces: true } }
        if (collected === 'too_large') return { refusal: 'request_too_large' }
        if (collected === 'full') return { refusal: 'busy' }
        payload = parsed(collected.text)
      }
      const rebuilt = isStreamStartDelta(payload) ? await rebuild(credentialId, payload) : undefined
      if (rebuilt === null) return { answer: { ok: false, needFull: true } }
      if (rebuilt === 'too_large') return { refusal: 'request_too_large' }
      const encoded = rebuilt ? rebuilt.whole.encoded : utf8(JSON.stringify(payload))
      const whole = rebuilt ? rebuilt.request : payload
      const request = readShareRequest(whole, encoded.byteLength)
      if (!request) throw wireError('bad_payload', 'not a shared model request')
      if (request.bytes > limits.requestBytes) return { refusal: 'request_too_large' }
      const base = rebuilt ? rebuilt.whole : await requestBase(encoded)
      // Hashing takes a moment, in which access may have ended.
      const kept = !disposed && hasAccess(credentialId)
      if (kept) bases.keep(credentialId, base)
      return { request, hash: base.hash, counted: requestNumbers(whole), kept }
    },
    peopleChanged() {
      bases.retain(hasAccess)
      pieces.retain(hasAccess)
    },
    dispose() {
      disposed = true
      bases.clear()
      pieces.clear()
    },
  }
}
