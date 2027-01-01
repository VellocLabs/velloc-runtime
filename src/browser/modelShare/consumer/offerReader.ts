/**
 * Contract: reads the `modelShare/offer` a sharer sends (F-47), the offer as it
 * is kept with the balance beside it, and what the runtime's model lists take
 * from it. `readOfferSaid` and `readOffer` answer null when the offer is not one; a model row that is not one is left out alone, so one odd model
 * does not hide the others.
 *
 * Security: the sharer is another person's computer. The offer is built again
 * from named fields; names pass the same check as an invite's, and a row may
 * not say anything about where or how a request is sent.
 */
import { readModelSpeed } from '../../../models/usage/modelSpeed'
import type { ProviderModelInfo } from '../../../config/nexusModelConfig/providerDefinition'
import { THINKING_TIER_ORDER } from '../../../config/nexusModelConfig/providers/shared/listing'
import { readModelPrice } from '../bill/price'
import { isDisplayText } from '../invite/inviteBody'
import { SHARE_NAME_MAX, isFixedBytes, type ModelShareOffer, type ModelShareOfferRow, type ModelShareOfferSaid, type OfferBalance, type ShareTier } from '../wire'

type Dict = Record<string, unknown>

const MODEL_NAME_MAX = 200
const MODELS_MAX = 1000
const TOKENS_MAX = 1_000_000_000
/** With less, a conversation would be summarized before every request. */
const CONTEXT_MIN = 16_000
const TIME_MAX = 2 ** 40
const ALLOWANCE_MAX = 100_000_000
/** Longest a sharer is believed to keep a reply, in seconds. */
const RESUME_SECONDS_MAX = 600
const TIERS: readonly ShareTier[] = ['light', 'regular', 'generous', 'custom']

const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isWithin = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max
const isPrice = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean'

function readPrice(value: unknown): ModelShareOfferRow['price'] {
  if (!isDict(value)) return undefined
  const { input, output, cacheRead } = value
  return isPrice(input) && isPrice(output) && isPrice(cacheRead) ? { input, output, cacheRead } : undefined
}

function readRow(value: unknown): ModelShareOfferRow | null {
  if (!isDict(value)) return null
  const { row, displayName, contextLength, maxOutputTokens, defaultOutputTokens } = value
  const { tools, images, pdfs, providerTools, effortCapped } = value
  if (!isFixedBytes(row, 16) || !isDisplayText(displayName, MODEL_NAME_MAX)) return null
  if (!isWithin(contextLength, CONTEXT_MIN, TOKENS_MAX) || !isWithin(maxOutputTokens, 1, TOKENS_MAX)) return null
  if (!isWithin(defaultOutputTokens, 1, TOKENS_MAX)) return null
  const billed = value.billed === null ? null : readModelPrice(value.billed)
  if (!billed && value.billed !== null) return null
  if (!isFlag(tools) || !isFlag(images) || !isFlag(pdfs) || !isFlag(providerTools) || !isFlag(effortCapped)) return null
  const given: readonly unknown[] = Array.isArray(value.thinkingTiers) ? value.thinkingTiers : []
  const thinkingTiers = THINKING_TIER_ORDER.filter(tier => given.includes(tier))
  const defaultThinkingTier = thinkingTiers.find(tier => tier === value.defaultThinkingTier) ?? null
  const price = readPrice(value.price)
  const speed = readModelSpeed(value.speed)
  return {
    row,
    displayName,
    contextLength,
    maxOutputTokens,
    defaultOutputTokens: Math.min(defaultOutputTokens, maxOutputTokens),
    thinkingTiers,
    defaultThinkingTier,
    tools,
    images,
    pdfs,
    providerTools,
    effortCapped,
    billed,
    ...(price ? { price } : {}),
    ...(speed ? { speed } : {}),
  }
}

/** Whether an amount used is one that the percentage beside it can be of: within one percent, or beyond all there was. */
const isInLine = (used: number, had: number, percent: number): boolean =>
  used + 1 >= (had * percent) / 100 && (percent === 100 || used <= (had * (percent + 1)) / 100)

/** What of a balance is used; worked out from the percentage where the amount is not known. */
export const usedOf = ({ start, added, usedPercent, used }: OfferBalance): number => used ?? Math.round(((start + added) * usedPercent) / 100)

/** A balance with a figure out of its bounds is none, and so is the offer it came in; an amount used that cannot be right is left out alone. */
export function readBalance(value: unknown): OfferBalance | null {
  if (!isDict(value)) return null
  const { period, start, added, floor, usedPercent, used, usedUp, resetsAt } = value
  if (period !== 'day' && period !== 'none') return null
  if (!isWithin(start, 0, ALLOWANCE_MAX) || !isWithin(added, 0, ALLOWANCE_MAX) || start + added > ALLOWANCE_MAX) return null
  if (floor !== null && !isWithin(floor, -ALLOWANCE_MAX, 0)) return null
  if (typeof usedPercent !== 'number' || !(usedPercent >= 0 && usedPercent <= 100)) return null
  if (!isFlag(usedUp) || !isWithin(resetsAt, 0, TIME_MAX)) return null
  const isUsedKnown = isWithin(used, 0, ALLOWANCE_MAX) && isInLine(used, start + added, usedPercent)
  return { period, start, added, floor, usedPercent, ...(isUsedKnown ? { used } : {}), usedUp, resetsAt: period === 'none' ? 0 : resetsAt }
}

/** One that is kept. */
export function readOffer(value: unknown): ModelShareOffer | null {
  const said = readOfferSaid(value)
  const balance = said && readBalance((value as Dict).balance)
  return said && balance ? { ...said, balance } : null
}

export function readOfferSaid(value: unknown): ModelShareOfferSaid | null {
  if (!isDict(value) || !Array.isArray(value.models) || value.models.length > MODELS_MAX) return null
  const { sharerName, sharingEnds, paused } = value
  const tier = TIERS.find(known => known === value.tier)
  if (!tier || !isDisplayText(sharerName, SHARE_NAME_MAX)) return null
  if (!isWithin(sharingEnds, 0, TIME_MAX)) return null
  if (!isFlag(paused)) return null
  const models = new Map<string, ModelShareOfferRow>()
  for (const raw of value.models as unknown[]) {
    const row = readRow(raw)
    if (row && !models.has(row.row)) models.set(row.row, row)
  }
  return {
    sharerName,
    tier,
    sharingEnds,
    paused,
    direct: value.direct === true,
    userKnown: value.userKnown !== false,
    ...(isWithin(value.resumeSeconds, 1, RESUME_SECONDS_MAX) ? { resumeSeconds: value.resumeSeconds } : {}),
    models: [...models.values()],
  }
}

/** The offer's models as the runtime lists a provider's. */
export function modelsOfOffer(offer: ModelShareOffer | null): ProviderModelInfo[] {
  return (offer?.models ?? []).map(row => ({
    id: row.row,
    name: row.displayName,
    contextWindow: row.contextLength,
    maxOutputTokens: row.maxOutputTokens,
    defaultMaxOutputTokens: row.defaultOutputTokens,
    supportsTools: row.tools,
    supportsImageInput: row.images,
    supportsPdfInput: row.pdfs,
    ...(row.thinkingTiers.length > 0 ? { thinkingTiers: [...row.thinkingTiers] } : {}),
    ...(row.defaultThinkingTier !== null ? { defaultThinkingTier: row.defaultThinkingTier } : {}),
    ...(row.effortCapped ? { effortCapped: true } : {}),
    ...(row.price ? { price: { input: row.price.input, output: row.price.output } } : {}),
  }))
}
