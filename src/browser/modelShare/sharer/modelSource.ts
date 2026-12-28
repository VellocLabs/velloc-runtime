/**
 * Contract: the models of the providers this person has set up, as sharing
 * reads them (F-47). Everything is read from the runtime's own provider lists
 * and the model catalog; nothing is asked of a provider.
 */
import { waitForModelCatalog } from '../../../catalog/modelCatalogHolder'
import { NEXUS_MODEL_CONFIG } from '../../../config/nexusModelConfig'
import { deriveCanonicalModelId } from '../../../config/nexusModelConfig/patterns'
import { catalogKeysOf } from '../../../config/nexusModelConfig/catalogFigures'
import { resolveDocumentInputMode } from '../../../config/nexusModelConfig/documentInput'
import { findConfiguredModel } from '../../../config/nexusModelConfig/findConfiguredModel'
import { BUILTIN_PROVIDER_DEFINITIONS, getProviderDefinition } from '../../../config/nexusModelConfig/providers'
import { orderedTiers } from '../../../config/nexusModelConfig/providers/shared/listing'
import {
  contextWindowOf,
  getAvailableThinkingTiersForModel,
  getDefaultMaxOutputTokensForModel,
  getSupportsImageInputForModel,
  outputBudgetOf,
} from '../../../engine/contextWindow'
import { FALLBACK_MAX_OUTPUT_TOKENS } from '../../../engine/turn/modelRequestFields'
import { getModelPricing } from '../../../engine/usageCost'
import { endpointHostname, isLoopbackHost } from '../../../models/endpoints/officialEndpoints'
import { resolveDriverBaseUrl } from '../../../models/drivers/driverRegistry'
import { providerRequestSeamFor } from '../../../models/drivers/providerRequestSeam'
import { providerRouterFor } from '../../../models/drivers/providerRouter'
import { onRuntimeProviderConfigsChanged, runtimeProviderConfigs, runtimeProviderConfigsLoaded } from '../../../models/drivers/runtimeProviders'
import { runtimePeerInstances, type PeerInstance } from '../../../mods/provider/nouns/providerPeersNoun'
import { runtimePeerCostDeps } from '../../../mods/provider/nouns/peerModelCost'
import type { PeerModel } from '../../../mods/provider/nouns/providerPeersTypes'
import type { ModelSource, SharableModel, Unshareable } from './sharedModels'
import type { EffectivePrice, SharePrice } from './spending'

/** How long a provider mod may take to load before its models count as not shareable. */
const MOD_READY_MS = 5_000

/** How long the first look at the models waits for a price catalog that holds nothing yet. */
export const FIRST_PRICES_MS = 10_000

/**
 * Security: a mod that reads or changes requests would see what consumers
 * send. While it is not known whether it does, it counts as if it did.
 */
async function modSeesRequests(providerId: string): Promise<boolean> {
  const seam = providerRequestSeamFor(providerId)
  if (!seam) return true
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // A mod need not heed the signal, so the wait ends without it too.
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      abort.abort()
      reject(new Error('the mod did not load in time'))
    }, MOD_READY_MS)
  })
  try {
    await Promise.race([seam.whenReady?.(abort.signal), late])
  } catch {
    return true
  } finally {
    clearTimeout(timer)
  }
  return seam.request !== undefined || seam.retry !== undefined || seam.signNeeds === 'body'
}

function isSetUp(instance: PeerInstance): boolean {
  if (instance.connected) return true
  // A server of one's own often takes no key.
  const config = runtimeProviderConfigs()[instance.id]
  return config !== undefined && (instance.source === 'custom' || config.lastVerification !== undefined)
}

async function unshareableOf(instance: PeerInstance): Promise<Unshareable | null> {
  if (instance.source === 'shared') return 'shared_provider'
  if (instance.router || instance.managedBy !== undefined || providerRouterFor(instance.id)) return 'router'
  const definition = getProviderDefinition(instance.definition) ?? getProviderDefinition(instance.id)
  if (definition?.shareable === false) return 'not_allowed'
  if (!isSetUp(instance)) return 'not_set_up'
  if (instance.source === 'mod' && (await modSeesRequests(instance.id))) return 'mod_hooks'
  return null
}

