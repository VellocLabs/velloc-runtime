/**
 * Contract: whether the sharer's half of model sharing runs (F-47). It runs
 * while the channel is beta and the person has sharing on; its code is loaded
 * at that moment and not before. This module is part of the runtime's start
 * and imports nothing of the half itself.
 *
 * `boot` reads the saved switch once and may be called again until that
 * worked. `setOn` resolves once the switch is saved, without waiting for the
 * half to start. Off beta nothing is read and the saved switch is kept.
 *
 * With sharing off, `show` loads a half nobody can connect to, so a window can
 * still show and change what is stored. `modelSharing/state` tells every local
 * window of each change.
 *
 * What is stored, or this computer's key, may turn out to be unusable. Nothing
 * is put in its place until the person asks for it with `startOver`: everyone
 * they share with loses access by it.
 */
import { currentUiChannel } from '../../branding/updateChannels'
import { scopeAllows, type CapabilityRegistry } from '../runtimeHub/CapabilityRegistry'
import type { TopicBroker } from '../runtimeHub/TopicBroker'
import type { RuntimeContext } from '../runtimeHub/types'
import { wireError } from '../runtimeProtocol'
import type { SocketSurface } from '../runtimeTransport'
import {
  MODEL_SHARING_CAPABILITY,
  MODEL_SHARING_EVENT,
  MODEL_SHARING_TOPIC,
  SHARING_PROBLEMS,
  endsByStartingOver,
  type ModelSharePhase,
  type ModelShareStatus,
  type ModelSharingState,
  type SharingProblem,
} from './modelSharingState'
import type { SharerView } from './sharer/sharerView'

/** A running half. `dispose` stops it at once and resolves when it has written everything. */
export type ModelShareHalf = {
  dispose(): Promise<void>
  /** Serves the actions in `HALF_ACTIONS`. */
  act?(action: string, payload: unknown): Promise<unknown>
  view?(): SharerView
}

/** The `modelSharing.*` actions only a running half can answer. */
export const HALF_ACTIONS = [
  'listModels', 'createShare', 'changeShare', 'pauseShare', 'restartShare', 'deleteShare', 'inviteLink',
  'changePerson', 'removePerson', 'inviteAgain', 'markSeen',
  'usage', 'setDirect', 'retryRelay', 'copyText',
] as const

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

export type ModelShareGateDeps = {
  readOn(): Promise<boolean>
  writeOn(on: boolean): Promise<void>
  /** Whether the person has read what sharing means for them. */
  readNotice?(): Promise<boolean>
  writeNotice?(): Promise<void>
  /** Loads and starts the half; without `serving` nobody can connect to it. `changed`: its view did. `lost`: it cannot go on, and a new start says why. */
  start(serving: boolean, changed: () => void, lost: () => void): Promise<ModelShareHalf>
  /** Puts a new state in the place of one that cannot be used. */
  startOver?(): Promise<void>
  /** `state` is not what it was. */
  onState?(): void
  log?(message: string): void
}

