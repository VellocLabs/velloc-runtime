/** Contract: what tokens cost, worked out the same way by both sides of model sharing (F-47). Costs are whole millionths of a US dollar. */

/** Millionths of a dollar in a hundredth of a cent, the unit of limits. */
export const MICROS_PER_UNIT = 100

/** Part of a daily allowance that may be used without a signature. */
const UNSIGNED_SHARE = 0.05
/** The same in millionths of a dollar, of an allowance in hundredths of a cent. */
export const unsignedMax = (dailyAllowance: number): number => dailyAllowance * MICROS_PER_UNIT * UNSIGNED_SHARE

/** US dollars per million tokens. */
export type SharePrice = { input: number; output: number; cacheRead: number }
/** `cacheWrite` absent: a cache write costs what input does. */
export type EffectivePrice = SharePrice & { cacheWrite?: number }

export type TokenCounts = { input: number; output: number; cacheRead: number; cacheWrite: number }

export function costMicros(price: EffectivePrice, tokens: TokenCounts): number {
  return Math.ceil(
    tokens.input * price.input +
      tokens.output * price.output +
      tokens.cacheRead * price.cacheRead +
      tokens.cacheWrite * (price.cacheWrite ?? price.input),
  )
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
