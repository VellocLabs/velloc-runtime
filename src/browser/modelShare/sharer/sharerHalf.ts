/**
 * Contract: the sharer's half of model sharing (F-47), loaded on demand by
 * `modelShareGate.ts` and by nothing else. Reads this sharer's stored state,
 * starts its hub and keeps the connection to the relay. Without a relay nobody
 * can connect, and everything else about it can still be seen and changed.
 */
import { resolveModelId } from '../../../config/nexusModelConfig/modelEntryResolution'
import { modelSpeedOf, onModelSpeeds, refreshModelSpeeds } from '../../../models/usage/modelSpeedService'
import type { RuntimeContext } from '../../runtimeHub/types'
import { accountName } from '../../account/accountProtocol'
import { createBridgeRoute, type BrowserBridgeTransport } from '../../bridge/browserBridgeProtocol'
import type { SocketSurface } from '../../runtimeTransport'
import { withModelProviders } from '../../../models/drivers/driverTransport'
import { attachRequestLogBridge, readRequestLog, recordRequest } from '../../../models/usage/requestLogWriter'
import { base64UrlDecode } from '../base64url'
import { openDirect, stunFor } from '../direct/directSocket'
import { DeviceKeyError, fingerprintOf as hashOfKey, type DeviceKeys, type KeySlots } from '../../deviceKey/deviceKey'
import { removeSharedProviderEntry, runtimeProviderConfigs } from '../../../models/drivers/runtimeProviders'
import { sharedWithKnownKeys } from '../consumer/otherKeys'
import type { ControlPace } from '../dialBudget'
import { SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE } from '../consumer/sharedProviders'
import { removeEntriesOfKey } from '../keyData'
import { createShareHistory } from '../bill/history'
import { historyFilesOver } from '../historyFiles'
import { keptSpacesOver } from '../space/spaceFiles'
import { stateFilesOver } from '../stateFiles'
import { thisComputersKeys, thisComputersKeySlots } from '../thisComputersKeys'
import { createModelSource } from './modelSource'
import { modelUsers, type ModelUser } from './modelUsers'
import { createRelayLink, type RelayLinkState } from './relayLink'
import type { ModelSource } from './sharedModels'
import type { UserIssuer } from '../userStatement'
import { identityOf, type ShareState } from './shareState'
import { createSharingActions } from './sharingActions'
import { nextQuiet, sharerView, type ProfileName, type SharerView } from './sharerView'
import { dayEndOf, dayOf, dayStartOf, isSpendingMissing, withRebuilt, type Spending } from './spending'
import { REPLY_KEPT_SECONDS, markReplying, withPlacesBack } from './people'
import { ShareStore, randomBase64Url, type ShareFilesOf } from './shareStore'
import { afterAppStart } from './afterAppStart'
import { createSharingHub, type SharingHub } from './sharingHub'

/** The spaces this computer's key shares its models in, with their people. */
export const SPACES_FILE = 'spaces.json'
/** What the name of a kept file that could not be read begins with. */
export const SPACES_UNREADABLE_FILE = 'spaces.unreadable'

/** The stored state of each key. */
export const shareFilesOver = (context: () => RuntimeContext): ShareFilesOf => keyId =>
  stateFilesOver(context, keyId, SPACES_FILE, SPACES_UNREADABLE_FILE)

/**
 * A new sharer in the place of a stored one that cannot be used; no half may be running. What others shared with a key
 * that was given up leaves the settings.
 */
export async function startSharingOver(
  context: () => RuntimeContext, keys: DeviceKeys = thisComputersKeys, slots: Pick<KeySlots, 'inUse' | 'list'> = thisComputersKeySlots,
): Promise<void> {
  const before = await keys.inUse().catch(() => null)
  const { gaveUpKey } = await ShareStore.startOver(shareFilesOver(context), keys)
  if (!gaveUpKey) return
  const removing = before === null ? removeEntriesOfNoKey(context, slots) : removeEntriesOfKey(context, before)
  await removing.catch(error => console.warn(`[modelShare] removing what was shared with a key failed: ${String(error)}`))
}

/** The same for a key the host could not name: the entries that belong to no other, and none when that is not known. */
async function removeEntriesOfNoKey(context: () => RuntimeContext, slots: Pick<KeySlots, 'inUse' | 'list'>): Promise<void> {
  const others = await sharedWithKnownKeys(slots, keyId =>
    stateFilesOver(context, keyId, SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE))
  if (!others) return
  for (const [id, { source }] of Object.entries(runtimeProviderConfigs())) {
    if (source !== 'shared' || others.has(id)) continue
    await removeSharedProviderEntry(id).catch(error => console.warn(`[modelShare] removing the shared provider '${id}' failed: ${String(error)}`))
  }
}

