/**
 * Contract: what the shared models have cost and what the three limits leave
 * (F-47), as pure functions. Costs are whole millionths of a US dollar, which
 * is what a token count times a price per million tokens gives; limits are
 * hundredths of a US cent. A day is one of this machine's local calendar.
 */
import type { ShareState } from './shareState'

/** US dollars per million tokens. */
export type SharePrice = { input: number; output: number; cacheRead: number }
/** `cacheWrite` absent: a cache write costs what input does. */
export type EffectivePrice = SharePrice & { cacheWrite?: number }

/** What a model without a list price, a free one included, counts as; no model counts for less. */
export const DEFAULT_PRICE: Readonly<SharePrice> = { input: 0.15, output: 0.6, cacheRead: 0.01 }

export type TokenCounts = { input: number; output: number; cacheRead: number; cacheWrite: number }

export type Spending = {
  /** The day `people` is about, `YYYY-MM-DD`; empty before the first cost. */
  day: string
  /** That day's cost per identity. */
  people: Readonly<Record<string, number>>
  /** Everything since `since`. Never reset by the day. */
  cumulative: number
  /** Unix seconds; 0 while nothing was counted. */
  since: number
}

export const NO_SPENDING: Spending = { day: '', people: {}, cumulative: 0, since: 0 }

/** Millionths of a dollar in a hundredth of a cent. */
export const MICROS_PER_UNIT = 100

export function costMicros(price: EffectivePrice, tokens: TokenCounts): number {
  return Math.ceil(
    tokens.input * price.input +
      tokens.output * price.output +
      tokens.cacheRead * price.cacheRead +
      tokens.cacheWrite * (price.cacheWrite ?? price.input),
  )
}

export function dayOf(nowMs: number): string {
  const now = new Date(nowMs)
  const two = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

/** The local midnight that began the day `daysBefore` days before the one `nowMs` is in, in ms. */
export function dayStartOf(nowMs: number, daysBefore = 0): number {
  const now = new Date(nowMs)
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBefore).getTime()
}

/** The local midnight that ends the day `nowMs` is in, in ms. */
export const dayEndOf = (nowMs: number): number => dayStartOf(nowMs, -1)

/** Null spending (its record was lost) reads as none. */
export function spentToday(state: Pick<ShareState, 'spending'>, nowMs: number): { of(identity: string): number; total: number } {
  const { day, people } = state.spending ?? NO_SPENDING
  const current: Readonly<Record<string, number>> = day === dayOf(nowMs) ? people : {}
  return {
    of: identity => (Object.prototype.hasOwnProperty.call(current, identity) ? current[identity]! : 0),
    total: Object.values(current).reduce((sum, cost) => sum + cost, 0),
  }
}

export function addCost(state: ShareState, nowMs: number, identity: string, micros: number): ShareState {
  if (!(micros > 0)) return state
  const spending = state.spending ?? NO_SPENDING
  const day = dayOf(nowMs)
  const people = spending.day === day ? spending.people : {}
  return {
    ...state,
    spending: {
      day,
      people: { ...people, [identity]: spentToday(state, nowMs).of(identity) + micros },
      cumulative: spending.cumulative + micros,
      since: spending.since || Math.floor(nowMs / 1000),
    },
  }
}

/** The day's figures stay: this only starts the cumulative one again. */
export function restartCumulative(state: ShareState, nowMs: number): ShareState {
  return {
    ...state,
    spending: { ...(state.spending ?? NO_SPENDING), cumulative: 0, since: Math.floor(nowMs / 1000) },
  }
}

export const dailyTotalReached = (state: ShareState, nowMs: number): boolean =>
  spentToday(state, nowMs).total >= state.totalDailyLimit * MICROS_PER_UNIT

export const cumulativeReached = (state: ShareState): boolean =>
  (state.spending ?? NO_SPENDING).cumulative >= state.cumulativeLimit * MICROS_PER_UNIT

/** Share of today's allowance used, 0 to 100; 100 only once a limit is reached. */
export function usedPercentOf(state: ShareState, nowMs: number, identity: string, dailyAllowance: number): number {
  const today = spentToday(state, nowMs)
  const allowed = dailyAllowance * MICROS_PER_UNIT
  if (today.of(identity) >= allowed || today.total >= state.totalDailyLimit * MICROS_PER_UNIT) return 100
  return Math.min(99, Math.floor((today.of(identity) / allowed) * 100))
}

// ---- reservations --------------------------------------------------------------

/** Shortest reply worth sending a request for when its allowance leaves no room for the whole cap. */
export const MIN_OUTPUT_TOKENS = 2048

export type Reservation =
  | { ok: true; micros: number; maxOutputTokens: number }
  | { ok: false; refusal: 'paused' | 'allowance_used' | 'busy' }

/**
 * What one request may take: the cost of its estimated input and of as many
 * output tokens as all three limits leave room for, at most `maxOutputTokens`.
 * `held` is what requests still running have reserved. A limit that only they
 * fill gives `busy`: it may have room again when they end.
 */
export function reserve(
  state: ShareState,
  nowMs: number,
  held: { person: number; total: number },
  request: { identity: string; dailyAllowance: number; price: EffectivePrice; inputTokens: number; maxOutputTokens: number },
): Reservation {
  const today = spentToday(state, nowMs)
  const input = costMicros(request.price, { input: request.inputTokens, output: 0, cacheRead: 0, cacheWrite: 0 })
  const least = Math.min(request.maxOutputTokens, MIN_OUTPUT_TOKENS)
  const cumulative = (state.spending ?? NO_SPENDING).cumulative
  const limits = [
    { left: state.cumulativeLimit * MICROS_PER_UNIT - cumulative, held: held.total, refusal: 'paused' as const },
    { left: request.dailyAllowance * MICROS_PER_UNIT - today.of(request.identity), held: held.person, refusal: 'allowance_used' as const },
    { left: state.totalDailyLimit * MICROS_PER_UNIT - today.total, held: held.total, refusal: 'allowance_used' as const },
  ]
  const outputWithin = (left: number): number => {
    if (left <= 0 || left < input) return -1
    return request.price.output === 0 ? Infinity : Math.floor((left - input) / request.price.output)
  }
  let output = request.maxOutputTokens
  let crowded = false
  for (const limit of limits) {
    if (outputWithin(limit.left) < least) return { ok: false, refusal: limit.refusal }
    const free = outputWithin(limit.left - limit.held)
    if (free < least) crowded = true
    output = Math.min(output, free)
  }
  if (crowded) return { ok: false, refusal: 'busy' }
  return { ok: true, maxOutputTokens: output, micros: input + Math.ceil(output * request.price.output) }
}
