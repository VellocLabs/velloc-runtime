/**
 * Contract: whether the consumer's half of model sharing runs (F-47), and its
 * protocol surface: the `sharedProviders.*` actions and the topics
 * `sharedProviders/state` and `sharedProviders/invite`. An opened invite link
 * is said to wait on every channel, and handing it over loads nothing. The half is loaded on the beta channel, once
 * the settings hold a shared provider or a person opens an invite; its code is
 * not part of the runtime's start. Off beta nothing of it is loaded and no
 * shared provider is listed; what is stored stays.
 */
import { currentUiChannel } from '../../branding/updateChannels'
import { isSharedProviderId } from '../../config/sharedProviderId'
import {
  onRuntimeProviderConfigsChanged,
  onRuntimeProviderConfigsLoaded,
  runtimeProviderConfigs,
  runtimeProviderConfigsLoaded,
} from '../../models/drivers/runtimeProviders'
import { scopeAllows, type CapabilityRegistry } from '../runtimeHub/CapabilityRegistry'
import type { TopicBroker } from '../runtimeHub/TopicBroker'
import type { RuntimeContext, TopicProvider } from '../runtimeHub/types'
import { wireError } from '../runtimeProtocol'
import type { SocketSurface } from '../runtimeTransport'
import {
  SHARED_PROVIDERS_CAPABILITY,
  SHARED_PROVIDERS_EVENT,
  SHARED_PROVIDERS_INVITE_TOPIC,
  SHARED_PROVIDERS_TOPIC,
  type SharedProvidersState,
  type WaitingInviteState,
} from './consumer/sharedProvidersState'
import { relayBaseFrom } from './modelShareGate'
import { waitingInvite } from './waitingInvite'

export type SharedProvidersHalf = {
  state(): SharedProvidersState
  act(action: string, payload: unknown): Promise<unknown>
  /** This person removed the provider. */
  removed(id: string): Promise<void>
  dispose(): void
}

export type SharedProvidersGateDeps = {
  /** Loads and starts the half. `publish`: its state changed. */
  start(publish: () => void): Promise<SharedProvidersHalf>
  log?(message: string): void
}

export type SharedProvidersGate = {
  /** Starts the half when the settings hold a shared provider. */
  boot(): Promise<void>
  dispose(): void
}

/** Runs for every provider a person removes; the half may not be loaded yet. */
let onRemoved: ((id: string) => void) | null = null

/** A person removed `providerId` from the settings. */
export function sharedProviderRemoved(providerId: string): void {
  if (isSharedProviderId(providerId)) onRemoved?.(providerId)
}

const ACTIONS = ['preview', 'add', 'check', 'replaceInvite', 'acceptAutoRun', 'acceptBill', 'setDirect', 'takeBackInfo', 'takeInvite'] as const
/** An invite link in a longer message still fits; nothing a person pastes is longer. */
const PAYLOAD_TEXT_MAX = 64 * 1024
/** Shorter than a window waits for its answer. */
const SETTINGS_WAIT_MS = 60_000

/** Until the settings are read nothing tells which providers this person has, so no invite can be judged. */
function settingsRead(): Promise<void> {
  if (runtimeProviderConfigsLoaded()) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const stop = onRuntimeProviderConfigsLoaded(() => {
      clearTimeout(timer)
      stop()
      resolve()
    })
    const timer = setTimeout(() => {
      stop()
      reject(wireError('conflict', 'the settings are not read yet'))
    }, SETTINGS_WAIT_MS)
  })
}

const isActionPayload = (payload: unknown): boolean =>
  typeof payload === 'object' &&
  payload !== null &&
  Object.values(payload).every(value => typeof value === 'boolean' || (typeof value === 'string' && value.length <= PAYLOAD_TEXT_MAX))

