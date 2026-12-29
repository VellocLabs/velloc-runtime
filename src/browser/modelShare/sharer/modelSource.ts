/**
 * Contract: the models of the providers this person has set up, as sharing
 * reads them (F-47). Everything is read from the runtime's own provider lists
 * and the model catalog; nothing is asked of a provider.
 */
import { waitForModelCatalog } from '../../../catalog/modelCatalogHolder'
import { isCustomBackendId } from '../../../config/customProviderRegistry'
import { NEXUS_MODEL_CONFIG } from '../../../config/nexusModelConfig'
import { resolveDocumentInputMode } from '../../../config/nexusModelConfig/documentInput'
import { findConfiguredModel } from '../../../config/nexusModelConfig/findConfiguredModel'
import { orderedTiers } from '../../../config/nexusModelConfig/providers/shared/listing'
import {
  contextWindowOf,
  getAvailableThinkingTiersForModel,
  getDefaultMaxOutputTokensForModel,
  getSupportsImageInputForModel,
  outputBudgetOf,
} from '../../../engine/contextWindow'
import { FALLBACK_MAX_OUTPUT_TOKENS } from '../../../engine/turn/modelRequestFields'
import { endpointHostname, isLoopbackHost } from '../../../models/endpoints/officialEndpoints'
import { resolveDriverBaseUrl } from '../../../models/drivers/driverRegistry'
import { providerRouterBoundsFor, providerRouterFor, routerReaches } from '../../../models/drivers/providerRouter'
import {
  onListingsChanged,
  onRuntimeProviderConfigsChanged,
  runtimeProviderConfigs,
  runtimeProviderConfigsLoaded,
} from '../../../models/drivers/runtimeProviders'
import { runtimePeerInstances, type PeerInstance } from '../../../mods/provider/nouns/providerPeersNoun'
import { runtimePeerCostDeps, type PeerCostDeps } from '../../../mods/provider/nouns/peerModelCost'
import type { PeerModel } from '../../../mods/provider/nouns/providerPeersTypes'
import { listPriceOf } from './listPrice'
import { DEFAULT_PRICE, type ModelPrice } from './spending'
import type { ModelSource, SharableModel } from './sharedModels'

/** How long the first look at the models waits for a price catalog that holds nothing yet. */
export const FIRST_PRICES_MS = 10_000

function isSetUp(instance: PeerInstance): boolean {
  if (instance.connected) return true
  // A server of one's own often takes no key.
  const config = runtimeProviderConfigs()[instance.id]
  return config !== undefined && (instance.source === 'custom' || config.lastVerification !== undefined)
}

const isRouter = (instance: PeerInstance): boolean => instance.router || providerRouterFor(instance.id) !== undefined

/**
 * This person has set the provider up themselves. Security: models someone else
 * shares with them stay out, since passing them on would spend that person's quota.
 */
const isOwn = (instance: PeerInstance): boolean => instance.source !== 'shared' && isSetUp(instance)

