/**
 * The last request a watched session's own conversation sent, kept so a later
 * call can go out as its continuation (`QueryModelCallParams.continues`).
 * Nothing is kept for a session nobody watches. In-memory, per realm: one
 * request per session, replaced by the next and dropped with the session.
 */
import type { QueryModelCallParams, SentModelRequest } from './modelCallTypes'

/** The caller tag of a session's own conversation loop. */
export const CONVERSATION_CALLER = 'sdk'

export type WitnessedRequest = {
  /** The call the request was built for. */
  params: QueryModelCallParams
  /** The request as it went out, after every change made to it on the way. */
  sent: SentModelRequest
}

const watched = new Set<string>()
const last = new Map<string, WitnessedRequest>()

/** Start or stop keeping `sessionId`'s last request. Stopping drops it. */
export function watchSessionRequests(sessionId: string, on: boolean): void {
  if (on) {
    watched.add(sessionId)
    return
  }
  watched.delete(sessionId)
  last.delete(sessionId)
}

export function watchesSessionRequests(sessionId: string): boolean {
  return watched.has(sessionId)
}

/**
 * Whether `params` is a request of a session's own conversation: the main
 * loop's caller, not a loop under the session, and not itself a continuation.
 */
function isConversationRequest(params: QueryModelCallParams): boolean {
  return params.querySource === CONVERSATION_CALLER && !params.callContext.agentId && !params.continues
}

/** Keep `payload` as the session's last request when the session is watched. */
export function witnessRequest(params: QueryModelCallParams, payload: Record<string, unknown>): void {
  const sessionId = params.callContext.options.sessionId
  if (!sessionId || !watched.has(sessionId) || !isConversationRequest(params)) return
  last.set(sessionId, { params, sent: { payload } })
}

/** The session's last request, or undefined when none was kept. */
export function lastWitnessedRequest(sessionId: string): WitnessedRequest | undefined {
  return last.get(sessionId)
}

/** The session's last request, no longer kept: a turn's end takes it so an idle session holds no payload. */
export function takeWitnessedRequest(sessionId: string): WitnessedRequest | undefined {
  const kept = last.get(sessionId)
  last.delete(sessionId)
  return kept
}

/** Drop everything kept for `sessionId`. */
export function forgetSessionRequests(sessionId: string): void {
  watched.delete(sessionId)
  last.delete(sessionId)
}
