/**
 * Contract: whether the sharer's half of model sharing runs (F-47). It runs
 * while the channel is beta and the person has sharing on; its code is loaded
 * at that moment and not before. This module is part of the runtime's start
 * and imports nothing of the half itself.
 *
 * `boot` reads the saved switch once and may be called again until that
 * worked. `setOn` resolves once the switch is saved, without waiting for the
 * half to start. Off beta nothing is read and the saved switch is kept.
 */
import { currentUiChannel } from '../../branding/updateChannels'
import type { CapabilityRegistry } from '../runtimeHub/CapabilityRegistry'
import type { RuntimeContext } from '../runtimeHub/types'
import { wireError } from '../runtimeProtocol'
import type { SocketSurface } from '../runtimeTransport'

export const MODEL_SHARING_CAPABILITY = 'modelSharing'

/** A running half. `dispose` stops it at once and resolves when it has written everything. */
export type ModelShareHalf = {
  dispose(): Promise<void>
  /** Serves the actions in `HALF_ACTIONS`. */
  act?(action: string, payload: unknown): Promise<unknown>
}

/** The `modelSharing.*` actions only a running half can answer. */
export const HALF_ACTIONS = ['listModels', 'setModel', 'setRules', 'createInvite', 'inviteLink', 'restartCumulative'] as const

/** The relay this build connects to; a constant and not a setting. */
export const MODEL_SHARE_RELAY = 'wss://relay.velloc.app'

/**
 * Security: the relay for development and tests. Only an address on this
 * machine is taken, so a written settings file cannot send anyone elsewhere.
 */
export function relayBaseFrom(override: unknown): string {
  const local = typeof override === 'string' && /^ws:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/.test(override)
  return local ? override : MODEL_SHARE_RELAY
}

/** `failed`: the half could not be loaded or could not read its state. */
export type ModelSharePhase = 'off' | 'starting' | 'running' | 'failed'
export type ModelShareStatus = { on: boolean; phase: ModelSharePhase }

export type ModelShareGateDeps = {
  readOn(): Promise<boolean>
  writeOn(on: boolean): Promise<void>
  /** Loads and starts the half. */
  start(): Promise<ModelShareHalf>
  log?(message: string): void
}

export type ModelShareGate = {
  boot(): Promise<void>
  setOn(on: boolean): Promise<ModelShareStatus>
  /** Hands one action to the running half; rejects while none runs. */
  act(action: string, payload: unknown): Promise<unknown>
  status(): ModelShareStatus
  /** Resolves when the half has started, stopped or failed as last asked. */
  settled(): Promise<void>
  dispose(): void
}

export function createModelShareGate(deps: ModelShareGateDeps): ModelShareGate {
  const log = deps.log ?? (() => {})
  /** Null until the saved switch was read or a person set it. */
  let on: boolean | null = null
  let half: ModelShareHalf | null = null
  /** The half stopped last has written its state; the next one reads it only then. */
  let written: Promise<void> = Promise.resolve()
  let phase: ModelSharePhase = 'off'
  let work: Promise<void> = Promise.resolve()
  let writes: Promise<unknown> = Promise.resolve()
  let disposed = false

  const wanted = (): boolean => !disposed && on === true && currentUiChannel() === 'beta'
  const status = (): ModelShareStatus => ({ on: on === true, phase })

  const end = (ended: ModelShareHalf): void => {
    written = ended.dispose().catch(error => log(`[modelShare] saving while stopping failed: ${String(error)}`))
  }

  const stop = (): void => {
    if (half) end(half)
    half = null
    phase = 'off'
  }

  /** One step at a time, each looking at what is wanted when it runs, so quick switching ends in the last choice. */
  const reconcile = (): Promise<void> => {
    if (!wanted()) stop()
    else if (!half) phase = 'starting'
    work = work.then(async () => {
      if (!wanted()) return stop()
      if (half) return
      phase = 'starting'
      try {
        await written
        const started = await deps.start()
        if (!wanted()) {
          end(started)
          return stop()
        }
        half = started
        phase = 'running'
      } catch (error) {
        phase = wanted() ? 'failed' : 'off'
        log(`[modelShare] sharing did not start: ${String(error)}`)
      }
    })
    return work
  }

  return {
    status,
    settled: () => work,
    async boot() {
      if (disposed || currentUiChannel() !== 'beta') return
      if (on === null) {
        const saved = await deps.readOn().catch(error => {
          log(`[modelShare] reading the saved switch failed: ${String(error)}`)
          return null
        })
        // A person who set the switch meanwhile knows better.
        if (saved === null || on !== null) return
        on = saved
      }
      if (wanted() && !half && phase !== 'starting') await reconcile()
    },
    setOn(next) {
      if (next && currentUiChannel() !== 'beta') {
        return Promise.reject(wireError('conflict', 'model sharing is only available on the beta channel'))
      }
      const run = async (): Promise<ModelShareStatus> => {
        await deps.writeOn(next)
        on = next
        void reconcile()
        return status()
      }
      const saved = writes.then(run)
      writes = saved.catch(() => undefined)
      return saved
    },
    async act(action, payload) {
      if (!half?.act) throw wireError('conflict', 'model sharing is not running')
      return half.act(action, payload)
    },
    dispose() {
      disposed = true
      stop()
    },
  }
}

/** The gate over the runtime's own settings, with the `modelSharing.*` actions. */
export function registerModelShareGate(
  registry: CapabilityRegistry,
  deps: Omit<ModelShareGateDeps, 'start'> & {
    context(): RuntimeContext
    runtimeVersion: string
    /** The saved development relay address, if any. */
    relayOverride?(): Promise<unknown>
    /** Absent: nothing is dialled. */
    createSocket?(url: string): SocketSurface
  },
): ModelShareGate {
  const gate = createModelShareGate({
    readOn: () => deps.readOn(),
    writeOn: on => deps.writeOn(on),
    ...(deps.log ? { log: deps.log } : {}),
    start: async () => {
      const { startSharerHalf } = await import('./sharer/sharerHalf')
      return startSharerHalf(() => deps.context(), {
        runtimeVersion: deps.runtimeVersion,
        ...(deps.createSocket
          ? { relay: { base: relayBaseFrom(await deps.relayOverride?.()), createSocket: deps.createSocket } }
          : {}),
        ...(deps.log ? { log: deps.log } : {}),
      })
    },
  })
  registry.registerCapability({
    cap: MODEL_SHARING_CAPABILITY,
    actions: {
      // `full`: sharing spends this person's own provider accounts, so only their own desktop decides it.
      setOn: {
        scope: 'full',
        guard: payload =>
          typeof payload === 'object' && payload !== null && typeof (payload as { on?: unknown }).on === 'boolean',
      },
      ...Object.fromEntries(HALF_ACTIONS.map(action => [action, { scope: 'full' as const }])),
    },
    handle: async request =>
      request.route.act === 'setOn'
        ? gate.setOn((request.payload as { on: boolean }).on)
        : gate.act(request.route.act, request.payload),
  })
  return gate
}