export type ModelShareGate = {
  boot(): Promise<void>
  /** `noticeRead`: the person has read what sharing means for them, which is kept. */
  setOn(on: boolean, noticeRead?: boolean): Promise<ModelShareStatus>
  /** Loads the half when sharing is off. */
  show(): Promise<ModelSharingState>
  state(): ModelSharingState
  /** Begins anew when that ends the problem; rejects otherwise. */
  startOver(): Promise<ModelSharingState>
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
  let noticeRead = false
  let half: ModelShareHalf | null = null
  /** Whether people can connect to `half`. */
  let serves = false
  /** A window asked to see it; from then on it stays loaded. */
  let shown = false
  /** The half stopped last has written its state; the next one reads it only then. */
  let written: Promise<void> = Promise.resolve()
  let phase: ModelSharePhase = 'off'
  let problem: SharingProblem | null = null
  let work: Promise<void> = Promise.resolve()
  let writes: Promise<unknown> = Promise.resolve()
  let disposed = false

  const wanted = (): 'serving' | 'still' | null => {
    if (disposed || currentUiChannel() !== 'beta') return null
    return on === true ? 'serving' : shown ? 'still' : null
  }
  /** `half` is not the one that is wanted. */
  const outdated = (): boolean => half !== null && wanted() !== (serves ? 'serving' : 'still')
  const tell = (): void => {
    if (!disposed) deps.onState?.()
  }
  const status = (): ModelShareStatus => ({ on: on === true, phase })

  const end = (ended: ModelShareHalf): void => {
    written = ended.dispose().catch(error => log(`[modelShare] saving while stopping failed: ${String(error)}`))
  }

  const stop = (): void => {
    if (half) end(half)
    half = null
    phase = 'off'
  }

  const settle = (): void => {
    if (outdated()) stop()
    phase = wanted() !== 'serving' ? 'off' : half ? 'running' : 'starting'
  }
  /** One step at a time, each looking at what is wanted when it runs, so quick switching ends in the last choice. */
  const reconcile = (): Promise<void> => {
    settle()
    tell()
    work = work.then(async () => {
      settle()
      const mode = wanted()
      if (mode === null || half) return
      try {
        await written
        const started = await deps.start(mode === 'serving', tell, startAgain)
        // Switched meanwhile: the step that follows starts the right one.
        if (wanted() !== mode) return end(started)
        half = started
        serves = mode === 'serving'
        problem = null
        settle()
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        problem = SHARING_PROBLEMS.find(known => known === code) ?? null
        phase = wanted() === 'serving' ? 'failed' : 'off'
        log(`[modelShare] sharing did not start: ${String(error)}`)
      }
      tell()
    })
    return work
  }
  function startAgain(): void {
    if (!half) return
    stop()
    void reconcile()
  }
  const state = (): ModelSharingState => ({ ...status(), noticeRead, problem, sharing: half?.view?.() ?? null })

  return {
    status,
    state,
    settled: () => work,
    async boot() {
      if (disposed || currentUiChannel() !== 'beta') return
      if (on === null) {
        const saved = await Promise.all([deps.readOn(), deps.readNotice?.() ?? false]).catch(error => {
          log(`[modelShare] reading the saved switch failed: ${String(error)}`)
          return null
        })
        if (saved === null) return
        noticeRead ||= saved[1]
        // A person who set the switch meanwhile knows better.
        if (on !== null) return tell()
        on = saved[0]
        tell()
      }
      // A window may have had the half loaded before the switch was read.
      if (half ? outdated() : wanted() && phase !== 'starting') await reconcile()
    },
    async show() {
      if (disposed || currentUiChannel() !== 'beta') {
        throw wireError('conflict', 'model sharing is only available on the beta channel')
      }
      shown = true
      if (!half) await reconcile()
      return state()
    },
    setOn(next, notice = false) {
      if (next && currentUiChannel() !== 'beta') {
        return Promise.reject(wireError('conflict', 'model sharing is only available on the beta channel'))
      }
      const run = async (): Promise<ModelShareStatus> => {
        if (notice && !noticeRead) {
          await deps.writeNotice?.()
          noticeRead = true
        }
        await deps.writeOn(next)
        on = next
        void reconcile()
        return status()
      }
      const saved = writes.then(run)
      writes = saved.catch(() => undefined)
      return saved
    },
    async startOver() {
      const started = work.then(async () => {
        if (!endsByStartingOver(problem)) throw wireError('conflict', 'nothing here ends by starting over')
        await deps.startOver?.()
        problem = null
      })
      work = started.catch(() => undefined)
      await started
      await reconcile()
      return state()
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
  broker: TopicBroker,
  deps: Omit<ModelShareGateDeps, 'start' | 'startOver' | 'onState'> & {
    context(): RuntimeContext
    runtimeVersion: string
    /** The saved development relay address, if any. */
    relayOverride?(): Promise<unknown>
    /** Absent: nothing is dialled. */
    createSocket?(url: string): SocketSurface
  },
): ModelShareGate {
  const gate = createModelShareGate({
    ...deps,
    onState: () => broker.publish(MODEL_SHARING_TOPIC, gate.state(), { type: MODEL_SHARING_EVENT }),
    start: async (serving, changed, lost) => {
      const { startSharerHalf } = await import('./sharer/sharerHalf')
      return startSharerHalf(() => deps.context(), {
        runtimeVersion: deps.runtimeVersion,
        onView: changed,
        onKeyLost: lost,
        ...(serving && deps.createSocket
          ? { relay: { base: relayBaseFrom(await deps.relayOverride?.()), createSocket: deps.createSocket } }
          : {}),
        ...(deps.log ? { log: deps.log } : {}),
      })
    },
    startOver: async () => (await import('./sharer/sharerHalf')).startSharingOver(() => deps.context()),
  })
  broker.registerProvider({
    matches: id => id === MODEL_SHARING_TOPIC,
    // Who this person shares with, and what it costs, is theirs alone.
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'full'),
    async *snapshot() {
      yield { type: MODEL_SHARING_EVENT, payload: gate.state() }
    },
  })
  registry.registerCapability({
    cap: MODEL_SHARING_CAPABILITY,
    actions: {
      // `full`: sharing spends this person's own provider accounts, so only their own desktop decides it.
      setOn: {
        scope: 'full',
        guard: payload => {
          if (typeof payload !== 'object' || payload === null) return false
          const { on, noticeRead } = payload as { on?: unknown; noticeRead?: unknown }
          return typeof on === 'boolean' && (noticeRead === undefined || typeof noticeRead === 'boolean')
        },
      },
      show: { scope: 'full' },
      startOver: { scope: 'full' },
      ...Object.fromEntries(HALF_ACTIONS.map(action => [action, { scope: 'full' as const }])),
    },
    handle: async request => {
      if (request.route.act === 'show') return gate.show()
      if (request.route.act === 'startOver') return gate.startOver()
      if (request.route.act !== 'setOn') return gate.act(request.route.act, request.payload)
      const { on, noticeRead } = request.payload as { on: boolean; noticeRead?: boolean }
      return gate.setOn(on, noticeRead)
    },
  })
  return gate
}
