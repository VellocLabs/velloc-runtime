/**
 * Contract: whether the sharer's half of model sharing runs (F-47). It runs
 * while the channel is beta and the person has sharing on; its code is loaded
 * at that moment and not before. This module is part of the runtime's start
 * and imports nothing of the half itself.
 *
 * `boot` reads the saved switch once and may be called again until that
 * worked. `setOn` resolves once the switch is saved, without waiting for the
 * half to start. Off beta the switch is not read and stays as saved.
 * Over the runtime's own settings, `boot` also removes the file an earlier
 * version kept shares in, on every channel.
 *
 * With sharing off no half is loaded, so nothing of what is stored is shown,
 * and every action on it is refused, whichever window asks.
 * `modelSharing/state` tells every local window of each change.
 *
 * The shares belong to the key they were made with. `keyInUse` stops the half of
 * another key and starts that of the one in use.
 *
 * What is stored, or this computer's key, may turn out to be unusable. Nothing
 * is put in its place until the person asks for it with `startOver`: everyone
 * they share with loses access by it.
 *
 * With a start of the app only the shares that were in use when it last ended
 * come back (`bringBack`), and without any the switch is turned off. A runtime
 * that takes the place of another one goes on with all of them, and so does a
 * person who turns sharing on.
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
import type { ModelUser } from './sharer/modelUsers'
import type { DialBudget } from './dialBudget'
import type { ProfileName, SharerView } from './sharer/sharerView'
import { hostStaysForSharing, sayServing } from './servingToHost'
import { sayModelUsers } from './usersToHost'

/** A running half. `dispose` stops it at once and resolves when it has written everything. */
export type ModelShareHalf = {
  /** The key whose shares these are. */
  keyId?: string
  /** `goesOn`: a half with the same shares is to follow, so who uses them stays on record. */
  dispose(goesOn?: boolean): Promise<void>
  /** Serves the actions in `HALF_ACTIONS`. */
  act?(action: string, payload: unknown): Promise<unknown>
  view?(): SharerView
  users?(): ModelUser[]
  /** The Full name in the profile is this now. */
  nameChanged?(fullName: string): void
}

