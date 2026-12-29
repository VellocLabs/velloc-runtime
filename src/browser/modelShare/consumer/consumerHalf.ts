/**
 * Contract: the consumer's half of model sharing (F-47), loaded on demand by
 * `sharedProvidersGate.ts` and by nothing else. It ties the shared providers
 * to the runtime: a record with a settings entry is registered as a provider,
 * with the models its sharer last offered, and requests to it reach the
 * sharer. Stopping it takes the providers out of the lists again and deletes
 * nothing.
 */
import { reapplyProviderCatalog } from '../../../config/customProviderRegistry'
import type { ProviderDefinition } from '../../../config/nexusModelConfig/providerDefinition'
import { setSharedProviderDefinitions } from '../../../config/nexusModelConfig/providers'
import {
  dropSharedProviderListing,
  onRuntimeProviderConfigsChanged,
  publishListingsChanged,
  publishModProvidersChanged,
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
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { sha256 } from '../channel/handshake'
import { readShareState } from '../sharer/shareState'
import { stateFilesOver, type StateFiles } from '../stateFiles'
import type { SharedProvidersHalf } from '../sharedProvidersGate'
import { canMakeDeviceCode, makeDeviceCode } from '../deviceCode'
import { onPageThere } from '../direct/directPage'
import { reachDirectly } from '../direct/directSocket'
import { thisComputer } from '../thisComputer'
import { createDeviceKeys, indexedDbDeviceKeyRecords, type DeviceKeys } from './deviceKeys'
import { modelsOfOffer } from './offerReader'
import {
  SHARED_PROVIDERS_FILE,
  SHARED_PROVIDERS_UNREADABLE_FILE,
  SharedProviderStore,
  type SharedProviderRecord,
} from './sharedProviders'
import { createSharedProvidersService, type SharedProvidersPorts } from './sharedProvidersService'
import { viewOf } from './sharedProvidersState'

/** The file of the sharer's half, read only to tell this person's own invites. */
const SHARER_FILE = 'model-sharing.json'
const SHARER_UNREADABLE_FILE = 'model-sharing.unreadable.json'

export type ConsumerHalfOptions = {
  relay: { base: string; createSocket(url: string): SocketSurface }
  publish(): void
  files?: StateFiles
  sharerFiles?: Pick<StateFiles, 'read'>
  keys?: DeviceKeys
  openDirect?: SharedProvidersPorts['openDirect']
  onPersonActive?: SharedProvidersPorts['onPersonActive']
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

async function fingerprintIn(files: Pick<StateFiles, 'read'>): Promise<string | null> {
  try {
    const bytes = await files.read()
    const state = bytes && readShareState(JSON.parse(new TextDecoder().decode(bytes)))
    if (!state) return null
    const { x, y } = state.longTermKey
    const raw = new Uint8Array(65)
    raw[0] = 4
    raw.set(base64UrlDecode(x)!, 1)
    raw.set(base64UrlDecode(y)!, 33)
    return base64UrlEncode(await sha256(raw))
  } catch {
    // Not knowing it only means that one's own invite is not told apart before it is tried.
    return null
  }
}

/** The daily allowance as the usage figures every provider has. */
const usageOf = ({ offer }: SharedProviderRecord): PlanUsageSnapshot | undefined =>
  offer
    ? {
        windows: [
          { kind: 'daily', subject: 'shared_allowance', usedPercent: offer.usedPercent, resetsAt: offer.resetsAt * 1000 },
        ],
      }
    : undefined

const isText = (value: unknown): value is string => typeof value === 'string'

export async function startConsumerHalf(
  context: () => RuntimeContext,
  options: ConsumerHalfOptions,
): Promise<SharedProvidersHalf> {
  const log = options.log ?? (() => {})
  const store = await SharedProviderStore.open(
    options.files ?? stateFilesOver(context, SHARED_PROVIDERS_FILE, SHARED_PROVIDERS_UNREADABLE_FILE),
  )
  const sharerFiles = options.sharerFiles ?? stateFilesOver(context, SHARER_FILE, SHARER_UNREADABLE_FILE)
  const definitions = new Map<string, ProviderDefinition>()
  /** The models each listing was last made of, as text. */
  const listed = new Map<string, string>()
  /** The figures last put into the usage table, as text. */
  const shownUsage = new Map<string, string>()
  let disposed = false

  const service = createSharedProvidersService({
    store,
    keys: options.keys ?? createDeviceKeys(indexedDbDeviceKeyRecords(indexedDB)),
    relay: options.relay,
    entries: sharedEntries,
    writeEntry: writeSharedProviderEntry,
    ownFingerprint: () => fingerprintIn(sharerFiles),
    onChange: () => options.publish(),
    system: thisComputer,
    device: { available: canMakeDeviceCode, codeFor: makeDeviceCode },
    openDirect: options.openDirect ?? (() => reachDirectly(options.relay.base)),
    onWayBack: back => {
      globalThis.addEventListener?.('online', back)
      const stop = onPageThere(back)
      return () => {
        stop()
        globalThis.removeEventListener?.('online', back)
      }
    },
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

  /** Brings the runtime's provider lists in line with the records and the settings. */
  const sync = (): void => {
    if (disposed) return
    const entries = sharedEntries()
    const records = service.present()
    const next = records.map(({ id, sharerName }) => definitionOf(id, entries.get(id) || sharerName, sharerName))
    for (const id of [...definitions.keys()]) {
      if (!records.some(record => record.id === id)) takeOut(id)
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
    for (const record of records) {
      const usage = usageOf(record)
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
    state: () => ({ providers: service.present().map(record => viewOf(record, service.isChecking(record.id), service.wayOf(record.id))) }),
    async act(action, payload) {
      const { id, text, name, displayName, riskAccepted, infoAgreed, direct, on } =
        (payload ?? {}) as Record<'id' | 'text' | 'name' | 'displayName' | 'riskAccepted' | 'infoAgreed' | 'direct' | 'on', unknown>
      const given = isText(name) ? name : undefined
      if (action === 'preview' && isText(text)) return service.preview(text)
      if (action === 'add' && isText(text)) {
        return service.add(text, given, isText(displayName) ? displayName : undefined, riskAccepted === true, infoAgreed === true, direct !== false)
      }
      if (action === 'check' && isText(id)) return service.check(id)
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
    dispose() {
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
    },
  }
}