/**
 * For a start of the app, before a half runs: only the shares that were in use when it last ended come back. Answers
 * them, or null when sharing is to stay off. Changes nothing once `isOpen` is false.
 */
export async function bringBackUsed(context: () => RuntimeContext, isOpen: () => boolean, keys: DeviceKeys = thisComputersKeys): Promise<{ keyId: string; back: readonly string[] | null }> {
  const store = await ShareStore.open(shareFilesOver(context), keys)
  const back = await store.change(before => {
    const { state, back } = isOpen() ? afterAppStart(before, Date.now()) : { state: before, back: [] }
    return { state, value: back }
  })
  await store.close()
  return { keyId: store.key.fingerprint, back }
}

/** The runtime's own model path over the host's current bridge; null while there is none. */
function modelPath(context: () => RuntimeContext): () => BrowserBridgeTransport | null {
  let over: BrowserBridgeTransport | null = null
  let path: BrowserBridgeTransport | null = null
  return () => {
    const direct = context().webUiBridge?.directBridge ?? null
    if (direct !== over) {
      over = direct
      path = direct && withModelProviders(direct)
      if (direct) attachRequestLogBridge(direct)
    }
    return path
  }
}

/** An answer that comes later than this counts as none, so that the page can still try. */
const COPY_WAIT_MS = 1_500

/** Writes through the host, which needs neither the page's focus nor a fresh click. */
async function copyThrough(via: BrowserBridgeTransport | null, text: string): Promise<boolean> {
  if (!via) return false
  const late = new Promise<false>(resolve => setTimeout(() => resolve(false), COPY_WAIT_MS))
  const written = via.request({ id: crypto.randomUUID(), route: createBridgeRoute('ui', 'writeClipboard'), payload: { text } })
  return Promise.race([written.then(answer => answer.ok, () => false), late])
}

/** Today's costs as the usage log has them, for a record that was lost. */
export async function rebuildSpending(
  nowMs: number,
  costs: (from: number, to: number) => Promise<readonly { person: string; costMicros: number }[]>,
): Promise<Spending> {
  const rows = await costs(dayStartOf(nowMs), nowMs + 1)
  const people = Object.fromEntries(rows.map(row => [row.person, Math.ceil(row.costMicros)]))
  return { day: dayOf(nowMs), people }
}

/** The log answers for no longer range at once. */
const LOG_RANGE_MS = 90 * 24 * 3600_000

/** What the people whose `total` is not known used since they joined, by the usage log. */
export async function rebuildTotals(
  state: ShareState,
  nowMs: number,
  costs: (from: number, to: number) => Promise<readonly { person: string; costMicros: number }[]>,
): Promise<ReadonlyMap<string, number>> {
  const missing = state.credentials.filter(({ total }) => total === null)
  const totals = new Map(missing.map(credential => [identityOf(credential), 0]))
  const first = Math.min(...missing.map(({ joinedAt }) => joinedAt * 1000))
  for (let to = nowMs + 1; to > first; to -= LOG_RANGE_MS) {
    for (const { person, costMicros } of await costs(Math.max(first, to - LOG_RANGE_MS), to)) {
      const sum = totals.get(person)
      if (sum !== undefined) totals.set(person, sum + Math.ceil(costMicros))
    }
  }
  return totals
}

/**
 * Whether the key with this fingerprint is gone or cannot be used, as the host
 * tells it. That nothing can be learnt, as while the host is away, does not count.
 */
export const isKeyLost = (keys: Pick<DeviceKeys, 'current'>, fingerprint: string): Promise<boolean> =>
  keys.current().then(
    key => key?.fingerprint !== fingerprint,
    (error: unknown) => error instanceof DeviceKeyError && error.code !== 'key_unavailable',
  )

export type SharerHalfDeps = {
  runtimeVersion: string
  /** This computer's key; the host's unless said otherwise. */
  keys?: DeviceKeys
  log?(message: string): void
  /** Absent: nobody can connect. */
  relay?: { base: string; createSocket(url: string): SocketSurface; pace?: ControlPace }
  models?: ModelSource
  /** Whose statements of user ids count; the account service's unless said otherwise. */
  userIssuer?: UserIssuer
  /** This computer's key can no longer be used, or is another one: a new start says which. */
  onKeyLost?(): void
  /** What `view` answers is not what it answered before. */
  onView?(): void
  /** Absent: the name is only the one given with the last new share. */
  profileName?: ProfileName
}

