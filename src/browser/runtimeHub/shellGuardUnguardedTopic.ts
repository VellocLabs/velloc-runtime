/**
 * The write guard's unguarded calls on the runtime protocol: the
 * `shellGuard/unguarded` topic (`observe`); shapes in
 * `shellGuard/guardUnguardedProtocol.ts` (F-45 G23).
 */
import type { TopicId } from '../runtimeProtocol'
import { onUnguardedChange, unguardedState, type UnguardedState } from '../../shellGuard/guardUnguarded'
import {
  SHELL_GUARD_UNGUARDED_EVENT,
  SHELL_GUARD_UNGUARDED_TOPIC,
  unguardedStateFor,
} from '../../shellGuard/guardUnguardedProtocol'
import { scopeAllows } from './CapabilityRegistry'
import type { TopicBroker } from './TopicBroker'
import type { SnapshotPage, TopicProvider } from './types'

export function registerShellGuardUnguardedTopic(
  broker: TopicBroker,
): { dispose(): void } {
  const provider: TopicProvider = {
    matches: (id: TopicId) => id === SHELL_GUARD_UNGUARDED_TOPIC,
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'observe'),
    async *snapshot(_id, conn): AsyncIterable<SnapshotPage> {
      yield { type: SHELL_GUARD_UNGUARDED_EVENT, payload: unguardedStateFor(unguardedState(), conn.scope.sessions) }
    },
    project: (_id, conn, evt) => unguardedStateFor(evt.payload as UnguardedState, conn.scope.sessions),
  }
  broker.registerProvider(provider)
  const unwatch = onUnguardedChange(() => {
    if (broker.subscribersOf(SHELL_GUARD_UNGUARDED_TOPIC as TopicId).length === 0) return
    broker.publish(SHELL_GUARD_UNGUARDED_TOPIC as TopicId, unguardedState(), { type: SHELL_GUARD_UNGUARDED_EVENT })
  })
  return { dispose: unwatch }
}