/** The host is this computer or an address of a private network. */
export function isOwnNetwork(baseUrl: string | undefined): boolean {
  const host = endpointHostname(baseUrl)
  if (!host) return false
  if (isLoopbackHost(host) || /\.(local|lan|internal|home\.arpa)$/.test(host)) return true
  return /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || /^\[?f[cd][0-9a-f]{2}:/.test(host)
}

type Lookup = NonNullable<Awaited<ReturnType<typeof runtimePeerCostDeps>>>

async function listPriceOf(prices: Lookup | undefined, definition: string, modelId: string): Promise<EffectivePrice | null> {
  const named = prices?.keysOf(definition) ?? []
  for (const key of named.length > 0 ? named : [definition]) {
    const cost = (await prices?.lookup(key, modelId).catch(() => undefined))?.cost
    if (!cost || !Number.isFinite(cost.input) || !Number.isFinite(cost.output)) continue
    // The catalog has no figure for writing to a cache; where one is known, it follows this provider's input price.
    const known = getModelPricing(modelId)
    return {
      input: cost.input,
      output: cost.output,
      cacheRead: cost.cacheRead ?? cost.input,
      ...(known ? { cacheWrite: (cost.input * known.cacheCreate) / known.input } : {}),
    }
  }
  return null
}

/** Settles once the catalog holds something, a download of it failed, or `FIRST_PRICES_MS` passed; never throws. */
async function firstPrices(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<void>(resolve => {
    timer = setTimeout(resolve, FIRST_PRICES_MS)
  })
  const filled = async (): Promise<void> => {
    const catalog = await waitForModelCatalog(FIRST_PRICES_MS)
    if ((await catalog?.status())?.source === 'none') await catalog?.refresh()
  }
  await Promise.race([filled().catch(() => undefined), late])
  clearTimeout(timer)
}

function factsOf(instance: PeerInstance, model: PeerModel): Omit<SharableModel, 'listPrice' | 'unshareable'> {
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
    oneAtATime: NEXUS_MODEL_CONFIG.providers.find(provider => provider.providerId === instance.definition)?.maxConcurrentStreams === 1,
  }
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

export function createModelSource(): ModelSource {
  let first: Promise<void> | undefined
  const pricesRead = (): Promise<void> => (first ??= firstPrices())
  const describe = async (
    instance: PeerInstance,
    models: readonly PeerModel[],
    prices: Lookup | undefined,
  ): Promise<SharableModel[]> => {
    const unshareable = await unshareableOf(instance)
    return Promise.all(models.map(async model => ({
      ...factsOf(instance, model),
      listPrice: await listPriceOf(prices, instance.definition, model.id),
      unshareable,
    })))
  }
  return {
    hasProvider: providerId => !runtimeProviderConfigsLoaded() || Object.prototype.hasOwnProperty.call(runtimeProviderConfigs(), providerId),
    onProvidersChanged: onRuntimeProviderConfigsChanged,
    async list() {
      await pricesRead()
      const prices = await runtimePeerCostDeps()
      const all = await Promise.all(runtimePeerInstances()
        .filter(isSetUp)
        .map(instance => describe(instance, instance.models.filter(model => model.picked), prices)))
      return all.flat()
    },
    async find(providerId, modelId) {
      const instance = runtimePeerInstances().find(({ id }) => id === providerId)
      const model = instance?.models.find(({ id }) => id === modelId)
      if (!instance || !model) return null
      return (await describe(instance, [model], await runtimePeerCostDeps()))[0] ?? null
    },
    async medianPrice(): Promise<SharePrice | null> {
      await pricesRead()
      const prices = await runtimePeerCostDeps()
      const priced = (await Promise.all(BUILTIN_PROVIDER_DEFINITIONS.flatMap(({ config }) =>
        catalogKeysOf(NEXUS_MODEL_CONFIG, config.providerId).length === 0
          ? []
          : config.models.flatMap(({ model }) => {
              const id = deriveCanonicalModelId(model)
              return id === undefined ? [] : [listPriceOf(prices, config.providerId, id)]
            }),
      ))).filter((price): price is EffectivePrice => price !== null && price.input + price.output > 0)
      if (priced.length === 0) return null
      return {
        input: median(priced.map(price => price.input)),
        output: median(priced.map(price => price.output)),
        cacheRead: median(priced.map(price => price.cacheRead)),
      }
    },
  }
}
