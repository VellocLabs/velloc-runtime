/**
 * The shell write sandbox on the runtime protocol: the `shellSandbox/status`
 * topic and `shellSandbox.setEnabled` / `setConfinement` / `prepare` / `revoke` /
 * `cancelPrepare`; shapes and scopes in `shellSandbox/shellSandboxProtocol.ts` (F-44).
 */
import { wireError, type TopicId } from '../runtimeProtocol'
import {
  SHELL_SANDBOX_ACTION_SCOPES,
  SHELL_SANDBOX_CAPABILITY,
  SHELL_SANDBOX_OFF,
  SHELL_SANDBOX_STATUS_EVENT,
  SHELL_SANDBOX_STATUS_TOPIC,
  isSetConfinementPayload,
  isSetEnabledPayload,
  type ShellSandboxConfinement,
  isWorkspaceRootPayload,
  type ShellSandboxState,
} from '../../shellSandbox/shellSandboxProtocol'
import { currentShellSandboxService, onShellSandboxServiceChanged } from '../../shellSandbox/shellSandboxHolder'
import type { ShellSandboxService } from '../../shellSandbox/ShellSandboxService'
import { scopeAllows, type CapabilityRegistry } from './CapabilityRegistry'
import type { TopicBroker } from './TopicBroker'
import type { SnapshotPage, TopicProvider } from './types'

export type ShellSandboxCapabilityOptions = {
  /** Default: the holder's service. */
  getService?: () => ShellSandboxService | null
  /** Default: the holder's change feed. */
  onServiceChanged?: (listener: () => void) => () => void
}

/**
 * The payload's root. Security: only a root the runtime already lists is
 * taken, so a client cannot have an arbitrary folder prepared or revoked.
 */
function knownRoot(service: ShellSandboxService, payload: unknown): string {
  const { root } = payload as { root: string }
  if (!service.knows(root)) throw wireError('not_found', 'shellSandbox: no open project has this root')
  return root
}

export function registerShellSandboxCapability(
  registry: CapabilityRegistry,
  broker: TopicBroker,
  options: ShellSandboxCapabilityOptions = {},
): { dispose(): void } {
  const getService = options.getService ?? currentShellSandboxService
  const state = (): ShellSandboxState => getService()?.getState() ?? SHELL_SANDBOX_OFF

  const provider: TopicProvider = {
    matches: (id: TopicId) => id === SHELL_SANDBOX_STATUS_TOPIC,
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'manager'),
    async *snapshot(): AsyncIterable<SnapshotPage> {
      yield { type: SHELL_SANDBOX_STATUS_EVENT, payload: state() }
    },
  }
  broker.registerProvider(provider)

  const publish = (payload: ShellSandboxState): void => {
    if (broker.subscribersOf(SHELL_SANDBOX_STATUS_TOPIC as TopicId).length === 0) return
    broker.publish(SHELL_SANDBOX_STATUS_TOPIC as TopicId, payload, { type: SHELL_SANDBOX_STATUS_EVENT })
  }

  registry.registerCapability({
    cap: SHELL_SANDBOX_CAPABILITY,
    actions: {
      setEnabled: { scope: SHELL_SANDBOX_ACTION_SCOPES.setEnabled, guard: isSetEnabledPayload },
      setConfinement: { scope: SHELL_SANDBOX_ACTION_SCOPES.setConfinement, guard: isSetConfinementPayload },
      prepare: { scope: SHELL_SANDBOX_ACTION_SCOPES.prepare, guard: isWorkspaceRootPayload },
      revoke: { scope: SHELL_SANDBOX_ACTION_SCOPES.revoke, guard: isWorkspaceRootPayload },
      cancelPrepare: { scope: SHELL_SANDBOX_ACTION_SCOPES.cancelPrepare, guard: isWorkspaceRootPayload },
    },
    handle: async request => {
      const service = getService()
      if (!service) throw wireError('host_unavailable', 'shellSandbox: the sandbox is not available in this runtime')
      switch (request.route.act) {
        case 'setEnabled': {
          const { enabled } = request.payload as { enabled: boolean }
          await service.setEnabled(enabled)
          return { ok: true }
        }
        case 'setConfinement': {
          const { shape, options } = request.payload as ShellSandboxConfinement
          await service.setConfinement({ shape, options })
          return { ok: true }
        }
        case 'prepare':
          service.prepare(knownRoot(service, request.payload))
          return { ok: true }
        case 'revoke':
          service.revoke(knownRoot(service, request.payload))
          return { ok: true }
        case 'cancelPrepare':
          await service.cancelPrepare(knownRoot(service, request.payload))
          return { ok: true }
        default:
          throw wireError('unknown_route', `shellSandbox has no action '${request.route.act}'`)
      }
    },
  })

  let unwatchService: (() => void) | null = null
  const watch = (): void => {
    unwatchService?.()
    const service = getService()
    unwatchService = service ? service.onStateChange(publish) : null
    publish(state())
  }
  const unwatchHolder = (options.onServiceChanged ?? onShellSandboxServiceChanged)(watch)
  watch()
  return {
    dispose() {
      unwatchHolder()
      unwatchService?.()
    },
  }
}
