/**
 * Contract: the consumer's half of model sharing (F-47), loaded on demand by
 * `sharedProvidersGate.ts` and by nothing else. It ties the shared providers
 * to the runtime: a record with a settings entry is registered as a provider,
 * with the models its sharer last offered, and requests to it reach the
 * sharer. The records are those of this computer's key in use. Without a key that
 * can be told there are none and none can be added; the shared providers of the
 * settings are then listed by their names, with what is wrong with the key, but for
 * those of another key. Stopping it takes the providers out of the lists again and
 * deletes nothing.
 */
import { putSharedModelSpeeds } from '../../../models/usage/modelSpeedService'
import { currentUiChannel } from '../../../branding/updateChannels'
import { reapplyProviderCatalog } from '../../../config/customProviderRegistry'
import type { ProviderDefinition } from '../../../config/nexusModelConfig/providerDefinition'
import { setSharedProviderDefinitions } from '../../../config/nexusModelConfig/providers'
import {
  dropSharedProviderListing,
  onRuntimeProviderConfigsChanged,
  publishListingsChanged,
  publishModProvidersChanged,
  removeSharedProviderEntry,
  runtimeProviderConfigs,
  setSharedProviderListing,
  writeSharedProviderEntry,
} from '../../../models/drivers/runtimeProviders'
import { putProviderUsage } from '../../../models/drivers/providerUsageService'
import { setSharedModelSource } from '../../../models/drivers/sharedModelStream'
import { SHARED_PROVIDER_ICON_SVG } from '../../../config/sharedProviderId'
import type { PlanUsageSnapshot } from '../../../models/usage/planUsage'
import type { RuntimeContext } from '../../runtimeHub/types'
import { wireError } from '../../runtimeProtocol'
import type { SocketSurface } from '../../runtimeTransport'
import { DeviceKeyError, type DeviceKey, type DeviceKeys, type KeySlots } from '../../deviceKey/deviceKey'
import { ACCOUNT_FILE, ACCOUNT_UNREADABLE_FILE, readNote } from '../../account/savedAccount'
import { onReturn } from '../networkReturn'
import { createShareHistory, type HistoryFiles } from '../bill/history'
import { dropOldHistory, historyFilesOver } from '../historyFiles'
import { keptSpacesOver } from '../space/spaceFiles'
import { stateFilesOver, type StateFiles } from '../stateFiles'
import { renewStatement } from '../statementRenewal'
import { isStatementLive } from '../userStatement'
import type { SharedProvidersHalf } from '../sharedProvidersGate'
import { canMakeDeviceCode, makeDeviceCode } from '../deviceCode'
import type { DialBudget } from '../dialBudget'
import { onPageThere } from '../direct/directPage'
import { reachDirectly } from '../direct/directSocket'
import { linuxDistribution } from '../linuxDistribution'
import { thisComputer } from '../thisComputer'
import { thisComputersKeys, thisComputersKeySlots } from '../thisComputersKeys'
import { modelsOfOffer, usedOf } from './offerReader'
import { sharedWithKnownKeys } from './otherKeys'
import {
  SHARED_PROVIDERS_FILE,
  SHARED_PROVIDERS_UNREADABLE_FILE,
  SharedProviderStore,
  type SharedProviderRecord,
} from './sharedProviders'
import { createSharedProvidersService, type SharedProvidersPorts } from './sharedProvidersService'
import { isKeyFailure, viewOf, viewWithoutKey, type KeyFailure } from './sharedProvidersState'

/** Longest that accepting an invite waits for the account service; less than `LAST_CHANGE_MS`, so that stopping sees the end of it. */
const STATEMENT_WAIT_MS = 4_000

export type ConsumerHalfOptions = {
  relay: { base: string; createSocket(url: string): SocketSurface }
  publish(): void
  budget?: DialBudget
  /** The file of the key with this fingerprint. */
  files?(keyId: string): StateFiles
  /** Where the lines of bills are kept with their slips. Absent: on the host, unless `files` says where the state is. */
  historyFiles?(keyId: string): HistoryFiles
  keys?: DeviceKeys
  slots?: Pick<KeySlots, 'inUse' | 'list'>
  openDirect?: SharedProvidersPorts['openDirect']
  /** What is remembered of the account that the key belongs to. */
  accountFiles?(keyId: string): Pick<StateFiles, 'read'>
  statementWaitMs?: number
  onPersonActive?: SharedProvidersPorts['onPersonActive']
  /** Another key is in use, or the one that could not be told when this began can be now: a half that has it is to take the place of this one. */
  onKeyTold?(keyId: string): void
  timeouts?: SharedProvidersPorts['timeouts']
  now?(): number
  log?(message: string): void
}

