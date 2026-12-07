/**
 * `uiState` on the runtime protocol (F-43): `uiState.load`, `uiState.loadSession` and
 * `uiState.put`. Each acts only on the calling connection's own client key (`ConnectionInfo.clientKey`);
 * a connection without one is refused. Session rows are read and written only for sessions the
 * connection may see.
 */
import { wireError } from '../runtimeProtocol'
import {
  UI_STATE_CAPABILITY,
  UI_STATE_CLIENT_SCOPE,
  isUiStateLoadPayload,
  isUiStateLoadSessionPayload,
  isUiStatePutPayload,
  type UiStateLoadPayload,
  type UiStateLoadResult,
  type UiStateLoadSessionPayload,
  type UiStatePutPayload,
} from '../uiState/uiStateProtocol'
import type { UiStateStore } from '../uiState/uiStateStore'
import type { CapabilityRegistry } from './CapabilityRegistry'
import type { ConnectionInfo } from './types'

/** Whether `conn` may see the rows of `scope`: the client's own, or a session in its grant. */
export function uiStateScopeVisible(conn: ConnectionInfo, scope: string): boolean {
  if (scope === UI_STATE_CLIENT_SCOPE) return true
  return conn.scope.sessions === 'all' || conn.scope.sessions.includes(scope)
}

function clientKeyOf(conn: ConnectionInfo): string {
  if (!conn.clientKey) throw wireError('forbidden_scope', 'uiState: this connection has no client state of its own')
  return conn.clientKey
}

export function registerUiStateCapability(registry: CapabilityRegistry, store: () => UiStateStore | null): void {
  registry.registerCapability({
    cap: UI_STATE_CAPABILITY,
    actions: {
      // Each action reads or writes only the caller's own view state, under the
      // key the hub derived for its connection, and session rows only of
      // sessions its grant already shows; nothing reaches another client or a
      // session. So `observe`. (P-3: a new action's scope is justified in a comment.)
      load: { scope: 'observe', guard: isUiStateLoadPayload },
      loadSession: {
        scope: 'observe',
        guard: isUiStateLoadSessionPayload,
        sessionOf: payload => (payload as UiStateLoadSessionPayload).sessionId,
      },
      put: { scope: 'observe', guard: isUiStatePutPayload },
    },
    handle: async request => {
      const clientKey = clientKeyOf(request.conn)
      const target = store()
      if (!target) throw wireError('host_unavailable', 'uiState: the store is not available')
      switch (request.route.act) {
        case 'load': {
          const payload = (request.payload ?? {}) as UiStateLoadPayload
          const entries = await target.read(clientKey, payload.keys ? { keys: payload.keys } : {})
          return {
            entries: entries.filter(entry => uiStateScopeVisible(request.conn, entry.scope)),
          } satisfies UiStateLoadResult
        }
        case 'loadSession': {
          const { sessionId } = request.payload as UiStateLoadSessionPayload
          return { entries: await target.read(clientKey, { scope: sessionId }) } satisfies UiStateLoadResult
        }
        case 'put': {
          const { writes } = request.payload as UiStatePutPayload
          const hidden = writes.find(write => !uiStateScopeVisible(request.conn, write.scope))
          if (hidden) throw wireError('forbidden_scope', 'uiState: a write names a session this connection cannot see')
          target.write(clientKey, writes)
          return undefined
        }
        default:
          throw wireError('unknown_route', `uiState has no action '${request.route.act}'`)
      }
    },
  })
}
