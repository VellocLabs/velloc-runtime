/**
 * Security: a session's composer hint on the runtime protocol (F-46). A
 * client reads the one hint of a session on topic `hint/<sessionId>`
 * (`observe`, and only for a session the connection may see). The topic has
 * no actions: taking the hint is typing it into the composer. The payload is
 * text the session's own model wrote, shown as a suggestion and never run.
 */
import type { ScopeMode, TopicId } from '../browser/runtimeProtocol'

/** The `type` of the snapshot and of every delta. */
export const HINT_EVENT = 'state'

const TOPIC_PREFIX = 'hint/'

export function hintTopic(sessionId: string): TopicId {
  if (!sessionId || sessionId.includes('/')) {
    throw new RangeError(`[protocol] hint topic needs a session id without '/': ${JSON.stringify(sessionId)}`)
  }
  return `${TOPIC_PREFIX}${sessionId}` as TopicId
}

/** The session a hint topic is about, or null for any other id. */
export function sessionOfHintTopic(id: string): string | null {
  if (!id.startsWith(TOPIC_PREFIX)) return null
  const sessionId = id.slice(TOPIC_PREFIX.length)
  return sessionId.length > 0 && !sessionId.includes('/') ? sessionId : null
}

export const HINT_TOPIC_SCOPE: ScopeMode = 'observe'

/** The whole hint state of one session, published on every change. */
export type HintTopicState = {
  sessionId: string
  /** The line to offer, or null when there is none. */
  text: string | null
}

export function hintTopicState(sessionId: string, text: string | null): HintTopicState {
  return { sessionId, text }
}

/** A published payload as the state of `sessionId`, or null for any other shape. */
export function hintStateOfPayload(payload: unknown, sessionId: string): HintTopicState | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null
  const record = payload as Record<string, unknown>
  if (record.sessionId !== sessionId) return null
  return { sessionId, text: typeof record.text === 'string' && record.text.length > 0 ? record.text : null }
}