export function createSharedProvidersGate(
  registry: CapabilityRegistry,
  broker: TopicBroker,
  deps: SharedProvidersGateDeps,
): SharedProvidersGate {
  const log = deps.log ?? (() => {})
  let half: SharedProvidersHalf | null = null
  let starting: Promise<SharedProvidersHalf> | null = null
  let disposed = false

  const publish = (): void => {
    if (half) broker.publish(SHARED_PROVIDERS_TOPIC, half.state(), { type: SHARED_PROVIDERS_EVENT })
  }

  const obtain = (): Promise<SharedProvidersHalf> => {
    if (disposed || currentUiChannel() !== 'beta') {
      return Promise.reject(wireError('conflict', 'shared models are only available on the beta channel'))
    }
    starting ??= deps.start(publish).then(
      started => {
        if (disposed) {
          started.dispose()
          throw wireError('conflict', 'the runtime is stopping')
        }
        half = started
        publish()
        return started
      },
      error => {
        // The next one who needs it tries again.
        starting = null
        throw error
      },
    )
    return starting
  }

  const hasEntry = (): boolean => Object.values(runtimeProviderConfigs()).some(config => config.source === 'shared')

  const boot = async (): Promise<void> => {
    if (disposed || starting || currentUiChannel() !== 'beta' || !hasEntry()) return
    await obtain().catch(error => log(`[sharedProviders] did not start: ${String(error)}`))
  }

  const topic: TopicProvider = {
    matches: id => id === SHARED_PROVIDERS_TOPIC,
    // Who shares with this person is theirs alone.
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'full'),
    async *snapshot() {
      yield { type: SHARED_PROVIDERS_EVENT, payload: half?.state() ?? { providers: [] } }
    },
  }
  broker.registerProvider(topic)
  const inviteState = (): WaitingInviteState => ({ waiting: waitingInvite.id })
  broker.registerProvider({
    matches: id => id === SHARED_PROVIDERS_INVITE_TOPIC,
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'full'),
    async *snapshot() {
      yield { type: SHARED_PROVIDERS_EVENT, payload: inviteState() }
    },
  })
  const stopInvites = waitingInvite.onChange(() =>
    broker.publish(SHARED_PROVIDERS_INVITE_TOPIC, inviteState(), { type: SHARED_PROVIDERS_EVENT }))
  registry.registerCapability({
    cap: SHARED_PROVIDERS_CAPABILITY,
    // `full`: each of them reaches another person's computer or changes this person's providers.
    actions: Object.fromEntries(ACTIONS.map(action => [action, { scope: 'full' as const, guard: isActionPayload }])),
    handle: async request => {
      if (request.route.act !== 'takeInvite') {
        const half = await obtain()
        await settingsRead()
        return half.act(request.route.act, request.payload)
      }
      return waitingInvite.take((request.payload as { id?: string }).id ?? '') ?? {}
    },
  })

  const stopWatching = onRuntimeProviderConfigsChanged(() => void boot())
  const removed = (id: string): void => {
    obtain()
      .then(running => running.removed(id))
      .catch(error => log(`[sharedProviders] removing ${id} did not finish: ${String(error)}`))
  }
  onRemoved = removed

  return {
    boot,
    dispose() {
      disposed = true
      stopWatching()
      stopInvites()
      if (onRemoved === removed) onRemoved = null
      half?.dispose()
      half = null
    },
  }
}

/** The gate over the runtime's own files and settings. */
export function registerSharedProvidersGate(
  registry: CapabilityRegistry,
  broker: TopicBroker,
  deps: {
    context(): RuntimeContext
    /** The saved development relay address, if any. */
    relayOverride(): Promise<unknown>
    createSocket(url: string): SocketSurface
    /** Calls back whenever the person does something in the app; returns how to stop that. */
    onPersonActive(active: () => void): () => void
    log?(message: string): void
  },
): SharedProvidersGate {
  return createSharedProvidersGate(registry, broker, {
    ...(deps.log ? { log: deps.log } : {}),
    start: async publish => {
      const { startConsumerHalf } = await import('./consumer/consumerHalf')
      return startConsumerHalf(() => deps.context(), {
        relay: { base: relayBaseFrom(await deps.relayOverride()), createSocket: deps.createSocket },
        publish,
        onPersonActive: deps.onPersonActive,
        ...(deps.log ? { log: deps.log } : {}),
      })
    },
  })
}
