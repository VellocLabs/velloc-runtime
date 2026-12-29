/**
 * Contract: what a model is worth, to estimate the value of what people use of
 * it (F-47): the catalog's pay-as-you-go price. A plan's records say 0, which
 * is no price: then the price its maker sells the same model at is taken.
 */
import { MODEL_MAKER_KEYS } from '../../../catalog/snapshotProviders'
import { findConfiguredModel } from '../../../config/nexusModelConfig/findConfiguredModel'
import { getModelPricing } from '../../../engine/usageCost'
import type { CatalogRate } from '../../../catalog/types'
import type { PeerCostDeps } from '../../../mods/provider/nouns/peerModelCost'
import { samePrice } from '../bill/price'
import { DEFAULT_PRICE, type EffectivePrice, type ModelPrice } from './spending'

async function pricedAt(prices: PeerCostDeps, key: string, modelId: string): Promise<ModelPrice | null> {
  const cost = (await prices.lookup(key, modelId).catch(() => undefined))?.cost
  if (!cost || !Number.isFinite(cost.input) || !Number.isFinite(cost.output) || !(cost.input + cost.output > 0)) return null
  // Without a figure for writing to a cache, a known one follows this provider's input price.
  const known = getModelPricing(modelId)
  const raised = (rate: CatalogRate): EffectivePrice => {
    const input = Math.max(rate.input, DEFAULT_PRICE.input)
    const cacheWrite = rate.cacheWrite ? Math.max(rate.cacheWrite, DEFAULT_PRICE.input) : known ? (input * known.cacheCreate) / known.input : undefined
    return {
      input,
      output: Math.max(rate.output, DEFAULT_PRICE.output),
      cacheRead: Math.max(rate.cacheRead ?? input, DEFAULT_PRICE.cacheRead),
      ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    }
  }
  const price = raised(cost)
  const longer: (EffectivePrice & { above: number })[] = []
  for (const { above, ...rate } of cost.longer ?? []) {
    // A cache figure left out here rises as the input does.
    const risen = (short: number | undefined): number | undefined =>
      short !== undefined && cost.input > 0 ? (short * rate.input) / cost.input : short
    const next = raised({ ...rate, cacheRead: rate.cacheRead ?? risen(cost.cacheRead), cacheWrite: rate.cacheWrite ?? risen(cost.cacheWrite) })
    if (!samePrice(next, longer.at(-1) ?? price)) longer.push({ above, ...next })
  }
  return longer.length > 0 ? { ...price, longer } : price
}

const isDefault = (price: ModelPrice): boolean => !price.longer && samePrice(price, DEFAULT_PRICE)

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
): Promise<ModelPrice | null> {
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
): Promise<ModelPrice | null> {
  const price = prices ? await foundPrice(prices, definition, modelId) : null
  return price && !isDefault(price) ? price : null
}
