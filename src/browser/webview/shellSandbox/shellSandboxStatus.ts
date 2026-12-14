/**
 * The page's read of `shellSandbox/status` and its five requests (F-44). One
 * store per connection (the snapshot goes to the first listener only); nothing
 * is kept in client storage (P-3).
 */
import type { BridgeConfinementBackend, BridgeConfinementLevel } from '@/browser/bridge/protocol/confinement'
import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import type { RouteKey } from '../../runtimeProtocol'
import {
  SHELL_SANDBOX_CAPABILITY,
  SHELL_SANDBOX_STATUS_TOPIC,
  readShellSandboxState,
  type ShellSandboxAction,
  type ShellSandboxBackendView,
  type ShellSandboxState as PublishedState,
} from '../../../shellSandbox/shellSandboxProtocol'
import { isConfinementOption, isConfinementShape } from '../../../shellSandbox/confinementShape'
import type { ShellSandboxActions, ShellSandboxState } from './shellSandboxView'

type Listener = (state: PublishedState) => void
type Store = { latest: PublishedState | null; listeners: Set<Listener>; unsubscribe: (() => void) | null }
type Subscriber = Pick<RuntimeConnection, 'subscribe'>

const stores = new WeakMap<Subscriber, Store>()

export function holdShellSandboxStatus(connection: Subscriber, listener: Listener): () => void {
  let store = stores.get(connection)
  if (!store) {
    store = { latest: null, listeners: new Set(), unsubscribe: null }
    stores.set(connection, store)
  }
  const held = store
  held.listeners.add(listener)
  if (held.unsubscribe === null) {
    held.unsubscribe = connection.subscribe<unknown>(SHELL_SANDBOX_STATUS_TOPIC, event => {
      const next = readShellSandboxState(event.payload)
      if (!next) return
      held.latest = next
      for (const each of Array.from(held.listeners)) each(next)
    })
  } else if (held.latest) {
    listener(held.latest)
  }
  return () => {
    if (!held.listeners.delete(listener)) return
    if (held.listeners.size > 0) return
    held.unsubscribe?.()
    held.unsubscribe = null
    held.latest = null
  }
}

function backendForView(backend: ShellSandboxBackendView): BridgeConfinementBackend {
  return {
    id: backend.id,
    available: backend.available,
    unavailableReason: backend.unavailableReason ?? '',
    levels: backend.levels as BridgeConfinementLevel[],
    unsupportedShells: backend.unsupportedShells,
    enforcement: backend.enforcement,
    confines: backend.confines,
    preparation: backend.preparation,
    gaps: backend.gaps,
    ...(backend.shapes ? { shapes: backend.shapes.filter(isConfinementShape) } : {}),
    ...(backend.options ? { options: backend.options.filter(isConfinementOption) } : {}),
    // Not published to a page: these shape the model's tools, not the UI.
    denialSignatures: [],
    modelNotes: [],
    tempVariables: [],
  }
}

/** The published state in the shape the sandbox UI reads. Reason ids pass through unchanged. */
export function shellSandboxViewState(published: PublishedState): ShellSandboxState {
  return {
    enabled: published.enabled,
    backend: published.backend ? backendForView(published.backend) : null,
    confinement: {
      shape: published.confinement.shape,
      ...(published.confinement.effectiveShape ? { effectiveShape: published.confinement.effectiveShape } : {}),
      options: [...published.confinement.options],
    },
    workspaces: published.workspaces.map(workspace => ({
      root: workspace.root,
      state: workspace.state,
      ...(workspace.progress ? { progress: workspace.progress } : {}),
      ...(workspace.error ? { error: workspace.error.reason } : {}),
      ...(workspace.revoked ? { revoked: true } : {}),
      ...(workspace.sessions ? { sessions: workspace.sessions } : {}),
      ...(workspace.waitingSessions ? { waitingSessions: workspace.waitingSessions } : {}),
      ...(workspace.preparedBefore ? { preparedBefore: true } : {}),
    })),
  }
}

/** The reason id of a refused request: the wire's own code. */
export function shellSandboxRefusalReason(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && code ? code : 'host-error'
}

/** The five requests; each rejects with an `Error` whose message is a reason id. */
export function shellSandboxActions(connection: () => Promise<Pick<RuntimeConnection, 'request'>>): ShellSandboxActions {
  const ask = async (action: ShellSandboxAction, payload: Record<string, unknown>): Promise<void> => {
    try {
      const conn = await connection()
      await conn.request(`${SHELL_SANDBOX_CAPABILITY}.${action}` as RouteKey, payload as never)
    } catch (error) {
      throw new Error(shellSandboxRefusalReason(error))
    }
  }
  return {
    setEnabled: enabled => ask('setEnabled', { enabled }),
    setConfinement: ({ shape, options }) => ask('setConfinement', { shape, options: [...options] }),
    prepare: root => ask('prepare', { root }),
    cancelPrepare: root => ask('cancelPrepare', { root }),
    revoke: root => ask('revoke', { root }),
  }
}
