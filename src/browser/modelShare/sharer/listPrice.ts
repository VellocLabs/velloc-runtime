/**
 * Contract: what a model is worth, to estimate the value of what people use of
 * it (F-47): the catalog's pay-as-you-go price. A plan's records say 0, which
 * is no price: then the price its maker sells the same model at is taken.
 */
import { MODEL_MAKER_KEYS } from '../../../catalog/snapshotProviders'
import { findConfiguredModel } from '../../../config/nexusModelConfig/findConfiguredModel'
import { getModelPricing } from '../../../engine/usageCost'
import type { PeerCostDeps } from '../../../mods/provider/nouns/peerModelCost'
import type { EffectivePrice } from './spending'

async function pricedAt(prices: PeerCostDeps, key: string, modelId: string): Promise<EffectivePrice | null> {
  const cost = (await prices.lookup(key, modelId).catch(() => undefined))?.cost
  if (!cost || !Number.isFinite(cost.input) || !Number.isFinite(cost.output) || !(cost.input + cost.output > 0)) return null
  // The catalog has no figure for writing to a cache; where one is known, it follows this provider's input price.
  const known = getModelPricing(modelId)
  return {
    input: cost.input,
    output: cost.output,
    cacheRead: cost.cacheRead ?? cost.input,
    ...(known ? { cacheWrite: (cost.input * known.cacheCreate) / known.input } : {}),
  }
}

/**
 * The ids a maker may sell a provider's model under, best first: a plan can
 * leave its own name out (`x2-pro` for `acme-x2-pro`), use an id that tells only
 * what the model is for, or offer it with a smaller context (`x2-256k`). The name
 * is the built-in one, never one a person typed.
 */
function idsAtTheMaker(definition: string, modelId: string): string[] {
  const name = findConfiguredModel(definition, modelId)?.name?.trim().replace(/\s+/g, '-')
  const whole = modelId.replace(/-\d+k$/, '')
  const ids = [modelId, ...(name ? [name] : []), whole].flatMap(id => [id, `${definition}-${id}`])
  return [...new Set(ids)]
}

/** The price of a provider's model; null when neither the provider nor the model's maker has one. */
export async function listPriceOf(
  prices: PeerCostDeps | undefined,
  definition: string,
  modelId: string,
): Promise<EffectivePrice | null> {
  if (!prices) return null
  const named = prices.keysOf(definition)
  for (const key of named.length > 0 ? named : [definition]) {
    const price = await pricedAt(prices, key, modelId)
    if (price) return price
  }
  for (const id of idsAtTheMaker(definition, modelId)) {
    for (const key of MODEL_MAKER_KEYS) {
      const price = await pricedAt(prices, key, id)
      if (price) return price
    }
  }
  return null
}
