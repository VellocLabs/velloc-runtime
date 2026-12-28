/**
 * Contract: what a model is worth, to estimate the value of what people use of
 * it (F-47): the catalog's pay-as-you-go price. A plan's records say 0, which
 * is no price: then the price its maker sells the same model at is taken.
 */
import { MODEL_MAKER_KEYS } from '../../../catalog/snapshotProviders'
import { findConfiguredModel } from '../../../config/nexusModelConfig/findConfiguredModel'
import { getModelPricing } from '../../../engine/usageCost'
import type { PeerCostDeps } from '../../../mods/provider/nouns/peerModelCost'
import { DEFAULT_PRICE, type EffectivePrice } from './spending'

async function pricedAt(prices: PeerCostDeps, key: string, modelId: string): Promise<EffectivePrice | null> {
  const cost = (await prices.lookup(key, modelId).catch(() => undefined))?.cost
  if (!cost || !Number.isFinite(cost.input) || !Number.isFinite(cost.output) || !(cost.input + cost.output > 0)) return null
  // The catalog has no figure for writing to a cache; where one is known, it follows this provider's input price.
  const known = getModelPricing(modelId)
  const input = Math.max(cost.input, DEFAULT_PRICE.input)
  return {
    input,
    output: Math.max(cost.output, DEFAULT_PRICE.output),
    cacheRead: Math.max(cost.cacheRead ?? input, DEFAULT_PRICE.cacheRead),
    ...(known ? { cacheWrite: (input * known.cacheCreate) / known.input } : {}),
  }
}

const isDefault = (price: EffectivePrice): boolean =>
  price.input === DEFAULT_PRICE.input && price.output === DEFAULT_PRICE.output && price.cacheRead === DEFAULT_PRICE.cacheRead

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

async function foundPrice(
  prices: PeerCostDeps,
  definition: string,
  modelId: string,
): Promise<EffectivePrice | null> {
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

/**
 * The price of a provider's model, no part of it below the default one; null
 * when neither the provider nor the model's maker has a price above that.
 */
export async function listPriceOf(
  prices: PeerCostDeps | undefined,
  definition: string,
  modelId: string,
): Promise<EffectivePrice | null> {
  const price = prices ? await foundPrice(prices, definition, modelId) : null
  return price && !isDefault(price) ? price : null
}
