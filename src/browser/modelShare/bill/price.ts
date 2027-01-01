/** Contract: what tokens cost, worked out the same way by both sides of model sharing (F-47). Costs are whole millionths of a US dollar, rounded up. */

/** Millionths of a dollar in a hundredth of a cent, the unit of limits. */
export const MICROS_PER_UNIT = 100

/** Part of what a person has for a period of their balance that may be used without a signature. */
const UNSIGNED_SHARE = 0.05
/** The same in millionths of a dollar, of `had` in hundredths of a cent. */
export const unsignedMax = (had: number): number => had * MICROS_PER_UNIT * UNSIGNED_SHARE

const UNITS_PER_DOLLAR = 10_000
/**
 * What that part is taken of, for somebody who had `had` by now. A budget grows with everything added to it, and a
 * small one would need a signature for next to nothing, so it counts as 1 US dollar at least and 20 at most.
 */
export const signingBase = (period: 'day' | 'none', had: number): number =>
  period === 'day' ? had : Math.min(20 * UNITS_PER_DOLLAR, Math.max(UNITS_PER_DOLLAR, had))

/** US dollars per million tokens. */
export type SharePrice = { input: number; output: number; cacheRead: number }
/** `cacheWrite` absent: a cache write costs what input does. */
export type EffectivePrice = SharePrice & { cacheWrite?: number }
/**
 * What a model is counted at. `longer`: the prices of a whole request whose
 * prompt has more than `above` tokens, the shortest first.
 */
export type ModelPrice = EffectivePrice & { longer?: readonly (EffectivePrice & { above: number })[] }

/** Lengths one model can have prices for. */
const LONGER_MAX = 16

/** What a model without a list price, a free one included, counts as; no model counts for less. */
export const DEFAULT_PRICE: Readonly<SharePrice> = { input: 0.15, output: 0.6, cacheRead: 0.01 }

export type TokenCounts = { input: number; output: number; cacheRead: number; cacheWrite: number }

type Prompt = Omit<TokenCounts, 'output'>
/** The price of the longest length that the prompt is over. What was read from a cache or written to it is part of the prompt. */
const longerOf = ({ longer = [] }: ModelPrice, { input, cacheRead, cacheWrite }: Prompt) =>
  longer.findLast(({ above }) => input + cacheRead + cacheWrite > above)

/** The one price all of a request is counted at. */
export function rateOf(price: ModelPrice, prompt: Prompt): EffectivePrice {
  const { longer: _longer, ...short } = price
  const reached = longerOf(price, prompt)
  if (!reached) return short
  const { above: _above, ...rate } = reached
  return rate
}

/** A price some requests were counted at; `above`: the length their prompts were over, 0 for the first price. */
export type CountedRate = Required<EffectivePrice> & { above: number }

/** That of a request as the usage log keeps it: the same text for the same price. */
export function rateText(price: ModelPrice, prompt: Prompt): string {
  const { input, output, cacheRead, cacheWrite = input } = rateOf(price, prompt)
  return [input, output, cacheRead, cacheWrite, longerOf(price, prompt)?.above ?? 0].join(' ')
}

/** The price in what `rateText` wrote, or null. */
export function readRateText(text: string | undefined): CountedRate | null {
  const values = text?.split(' ').map(Number)
  if (values?.length !== 5 || !values.every(value => Number.isFinite(value) && value >= 0)) return null
  const [input, output, cacheRead, cacheWrite, above] = values as [number, number, number, number, number]
  return { input, output, cacheRead, cacheWrite, above }
}

const RATE_UNITS = 1_000_000

/** A price as whole millionths of a dollar for a million tokens, which is what costs are worked out from and slips are signed over. */
export const rateUnits = (rate: number): number => Math.round(rate * RATE_UNITS)

/** What is no number of tokens counts as none. */
const whole = (count: number): bigint => (Number.isFinite(count) && count > 0 ? BigInt(Math.ceil(count)) : 0n)

/** In whole numbers throughout: a sum of fractions can come out a little too high, and would then be rounded up by one. */
export function costMicros(price: ModelPrice, tokens: TokenCounts): number {
  const { input, output, cacheRead, cacheWrite = input } = rateOf(price, tokens)
  const counted: [count: number, rate: number][] = [
    [tokens.input, input], [tokens.output, output], [tokens.cacheRead, cacheRead], [tokens.cacheWrite, cacheWrite],
  ]
  const units = counted.reduce((sum, [count, rate]) => sum + whole(count) * BigInt(rateUnits(rate)), 0n)
  const per = BigInt(RATE_UNITS)
  return Number((units + per - 1n) / per)
}

/** How many tokens at `rate` cost no more than `micros`. */
export function tokensWithin(rate: number, micros: number): number {
  const units = rateUnits(rate)
  if (units === 0) return Infinity
  return micros > 0 ? Number((BigInt(Math.floor(micros)) * BigInt(RATE_UNITS)) / BigInt(units)) : 0
}

export const samePrice = (a: EffectivePrice, b: EffectivePrice): boolean =>
  a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && (a.cacheWrite ?? a.input) === (b.cacheWrite ?? b.input)

const isRate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000

/** The price in `value`, or null when it is not one. */
export function readPrice(value: unknown): EffectivePrice | null {
  if (typeof value !== 'object' || value === null) return null
  const { input, output, cacheRead, cacheWrite } = value as Record<string, unknown>
  if (!isRate(input) || !isRate(output) || !isRate(cacheRead)) return null
  if (cacheWrite !== undefined && !isRate(cacheWrite)) return null
  return { input, output, cacheRead, ...(cacheWrite !== undefined ? { cacheWrite } : {}) }
}

/** The price of a model in `value` with those of longer prompts, or null when any of it is not one. */
export function readModelPrice(value: unknown): ModelPrice | null {
  const price = readPrice(value)
  if (!price) return null
  const { longer } = value as { longer?: unknown }
  if (longer === undefined) return price
  if (!Array.isArray(longer) || longer.length > LONGER_MAX) return null
  const read: (EffectivePrice & { above: number })[] = []
  for (const raw of longer as unknown[]) {
    const rate = readPrice(raw)
    const above = rate && (raw as { above?: unknown }).above
    if (!rate || !Number.isSafeInteger(above) || (above as number) <= (read.at(-1)?.above ?? 0)) return null
    read.push({ above: above as number, ...rate })
  }
  return { ...price, longer: read }
}