/** The settings entries of shared providers, with the name each has. */
function sharedEntries(): Map<string, string> {
  const entries = new Map<string, string>()
  for (const [id, config] of Object.entries(runtimeProviderConfigs())) {
    if (config.source === 'shared') entries.set(id, config.displayName?.trim() ?? '')
  }
  return entries
}

/** The balance as the usage figures every provider has. `name`: what the shared provider is called here. */
function usageOf({ offer, sharerName }: Pick<SharedProviderRecord, 'offer' | 'sharerName'>, name: string): PlanUsageSnapshot | undefined {
  if (!offer) return undefined
  const { period, start, added, usedPercent, resetsAt } = offer.balance
  const share = { name, sharer: sharerName, used: usedOf(offer.balance), total: start + added, start }
  return {
    windows: [
      period === 'none'
        ? { kind: 'daily', subject: 'shared_budget', usedPercent, share }
        : { kind: 'daily', subject: 'shared_allowance', usedPercent, resetsAt: resetsAt * 1000, share },
    ],
  }
}

/** The key in use, made when there is none, or why the host has none that could be told. */
const keyInUse = async (keys: DeviceKeys): Promise<{ keyId?: string; problem?: KeyFailure }> => {
  try {
    return { keyId: (await keys.inUse()) ?? (await keys.obtain()).fingerprint }
  } catch (error) {
    // While the host is away nothing is known, and a later start may tell.
    if (error instanceof DeviceKeyError && isKeyFailure(error.code)) return { problem: error.code }
    throw error
  }
}

const NO_FILES: StateFiles = {
  read: async () => null,
  write: () => Promise.reject(new DeviceKeyError('key_unavailable')),
  setAside: async () => undefined,
}

/** How long a half that ends waits for an invite being redeemed. */
const LAST_CHANGE_MS = 5_000

const isText = (value: unknown): value is string => typeof value === 'string'