/** Several changes this close together are told once. */
const VIEW_DELAY_MS = 50

export type SharerHalf = Omit<SharingHub, 'dispose'> & {
  /** The key whose shares these are. */
  keyId: string
  act(action: string, payload: unknown): Promise<unknown>
  view(): SharerView
  /** Who is using the models now, whether or not `onView` told of it: a reply that runs moves their `until`. */
  users(): ModelUser[]
  relayState(): RelayLinkState
  nameChanged(fullName: string): void
  /** `goesOn`: a half with the same shares is to follow, so who uses them stays on record. */
  dispose(goesOn?: boolean): Promise<void>
}

export async function startSharerHalf(context: () => RuntimeContext, deps: SharerHalfDeps): Promise<SharerHalf> {
  const log = deps.log ?? (() => {})
  const keys = deps.keys ?? thisComputersKeys
  const store = await ShareStore.open(shareFilesOver(context), keys)
  if (!store.state.placesBack) {
    const ctx = { now: Math.floor(Date.now() / 1000), random: randomBase64Url }
    await store.change(state => ({ state: withPlacesBack(state, ctx), value: null }))
  }
  /** Follows the profile; a name that no invite could say leaves the last one. */
  const follow = async (fullName: string): Promise<void> => {
    const sharerName = accountName(fullName)
    if (sharerName !== '' && sharerName !== store.state.sharerName) {
      await store.change(state => ({ state: { ...state, sharerName }, value: null }))
    }
  }
  const nameTrouble = (error: unknown): void => log(`[modelShare] the name in the profile was not followed: ${String(error)}`)
  await deps.profileName?.read().then(follow).catch(nameTrouble)
  const send = modelPath(context)
  const hostPort = () => context().webUiBridge?.directBridge
  const costs = async (from: number, to: number) => {
    const answer = await readRequestLog(hostPort, usage => usage.query({ from, to, by: 'person' }))
    return answer.by === 'person' ? answer.people : []
  }
  if (isSpendingMissing(store.state, Date.now())) {
    const spending = await rebuildSpending(Date.now(), costs).catch(error => {
      log(`[modelShare] rebuilding the day's costs failed: ${String(error)}`)
      return null
    })
    // A record that could not be rebuilt stays missing, so the next start tries again.
    if (spending) await store.change(state => ({ state: { ...state, spending: withRebuilt(state, Date.now(), spending) }, value: null }))
  }
  if (store.state.credentials.some(({ total }) => total === null)) {
    const totals = await rebuildTotals(store.state, Date.now(), costs).catch(error => {
      log(`[modelShare] rebuilding the people's totals failed: ${String(error)}`)
      return null
    })
    if (totals) {
      await store.change(state => ({
        state: { ...state, credentials: state.credentials.map(one => ({ ...one, total: one.total ?? totals.get(identityOf(one)) ?? null })) },
        value: null,
      }))
    }
  }
  const models = deps.models ?? createModelSource()
  let hub: SharingHub | null = null
  let telling: ReturnType<typeof setTimeout> | undefined
  let later: ReturnType<typeof setTimeout> | undefined
  let told = ''
  let stopped = false
  const relay = deps.relay
    ? createRelayLink({
        ...deps.relay,
        hostToken: store.state.hostToken,
        acceptLeg: socket => (hub ? hub.acceptLeg(socket) : socket.close(1000)),
        onState: state => {
          log(`[modelShare] relay: ${state}`)
          changed()
        },
      })
    : null
  const checkKey = async (): Promise<void> => {
    if ((await isKeyLost(keys, store.key.fingerprint)) && !stopped) deps.onKeyLost?.()
  }
  const history = createShareHistory(historyFilesOver(context, store.key.fingerprint), 'sharer', () => Date.now(), log)
  const running = createSharingHub({
    store,
    runtimeVersion: deps.runtimeVersion,
    models,
    speeds: {
      // The log names a followed model line by the model it ran.
      of: (providerId, modelId) => modelSpeedOf(providerId, resolveModelId(providerId, modelId)),
      refresh: async () => {
        if (hostPort()) await refreshModelSpeeds(() => hostPort()!)
      },
      onChange: onModelSpeeds,
    },
    send,
    record: (row, via) => recordRequest(row, via),
    history,
    spaces: keptSpacesOver(context, store.key.fingerprint),
    ...(deps.userIssuer ? { userIssuer: deps.userIssuer } : {}),
    ...(deps.relay ? { answerDirect: offer => openDirect(stunFor(deps.relay!.base), offer) } : {}),
    onKnocks: hashes => relay?.setKnocks(hashes),
    onChanged: () => changed(),
    onSignFailed: () => void checkKey(),
    log,
  })
  hub = running

  /** By device key; null while it is worked out. */
  const fingerprints = new Map<string, string | null>()
  const fingerprintOf = (deviceKey: string): string | null => {
    const known = fingerprints.get(deviceKey)
    if (known !== undefined) return known
    fingerprints.set(deviceKey, null)
    void hashOfKey(base64UrlDecode(deviceKey)!).then(hash => {
      fingerprints.set(deviceKey, hash)
      changed()
    })
    return null
  }
  const view = (): SharerView => sharerView({
    state: running.state(),
    nowMs: Date.now(),
    serving: relay !== null,
    relay: relay?.state ?? 'off',
    running: running.running(),
    lastModel: running.lastModel,
    refusing: running.refusing(),
    wayOf: running.wayOf,
    fingerprintOf,
    offered: share => running.offered(share).length,
  })
  const replyingNow = (): ReadonlySet<string> => new Set(running.running().map(({ credentialId }) => credentialId))
  function keepInUse(inUse: readonly string[]): void {
    if (inUse.join() === store.state.inUse.join()) return
    void store.keep(state => ({ ...state, inUse })).catch(error => log(`[modelShare] saving which shares are in use failed: ${String(error)}`))
  }
  function tell(): void {
    telling = undefined
    const nowMs = Date.now()
    const replying = replyingNow()
    if (replying.size > 0) {
      void store.keep(state => markReplying(state, Math.floor(nowMs / 1000), replying))
        .catch(error => log(`[modelShare] saving when the models were used failed: ${String(error)}`))
    }
    const now = JSON.stringify(view())
    if (now !== told) deps.onView?.()
    told = now
    const users = modelUsers(running.state(), replying, nowMs)
    // Kept as it changes, since nothing is written when the app is ended.
    keepInUse([...new Set(users.flatMap(({ shares }) => shares))].sort())
    // A day that ends changes it with nothing happening, and so does a person who has gone quiet.
    clearTimeout(later)
    const moments = [dayEndOf(nowMs), nextQuiet(running.state(), nowMs), ...users.map(({ until }) => until), replying.size > 0 ? nowMs + REPLY_KEPT_SECONDS * 1000 : null]
    later = setTimeout(changed, Math.min(...moments.map(moment => moment ?? Infinity)) - nowMs + 1)
  }
  function changed(): void {
    if (!stopped) telling ??= setTimeout(tell, VIEW_DELAY_MS)
  }
  changed()
  void running.refreshModels().catch(error => log(`[modelShare] reading the shared models failed: ${String(error)}`))
  void relay?.start().catch(error => log(`[modelShare] the relay link did not start: ${String(error)}`))
  return {
    ...running,
    keyId: store.key.fingerprint,
    relayState: () => relay?.state ?? 'off',
    act: createSharingActions({
      state: running.state,
      change: running.change,
      models,
      offered: running.offered,
      refresh: running.refreshModels,
      fingerprint: store.key.fingerprint,
      copy: text => copyThrough(send(), text),
      retryRelay: () => relay?.retry(),
      usage: async from => {
        const to = Date.now() + 1
        const answer = await readRequestLog(hostPort, log => log.query({ from, to, by: 'person_day', tzOffsetMinutes: -new Date().getTimezoneOffset() }))
        return answer.by === 'person_day' ? answer.days : []
      },
      now: () => Date.now(),
      onName: name => {
        void deps.profileName?.read()
          .then(fullName => (accountName(fullName) === name ? undefined : deps.profileName?.write(name)))
          .catch(nameTrouble)
      },
    }),
    view,
    users: () => modelUsers(running.state(), replyingNow(), Date.now()),
    nameChanged: fullName => { void follow(fullName).then(changed, nameTrouble) },
    dispose(goesOn = false) {
      stopped = true
      // Turned off, or with another key in use, nobody uses them when the app ends later.
      if (!goesOn) keepInUse([])
      clearTimeout(telling)
      clearTimeout(later)
      relay?.stop()
      return running.dispose().finally(() => Promise.all([store.close(), history.close()]))
    },
  }
}
