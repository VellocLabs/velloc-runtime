/**
 * A session's composer hint on the runtime protocol (F-46); shapes and scope
 * in `composerHint/hintProtocol.ts`. A topic only: the hint is written by the
 * runtime after a turn and read by the session's composer.
 */
import type { TopicId } from '../runtimeProtocol'
import {
  HINT_EVENT,
  HINT_TOPIC_SCOPE,
  hintTopic,
  hintTopicState,
  sessionOfHintTopic,
} from '../../composerHint/hintProtocol'
import { composerHintBoard, type ComposerHintBoard } from '../../composerHint/hintBoard'
import { scopeAllows } from './CapabilityRegistry'
import type { TopicBroker } from './TopicBroker'
import type { ConnectionInfo, SnapshotPage, TopicProvider } from './types'

/** Whether `conn` may see `sessionId`: the session-topic rule. */
const seesSession = (conn: ConnectionInfo, sessionId: string): boolean =>
  conn.scope.sessions === 'all' || conn.scope.sessions.includes(sessionId)

export function registerComposerHintTopic(
  broker: TopicBroker,
  board: ComposerHintBoard = composerHintBoard,
): { publish(sessionId: string): void; dispose(): void } {
  const provider: TopicProvider = {
    matches: (id: TopicId) => sessionOfHintTopic(id) !== null,
    // A capped port sees only what its creator consented to, and never this.
    authorize: (id, conn) => {
      const sessionId = sessionOfHintTopic(id)
      return (
        sessionId !== null &&
        !conn.delegated &&
        scopeAllows(conn.scope.mode, HINT_TOPIC_SCOPE) &&
        seesSession(conn, sessionId)
      )
    },
    async *snapshot(id: TopicId): AsyncIterable<SnapshotPage> {
      const sessionId = sessionOfHintTopic(id)
      if (!sessionId) return
      yield { type: HINT_EVENT, payload: hintTopicState(sessionId, board.read(sessionId)) }
    },
  }
  broker.registerProvider(provider)

  const publish = (sessionId: string): void => {
    let id: TopicId
    try {
      id = hintTopic(sessionId)
    } catch {
      return
    }
    // Nobody is reading: a later subscriber's snapshot reads afresh.
    if (broker.subscribersOf(id).length === 0) return
    broker.publish(id, hintTopicState(sessionId, board.read(sessionId)), { type: HINT_EVENT })
  }
  return { publish, dispose: board.onChange(publish) }
}
