/**
 * Contract: the `account.*` actions and `account/state` (F-48), on the beta
 * channel only. This module is part of the runtime's start; the account's own
 * code is loaded when the runtime boots on beta. Off beta nothing is read,
 * asked or sent, what is stored is kept, and every action is refused.
 *
 * Security: a trusted device of the person (`manager`) sees who is signed in and
 * may sign this computer in and out (`DEVICE_ACTIONS`); what changes the account
 * itself is `full`. Below `full` no action opens a browser on this computer: the
 * answer names the page, and the device opens it.
 */
import { currentUiChannel } from '../../branding/updateChannels'
import { scopeAllows, type CapabilityRegistry } from '../runtimeHub/CapabilityRegistry'
import type { TopicBroker } from '../runtimeHub/TopicBroker'
import { wireError } from '../runtimeProtocol'
import type { AccountRuntime } from './accountHost'
import { accountOriginFrom } from './accountOrigin'
import type { AccountService } from './accountService'
import type { ProfileNames } from './profileNames'
import { ACCOUNT_ACTIONS, ACCOUNT_CAPABILITY, ACCOUNT_EVENT, ACCOUNT_TOPIC, DEVICE_ACTIONS } from './accountState'

export type AccountGate = {
  /** May be called again until it worked. */
  boot(): Promise<void>
  /** The names in the profile, after a window changed one. */
  profileChanged(values: { fullName?: unknown; callName?: unknown }): void
  /** Another of this computer's keys may be in use. */
  keyInUse(): void
  dispose(): void
}

export type AccountGateDeps = Omit<AccountRuntime, 'origin' | 'distribution'> & {
  /** The saved development address, if any. */
  originOverride(): Promise<unknown>
  /** Replaces the start of the service in tests. */
  start?(changed: () => void): Promise<AccountService>
}

export function registerAccountGate(registry: CapabilityRegistry, broker: TopicBroker, deps: AccountGateDeps): AccountGate {
  let service: AccountService | null = null
  let starting: Promise<void> | null = null
  let disposed = false
  /** The names told while the service starts, which may have read those before. */
  let newNames: ProfileNames | null = null
  const publish = (): void => {
    if (service) broker.publish(ACCOUNT_TOPIC, service.state(), { type: ACCOUNT_EVENT })
  }
  const start = deps.start ?? (async changed => {
    const [{ accountPorts }, { startAccountService }, { linuxDistribution }, override] = await Promise.all([
      import('./accountHost'), import('./accountService'), import('../modelShare/linuxDistribution'), deps.originOverride(),
    ])
    const distribution = await linuxDistribution(deps.context)
    return startAccountService(accountPorts({ ...deps, distribution, origin: accountOriginFrom(override) }), changed)
  })
  const boot = (): Promise<void> => {
    if (service || disposed || currentUiChannel() !== 'beta') return Promise.resolve()
    if (starting) return starting
    newNames = null
    starting = start(publish)
      .then(started => {
        if (disposed) return started.dispose()
        service = started
        if (newNames) service.profileChanged(newNames)
        newNames = null
        publish()
      }, error => deps.log(`[account] the account did not start: ${String(error)}`))
      .finally(() => { starting = null })
    return starting
  }

  broker.registerProvider({
    matches: id => id === ACCOUNT_TOPIC,
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'manager'),
    async *snapshot() {
      if (service) yield { type: ACCOUNT_EVENT, payload: service.state() }
    },
  })
  registry.registerCapability({
    cap: ACCOUNT_CAPABILITY,
    actions: Object.fromEntries(ACCOUNT_ACTIONS.map(action => [action, { scope: DEVICE_ACTIONS.has(action) ? 'manager' as const : 'full' as const }])),
    async handle({ route, payload, conn }) {
      if (currentUiChannel() !== 'beta') throw wireError('conflict', 'the account is only available on the beta channel')
      await boot()
      if (!service) throw wireError('host_unavailable', 'the account has not started')
      return service.act(route.act, payload, scopeAllows(conn.scope.mode, 'full') ? 'here' : 'asker')
    },
  })
  return {
    boot,
    keyInUse: () => service?.keyChanged(),
    profileChanged({ fullName, callName }) {
      const names = {
        fullName: typeof fullName === 'string' ? fullName : '',
        callName: typeof callName === 'string' ? callName : '',
      }
      if (service) service.profileChanged(names)
      else newNames = names
    },
    dispose() {
      disposed = true
      service?.dispose()
      service = null
    },
  }
}