/** The `modelSharing.*` actions only a running half can answer. */
export const HALF_ACTIONS = [
  'listModels', 'createShare', 'changeShare', 'pauseShare', 'restartShare', 'deleteShare', 'inviteLink',
  'changePerson', 'removePerson', 'pauseComputer', 'removeComputer', 'inviteAgain', 'markSeen',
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
  /** Loads and starts the half. `changed`: its view did. `lost`: it cannot go on, and a new start says why. */
  start(changed: () => void, lost: () => void): Promise<ModelShareHalf>
  /** Whether this runtime came with a start of the app, not in the place of another one. Absent: it did not. */
  isAppStart?(): Promise<boolean>
  /** What comes back with the app is decided, so a runtime that takes this one's place does not ask again. */
  startDecided?(): void
  /** For such a start, unless a person decided meanwhile (`isOpen`): leaves only the shares of the key in use that were in use, and answers them; null: sharing is to stay off. */
  bringBack?(isOpen: () => boolean): Promise<{ keyId: string; back: readonly string[] | null }>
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
  state(): ModelSharingState
  /** Begins anew when that ends the problem; rejects otherwise. */
  startOver(): Promise<ModelSharingState>
  /** Hands one action to the running half; rejects while none runs, as while sharing is off. */
  act(action: string, payload: unknown): Promise<unknown>
  status(): ModelShareStatus
  /** Who is using the shared models now; nobody while no half runs. */
  users(): ModelUser[]
  /**
   * Sharing runs with a share that is neither paused nor over, whether or not anybody is connected. One at its total
   * limit counts: a last reply may still run, and people are told why there is no other. Null: not known yet, as until
   * the half has started.
   */
  serving(): boolean | null
  /** This computer's key in use, which may be the one it was; null: none. */
  keyInUse(keyId: string | null): void
  /** The Full name in the profile is this now: the one invites say. */
  nameChanged(fullName: string): void
  /** Gives the names of what is `resumed` to one caller, the first, who tells the person. */
  takeResumed(): { resumed: readonly string[] }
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
  /** The half stopped last has written its state; the next one reads it only then. */
  let written: Promise<void> = Promise.resolve()
  let phase: ModelSharePhase = 'off'
  let problem: SharingProblem | null = null
  let work: Promise<void> = Promise.resolve()
  let writes: Promise<unknown> = Promise.resolve()
  let disposed = false
  /** The key last said to be in use, and how often one was said to be. */
  let key: string | null = null
  let keyNews = 0
  /** The Full name told while a half starts, which may have read the one before. */
  let newName: string | null = null
  /** The app has started and what comes back with it is not decided yet. */
  let isDeciding = false
  /** Settings of the switch that are not saved yet. One that is saved decides it too. */
  let setting = 0
  /** The shares that came back with the app, until a person was told or changed something. */
  let broughtBack: readonly string[] = []

  const wanted = (): boolean => !disposed && currentUiChannel() === 'beta' && on === true
  const tell = (): void => {
    if (!disposed) deps.onState?.()
  }
  const status = (): ModelShareStatus => ({ on: on === true, phase })

  const decided = (): void => {
    isDeciding = false
    deps.startDecided?.()
  }

  const end = (ended: ModelShareHalf, goesOn = false): void => {
    written = ended.dispose(goesOn).catch(error => log(`[modelShare] saving while stopping failed: ${String(error)}`))
  }

  const stop = (goesOn = false): void => {
    if (half) {
      end(half, goesOn)
      broughtBack = []
    }
    half = null
    phase = 'off'
  }

  const settle = (): void => {
    if (!wanted()) {
      stop()
      // The next start finds out whether it is still there.
      problem = null
    } else phase = half ? 'running' : 'starting'
  }
  /** One step at a time, each looking at what is wanted when it runs, so quick switching ends in the last choice. */
  const reconcile = (): Promise<void> => {
    settle()
    tell()
    work = work.then(async () => {
      settle()
      if (!wanted() || half) return
      const seen = keyNews
      try {
        await written
        while (isDeciding && wanted()) {
          if (setting > 0) {
            await writes
            continue
          }
          const { keyId, back } = await deps.bringBack?.(() => isDeciding && setting === 0) ?? { keyId: key, back: null }
          if (seen !== keyNews && keyId !== key) return void reconcile()
          if (!isDeciding || setting > 0) continue
          if (back === null) return stayOff()
          broughtBack = back
          decided()
        }
        if (!wanted()) return
        newName = null
        const started = await deps.start(tell, startAgain)
        // Turned off meanwhile.
        if (!wanted()) return end(started, disposed)
        if (seen !== keyNews && started.keyId !== key) {
          end(started)
          return void reconcile()
        }
        half = started
        if (newName !== null) half.nameChanged?.(newName)
        newName = null
        problem = null
        settle()
      } catch (error) {
        // With another key it may be different.
        if (seen !== keyNews && wanted()) return void reconcile()
        const code = (error as { code?: unknown } | null)?.code
        problem = wanted() ? SHARING_PROBLEMS.find(known => known === code) ?? null : null
        phase = wanted() ? 'failed' : 'off'
        log(`[modelShare] sharing did not start: ${String(error)}`)
      }
      tell()
    })
    return work
  }
  /** Nothing was in use when the app ended. */
  function stayOff(): void {
    isDeciding = false
    on = false
    settle()
    writes = writes.then(() => deps.writeOn(false)).then(() => deps.startDecided?.()).catch(error => log(`[modelShare] saving that sharing is off failed: ${String(error)}`))
    tell()
  }
  function startAgain(): void {
    if (!half) return
    stop(true)
    void reconcile()
  }
  const serving = (): boolean | null => {
    // On, and the half has neither started nor failed: it is about to start.
    if (disposed || on === null || (wanted() && !half && phase !== 'failed')) return null
    return half?.view?.().shares?.some(({ paused, ended }) => !paused && !ended) ?? false
  }
  const state = (): ModelSharingState => {
    const sharing = half?.view?.() ?? null
    // Before the relay is reached nobody can use the models yet.
    const back = sharing?.relay === 'online' ? sharing.shares : []
    const resumed = back.filter(({ id, paused, ended }) => broughtBack.includes(id) && !paused && !ended).map(({ label }) => label)
    return { ...status(), noticeRead, resumed, problem, sharing, ...(hostStaysForSharing() ? { staysRunning: true as const } : {}) }
  }

  return {
    status,
    state,
    users: () => half?.users?.() ?? [],
    serving,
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
        const isAppStart = saved[0] && (await deps.isAppStart?.() ?? false)
        // A person who set the switch meanwhile knows better.
        while (setting > 0) await writes
        if (on !== null) return tell()
        on = saved[0]
        if (isAppStart) isDeciding = true
        else decided()
        tell()
      }
      if (!half && wanted() && phase !== 'starting') await reconcile()
    },
    setOn(next, notice = false) {
      if (next && currentUiChannel() !== 'beta') {
        return Promise.reject(wireError('conflict', 'model sharing is only available on the beta channel'))
      }
      setting += 1
      const run = async (): Promise<ModelShareStatus> => {
        if (notice && !noticeRead) {
          await deps.writeNotice?.()
          noticeRead = true
        }
        await deps.writeOn(next)
        on = next
        decided()
        broughtBack = []
        void reconcile()
        return status()
      }
      const saved = writes.then(run).finally(() => { setting -= 1 })
      writes = saved.catch(() => undefined)
      return saved
    },
    async startOver() {
      const started = work.then(async () => {
        if (!endsByStartingOver(problem)) throw wireError('conflict', 'nothing here ends by starting over')
        await deps.startOver?.()
        problem = null
        decided()
        broughtBack = []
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
    keyInUse(keyId) {
      const isOther = key !== keyId
      key = keyId
      keyNews += 1
      if (half ? half.keyId === keyId : phase !== 'failed') return
      // What was wrong was with the key before, or with what it has stored.
      if (isOther) problem = null
      stop()
      void reconcile()
    },
    nameChanged(fullName) {
      if (half) half.nameChanged?.(fullName)
      else newName = fullName
    },
    takeResumed() {
      const { resumed } = state()
      if (resumed.length > 0) {
        broughtBack = []
        tell()
      }
      return { resumed }
    },
    dispose() {
      disposed = true
      stop(true)
    },
  }
}

/** The gate over the runtime's own settings, with the `modelSharing.*` actions. */
export function registerModelShareGate(
  registry: CapabilityRegistry,
  broker: TopicBroker,
  deps: Omit<ModelShareGateDeps, 'start' | 'bringBack' | 'startOver' | 'onState'> & {
    context(): RuntimeContext
    runtimeVersion: string
    /** The saved development relay address, if any. */
    relayOverride?(): Promise<unknown>
    /** The saved development address of the account service, if any. */
    accountOverride?(): Promise<unknown>
    /** Absent: nothing is dialled. */
    createSocket?(url: string): SocketSurface
    profileName?: ProfileName
  },
): ModelShareGate {
  /** Outlives a half that stops and starts again. */
  let budget: DialBudget | undefined
  const gate = createModelShareGate({
    ...deps,
    onState: () => {
      broker.publish(MODEL_SHARING_TOPIC, gate.state(), { type: MODEL_SHARING_EVENT })
      sayModelUsers(gate.users)
      sayServing(gate.serving)
    },
    start: async (changed, lost) => {
      const [{ startSharerHalf }, { createDialBudget }, { userIssuerFor }] = await Promise.all([
        import('./sharer/sharerHalf'), import('./dialBudget'), import('./userStatement'),
      ])
      budget ??= createDialBudget()
      return startSharerHalf(() => deps.context(), {
        runtimeVersion: deps.runtimeVersion,
        userIssuer: userIssuerFor(await deps.accountOverride?.()),
        onView: changed,
        onKeyLost: lost,
        ...(deps.profileName ? { profileName: deps.profileName } : {}),
        ...(deps.createSocket
          ? { relay: { base: relayBaseFrom(await deps.relayOverride?.()), createSocket: deps.createSocket, pace: budget.control } }
          : {}),
        ...(deps.log ? { log: deps.log } : {}),
      })
    },
    bringBack: async isOpen => (await import('./sharer/sharerHalf')).bringBackUsed(() => deps.context(), isOpen),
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
      // What the topic tells, for whoever does not subscribe.
      show: { scope: 'full' },
      startOver: { scope: 'full' },
      takeResumed: { scope: 'full' },
      ...Object.fromEntries(HALF_ACTIONS.map(action => [action, { scope: 'full' as const }])),
    },
    handle: async request => {
      if (request.route.act === 'show') return gate.state()
      if (request.route.act === 'startOver') return gate.startOver()
      if (request.route.act === 'takeResumed') return gate.takeResumed()
      if (request.route.act !== 'setOn') return gate.act(request.route.act, request.payload)
      const { on, noticeRead } = request.payload as { on: boolean; noticeRead?: boolean }
      return gate.setOn(on, noticeRead)
    },
  })
  return {
    ...gate,
    boot() {
      // Nothing waits for it.
      void import('./oldShareState')
        .then(({ dropOldShareState }) => dropOldShareState(() => deps.context(), deps.log))
        .catch(error => deps.log?.(`[modelShare] removing an earlier version's file did not start: ${String(error)}`))
      return gate.boot()
    },
    dispose() {
      gate.dispose()
      sayModelUsers(gate.users)
    },
  }
}