/** The host is this computer or an address of a private network. */
export function isOwnNetwork(baseUrl: string | undefined): boolean {
  const host = endpointHostname(baseUrl)
  if (!host) return false
  if (isLoopbackHost(host) || /\.(local|lan|internal|home\.arpa)$/.test(host)) return true
  return /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || /^\[?f[cd][0-9a-f]{2}:/.test(host)
}

/**
 * Downloads the catalog unless one that was downloaded is in use; says whether that is so now.
 * What came with the app knows only some models, and can be newer than what was downloaded.
 * Settles after `FIRST_PRICES_MS` at the latest, as not; never throws.
 */
async function catalogDownloaded(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>(resolve => {
    timer = setTimeout(() => resolve(false), FIRST_PRICES_MS)
  })
  const filled = async (): Promise<boolean> => {
    const catalog = await waitForModelCatalog(FIRST_PRICES_MS)
    if (!catalog) return false
    const { source } = await catalog.status()
    return source === 'live' || source === 'cache' || (await catalog.refresh()).lastError === undefined
  }
  const holds = await Promise.race([filled().catch(() => false), late])
  clearTimeout(timer)
  return holds
}

function onPricesUpdated(listener: () => void): () => void {
  let ended = false
  let stop: (() => void) | undefined
  void waitForModelCatalog(FIRST_PRICES_MS).then(catalog => {
    if (!ended) stop = catalog?.onUpdated(listener)
  }).catch(() => undefined)
  return () => {
    ended = true
    stop?.()
  }
}

function factsOf(instance: PeerInstance, model: PeerModel): Omit<SharableModel, 'listPrice'> {
  const { id: providerId } = instance
  const row = findConfiguredModel(providerId, model.id)
  const contextLength = model.contextWindow ?? contextWindowOf(model.id, providerId)
  const maxOutputTokens = model.maxOutputTokens ?? outputBudgetOf(model.id, providerId) ?? FALLBACK_MAX_OUTPUT_TOKENS
  const defaultOutput = getDefaultMaxOutputTokensForModel(model.id, providerId) ?? FALLBACK_MAX_OUTPUT_TOKENS
  const thinkingTiers = orderedTiers(getAvailableThinkingTiersForModel(model.id, providerId) ?? model.thinkingTiers ?? [])
  const defaultTier = row?.defaultThinkingTier
  return {
    providerId,
    providerLabel: instance.name ?? instance.label,
    modelId: model.id,
    displayName: model.name ?? row?.name ?? model.id,
    contextLength,
    maxOutputTokens,
    defaultOutputTokens: Math.min(defaultOutput, maxOutputTokens),
    thinkingTiers,
    defaultThinkingTier: defaultTier !== undefined && thinkingTiers.includes(defaultTier) ? defaultTier : null,
    tools: model.supportsTools,
    images: model.supportsImageInput ?? getSupportsImageInputForModel(model.id, providerId),
    pdfs: resolveDocumentInputMode({ configs: runtimeProviderConfigs() }, providerId, model.id) === 'native',
    local: isOwnNetwork(resolveDriverBaseUrl(providerId)),
    router: isRouter(instance),
    oneAtATime: NEXUS_MODEL_CONFIG.providers.find(provider => provider.providerId === instance.definition)?.maxConcurrentStreams === 1,
  }
}

/** Security: whoever runs a server, or writes a route, names its models, so such a name must not earn a dear model's price. */
const isSelfNamed = (instance: PeerInstance): boolean =>
  isRouter(instance) || instance.source === 'custom' || isCustomBackendId(instance.definition) || isOwnNetwork(resolveDriverBaseUrl(instance.id))
/** Null when the provider has no price of its own for it. */
const priceIn = async (instance: PeerInstance, modelId: string, prices: PeerCostDeps | undefined): Promise<ModelPrice | null> =>
  isSelfNamed(instance) ? null : listPriceOf(prices, instance.definition, modelId)

/** A provider a router manages is offered only through that router. */
const offered = (): PeerInstance[] =>
  runtimePeerInstances().filter(instance => instance.managedBy === undefined && isOwn(instance))

export function createModelSource(): ModelSource {
  let first: Promise<unknown> | undefined
  const pricesRead = (): Promise<unknown> => (first ??= catalogDownloaded())
  const describe = async (instance: PeerInstance, model: PeerModel, prices: PeerCostDeps | undefined): Promise<SharableModel> =>
    ({ ...factsOf(instance, model), listPrice: await priceIn(instance, model.id, prices) })
  return {
    hasProvider: providerId => !runtimeProviderConfigsLoaded() || Object.prototype.hasOwnProperty.call(runtimeProviderConfigs(), providerId),
    onProvidersChanged: onRuntimeProviderConfigsChanged,
    onModelsChanged(listener) {
      const stops = [onListingsChanged(listener), onRuntimeProviderConfigsChanged(listener), onPricesUpdated(listener)]
      return () => stops.forEach(stop => stop())
    },
    async list() {
      await pricesRead()
      const prices = await runtimePeerCostDeps()
      return Promise.all(offered().flatMap(instance =>
        instance.models.filter(model => model.picked).map(model => describe(instance, model, prices))))
    },
    async membersOf(routerId) {
      const routesTo = providerRouterBoundsFor(routerId)?.routesTo ?? []
      const within = runtimePeerInstances().filter(instance =>
        !isRouter(instance) && isOwn(instance) && routerReaches(routerId, routesTo, instance))
      return new Set(within.map(({ id }) => id))
    },
    async lacksPrices(models) {
      const priced = models.flatMap(({ providerId, modelId }) => {
        const instance = offered().find(({ id }) => id === providerId)
        return instance && !isSelfNamed(instance) ? [{ instance, modelId }] : []
      })
      if (priced.length === 0 || (await catalogDownloaded())) return false
      const prices = await runtimePeerCostDeps()
      const found = await Promise.all(priced.map(({ instance, modelId }) => priceIn(instance, modelId, prices)))
      return found.includes(null)
    },
    async priceAt(providerId, modelId) {
      const instance = runtimePeerInstances().find(({ id }) => id === providerId)
      return (instance && (await priceIn(instance, modelId, await runtimePeerCostDeps()))) ?? DEFAULT_PRICE
    },
    async find(providerId, modelId) {
      const instance = offered().find(({ id }) => id === providerId)
      const model = instance?.models.find(({ id }) => id === modelId)
      if (!instance || !model) return null
      return describe(instance, model, await runtimePeerCostDeps())
    },
  }
}