export async function startConsumerHalf(
  context: () => RuntimeContext,
  options: ConsumerHalfOptions,
): Promise<SharedProvidersHalf> {
  const log = options.log ?? (() => {})
  const keys = options.keys ?? thisComputersKeys
  const first = await keyInUse(keys)
  const { keyId } = first
  /** Why the key cannot be told, as last found; a half that has its key has none. */
  let problem = first.problem
  const distribution = await linuxDistribution(context)
  const startedAt = (options.now ?? Date.now)()
  const filesOf = options.files ?? (id => stateFilesOver(context, id, SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE))
  const store = await SharedProviderStore.open(keyId === undefined ? NO_FILES : filesOf(keyId))
  /** Of other keys than the one that cannot be told; null: that is not known. */
  const readForeign = () => sharedWithKnownKeys(options.slots ?? thisComputersKeySlots, filesOf).catch(() => null)
  let foreign = problem === undefined ? null : await readForeign()
  /** Another key put in use has a half of its own, which is about to take the place of this one. */
  const only = async <T extends DeviceKey | null>(step: Promise<T>): Promise<T> => {
    const key = await step
    if (key?.fingerprint !== keyId) throw new DeviceKeyError('key_unavailable')
    return key
  }
  const definitions = new Map<string, ProviderDefinition>()
  /** The models each listing was last made of, as text. */
  const listed = new Map<string, string>()
  /** The figures last put into the usage table, as text. */
  const shownUsage = new Map<string, string>()
  let disposed = false

  /** Signing in is there on the beta channel only. */
  const userStatement = async (renews = false): Promise<string | null> => {
    if (keyId === undefined || currentUiChannel() !== 'beta') return null
    const files = options.accountFiles?.(keyId) ?? stateFilesOver(context, keyId, ACCOUNT_FILE, ACCOUNT_UNREADABLE_FILE)
    const { saved } = await readNote(files)
    if (saved?.fingerprint !== keyId) return null
    const { userStatement: statement } = saved
    if (statement !== null && isStatementLive(statement, (options.now ?? Date.now)() / 1000)) return statement
    if (!renews) return null
    let late: ReturnType<typeof setTimeout> | undefined
    const isWaitOver = new Promise<void>(resolve => (late = setTimeout(resolve, options.statementWaitMs ?? STATEMENT_WAIT_MS)))
    await Promise.race([renewStatement(), isWaitOver]).finally(() => clearTimeout(late))
    return userStatement()
  }

  const historyOf = options.historyFiles ?? (options.files ? null : (id: string) => historyFilesOver(context, id))
  const history = keyId === undefined || !historyOf ? null : createShareHistory(historyOf(keyId), 'consumer', () => Date.now(), log)
  if (!options.files) void dropOldHistory(context, Date.now()).catch(error => log(`[sharedProviders] removing old history failed: ${String(error)}`))
  const service = createSharedProvidersService({
    store,
    keys: { current: () => only(keys.current()), obtain: () => only(keys.obtain()) },
    relay: options.relay,
    entries: sharedEntries,
    writeEntry: writeSharedProviderEntry,
    onChange: () => options.publish(),
    system: () => thisComputer(distribution),
    userStatement,
    device: { available: canMakeDeviceCode, codeFor: makeDeviceCode },
    openDirect: options.openDirect ?? (() => reachDirectly(options.relay.base)),
    onReturn,
    onPageThere,
    ...(history ? { history } : {}),
    ...(keyId === undefined || options.files ? {} : { spaces: keptSpacesOver(context, keyId) }),
    ...(options.budget ? { budget: options.budget } : {}),
    ...(options.onPersonActive ? { onPersonActive: options.onPersonActive } : {}),
    log,
    ...(options.now ? { now: options.now } : {}),
    ...(options.timeouts ? { timeouts: options.timeouts } : {}),
  })

  const definitionOf = (id: string, label: string, sharedBy: string): ProviderDefinition => {
    const known = definitions.get(id)
    if (known && known.label === label && known.sharedBy === sharedBy) return known
    return {
      config: { providerId: id, filterMode: 'passthrough', models: [] },
      label,
      iconSvg: SHARED_PROVIDER_ICON_SVG,
      sharedBy,
      runtimeOnly: true,
    }
  }

  const takeOut = (id: string): void => {
    definitions.delete(id)
    listed.delete(id)
    shownUsage.delete(id)
    dropSharedProviderListing(id)
    putProviderUsage(id, undefined, 0)
  }

  /** What the lists show: the providers of the key in use, or without one the names in the settings. */
  const shown = (): Pick<SharedProviderRecord, 'id' | 'sharerName' | 'offer' | 'checkedAt'>[] =>
    problem === undefined
      ? service.present()
      : [...sharedEntries()].filter(([id]) => !foreign?.has(id)).map(([id, name]) => ({ id, sharerName: name || id, offer: null, checkedAt: null }))

  /** What a page offers follows it: starting over only for a key that is lost, not while the client can read none. */
  const nowProblem = async (found: KeyFailure): Promise<void> => {
    if (problem === undefined || problem === found) return
    problem = found
    foreign = (await readForeign()) ?? foreign
    sync()
  }

  /**
   * Another key in the place of one that can never be opened here again, without what was shared with that one:
   * its settings entries would be left with nothing to show or remove them.
   */
  const startOver = async (): Promise<{ ok: true }> => {
    const found = await keys.current().then(() => null, (error: unknown) => error instanceof DeviceKeyError ? error.code : null)
    if (found !== null && isKeyFailure(found)) await nowProblem(found)
    if (found !== 'key_unreadable') throw wireError('conflict', 'nothing here ends by starting over')
    // Read again: only what is known now not to be another key's may go. A damaged file of all keys leaves no other key.
    const known = await readForeign()
    if (problem !== undefined) {
      if (!known && foreign) throw wireError('conflict', 'what is shared with the other keys cannot be read now')
      foreign = known
    }
    const own = problem === undefined ? service.present().map(({ id }) => id) : []
    const lost = known ? [...sharedEntries().keys()].filter(id => !known.has(id)) : own
    // First, so that starting over can be asked for again when one of them stays.
    for (const id of lost) await removeSharedProviderEntry(id)
    const { fingerprint } = await keys.renew()
    options.onKeyTold?.(fingerprint)
    return { ok: true }
  }

  /** Brings the runtime's provider lists in line with the records and the settings. */
  const sync = (): void => {
    if (disposed) return
    const entries = sharedEntries()
    const records = shown()
    const nameOf = ({ id, sharerName }: Pick<SharedProviderRecord, 'id' | 'sharerName'>): string => entries.get(id) || sharerName
    const next = records.map(record => definitionOf(record.id, nameOf(record), record.sharerName))
    for (const id of [...definitions.keys()]) {
      if (records.some(record => record.id === id)) continue
      takeOut(id)
      putSharedModelSpeeds(id, null)
    }
    for (const definition of next) {
      const id = definition.config.providerId
      // A new definition starts with no rows of its own.
      if (definitions.get(id) !== definition) listed.delete(id)
      definitions.set(id, definition)
    }
    const changed = setSharedProviderDefinitions(next)
    if (changed) reapplyProviderCatalog()
    const relisted: string[] = []
    for (const { id, offer } of records) {
      const models = modelsOfOffer(offer)
      const text = JSON.stringify(models)
      if (listed.get(id) === text) continue
      listed.set(id, text)
      setSharedProviderListing(id, models)
      relisted.push(id)
    }
    for (const { id, offer } of records) {
      putSharedModelSpeeds(id, Object.fromEntries((offer?.models ?? []).flatMap(({ row, speed }) => (speed ? [[row, speed]] : []))))
    }
    for (const record of records) {
      const usage = usageOf(record, nameOf(record))
      const text = JSON.stringify(usage ?? null)
      if ((shownUsage.get(record.id) ?? 'null') === text) continue
      shownUsage.set(record.id, text)
      putProviderUsage(record.id, usage, record.checkedAt ?? 0)
    }
    if (changed) void publishModProvidersChanged()
    else if (relisted.length > 0) void publishListingsChanged(relisted)
    options.publish()
  }

  store.onChange = sync
  const stopWatching = onRuntimeProviderConfigsChanged(sync)
  setSharedModelSource(service.source)
  sync()

  return {
    ...(keyId === undefined ? {} : { keyId }),
    state: () => {
      const found = problem
      return {
        providers: found === undefined
          ? service.present().map(record => viewOf(record, service.isChecking(record.id), service.wayOf(record.id)))
          : shown().map(({ id, sharerName }) => viewWithoutKey(id, sharerName, found, startedAt)),
      }
    },
    async act(action, payload) {
      const { id, text, name, displayName, riskAccepted, infoAgreed, direct, on, pressed } =
        (payload ?? {}) as Record<'id' | 'text' | 'name' | 'displayName' | 'riskAccepted' | 'infoAgreed' | 'direct' | 'on' | 'pressed', unknown>
      const given = isText(name) ? name : undefined
      if (action === 'startOver') return startOver()
      if (problem !== undefined && isText(id)) {
        if (action === 'check') {
          const now = await keyInUse(keys)
          if (now.keyId !== undefined) options.onKeyTold?.(now.keyId)
          if (now.problem) await nowProblem(now.problem)
          return { status: now.problem ?? problem }
        }
        if (action === 'replaceInvite') return { ok: false, refusal: problem }
        throw wireError('conflict', `sharedProviders.${action}: this computer has no key to use`)
      }
      if (action === 'preview' && isText(text)) return service.preview(text)
      if (action === 'add' && isText(text)) {
        return service.add(text, given, isText(displayName) ? displayName : undefined, riskAccepted === true, infoAgreed === true, direct !== false)
      }
      if (action === 'check' && isText(id)) return service.check(id, pressed === true)
      if (action === 'acceptAutoRun' && isText(id)) return service.acceptAutoRun(id).then(() => ({ ok: true }))
      if (action === 'acceptBill' && isText(id)) {
        service.acceptBill(id)
        return { ok: true }
      }
      if (action === 'setDirect' && isText(id) && typeof on === 'boolean') return service.setDirect(id, on).then(() => ({ ok: true }))
      if (action === 'takeBackInfo' && isText(id)) return service.takeBackInfo(id).then(() => ({ ok: true }))
      if (action === 'replaceInvite' && isText(id) && isText(text)) return service.replaceInvite(id, text, given, infoAgreed === true)
      throw wireError('bad_payload', `sharedProviders.${action}: not a request this action takes`)
    },
    removed: id => service.removed(id),
    async dispose() {
      disposed = true
      stopWatching()
      store.onChange = null
      service.dispose()
      setSharedModelSource(undefined)
      for (const id of [...definitions.keys()]) takeOut(id)
      if (setSharedProviderDefinitions([])) {
        reapplyProviderCatalog()
        void publishModProvidersChanged()
      }
      // A place that a sharer is giving away now would be lost with the answer.
      let late: ReturnType<typeof setTimeout> | undefined
      await Promise.race([service.settled(), new Promise(resolve => { late = setTimeout(resolve, LAST_CHANGE_MS) })])
      clearTimeout(late)
      // What the closed connections still tell of their last requests is written too.
      await new Promise(resolve => setTimeout(resolve, 0))
      await Promise.all([store.close(), history?.close()])
    },
  }
}
