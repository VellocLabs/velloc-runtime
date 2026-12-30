/**
 * Contract: what the shared models have cost and what the two limits leave: a
 * person's for the day and their share's for all time
 * (F-47), as pure functions. Costs are whole millionths of a US dollar, which
 * is what a token count times a price per million tokens gives; limits are
 * hundredths of a US cent. A day is one of this machine's local calendar.
 */
import { DEFAULT_PRICE, MICROS_PER_UNIT, costMicros, rateOf, rateText, type EffectivePrice, type ModelPrice, type SharePrice, type TokenCounts } from '../bill/price'
import { DAILY_ALLOWANCE_MAX } from './limits'
import { identityOf, type ShareCredential, type ShareRules, type ShareState } from './shareState'

export { DEFAULT_PRICE, MICROS_PER_UNIT, costMicros, rateOf, rateText, type EffectivePrice, type ModelPrice, type SharePrice, type TokenCounts }

export type Spending = {
  /** The day `people` is about, `YYYY-MM-DD`; empty before the first cost. */
  day: string
  /** That day's cost per identity. */
  people: Readonly<Record<string, number>>
  /** The day's record was lost and costs were counted since: what came before is missing. */
  partial?: true
}

export const NO_SPENDING: Spending = { day: '', people: {} }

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

/**
 * Whether what is kept for `day` counts now. The day after today does too: the
 * clock or its time zone went back over midnight, which must not empty a day's
 * count. One further ahead does not, or a clock that was once wrong would hold it.
 */
const isCounted = (day: string, nowMs: number): boolean => day === dayOf(nowMs) || day === dayOf(dayEndOf(nowMs))

/** The day that costs are counted for now. */
export const countedDay = ({ spending }: Pick<ShareState, 'spending'>, nowMs: number): string =>
  spending && isCounted(spending.day, nowMs) ? spending.day : dayOf(nowMs)

/** The local midnight, in ms, that ends the day costs are counted for now. */
export const countedDayEnd = (state: Pick<ShareState, 'spending'>, nowMs: number): number =>
  countedDay(state, nowMs) === dayOf(nowMs) ? dayEndOf(nowMs) : dayEndOf(dayEndOf(nowMs))

/** What was added for the day `nowMs` is in; nothing from the midnight that ends it. */
export const extraOn = ({ extra }: Pick<ShareCredential, 'extra'>, nowMs: number): number =>
  extra && isCounted(extra.day, nowMs) ? extra.amount : 0

/** What a person may use on the day `nowMs` is in, and the one figure every limit of theirs is held against. */
export const allowanceOn = (person: Pick<ShareCredential, 'dailyAllowance' | 'ownAllowance' | 'extra'>, nowMs: number): number =>
  Math.min(DAILY_ALLOWANCE_MAX, (person.ownAllowance ?? person.dailyAllowance) + extraOn(person, nowMs))

/** Null spending (its record was lost) reads as none. */
export function spentToday(state: Pick<ShareState, 'spending'>, nowMs: number): (identity: string) => number {
  const { day, people } = state.spending ?? NO_SPENDING
  const current: Readonly<Record<string, number>> = isCounted(day, nowMs) ? people : {}
  return identity => (Object.prototype.hasOwnProperty.call(current, identity) ? current[identity]! : 0)
}

/** Counted for the person's day, for all their days and for their share. */
export function addCost(state: ShareState, nowMs: number, identity: string, micros: number): ShareState {
  if (!(micros > 0)) return state
  const day = countedDay(state, nowMs)
  const kept = state.spending?.day === day ? state.spending : null
  const isPartial = state.spending === null || kept?.partial === true
  const share = state.credentials.find(credential => identityOf(credential) === identity)?.share
  return {
    ...state,
    spending: { day, people: { ...kept?.people, [identity]: spentToday(state, nowMs)(identity) + micros }, ...(isPartial ? { partial: true } : {}) },
    invites: state.invites.map(invite =>
      invite.id === share && invite.rules
        ? { ...invite, rules: { ...invite.rules, spent: invite.rules.spent + micros, since: invite.rules.since || Math.floor(nowMs / 1000) } }
        : invite),
    credentials: state.credentials.map(credential =>
      credential.total !== null && identityOf(credential) === identity ? { ...credential, total: credential.total + micros } : credential),
  }
}

/** Whether the usage log has to say what the day cost. */
export const isSpendingMissing = ({ spending }: Pick<ShareState, 'spending'>, nowMs: number): boolean =>
  spending === null || (spending.partial === true && isCounted(spending.day, nowMs))

/**
 * The day's costs with those of the usage log, `rebuilt`, for what is missing; of two figures of a person the higher
 * holds. Read for a day that ended meanwhile they say nothing of this one, whose costs then stay partial.
 */
export function withRebuilt(state: Pick<ShareState, 'spending'>, nowMs: number, rebuilt: Spending): Spending {
  if (rebuilt.day !== dayOf(nowMs)) {
    const day = countedDay(state, nowMs)
    return { day, people: state.spending?.day === day ? state.spending.people : {}, partial: true }
  }
  const kept = spentToday(state, nowMs)
  const identities = new Set([...Object.keys(rebuilt.people), ...Object.keys(state.spending?.people ?? {})])
  const people = Array.from(identities, identity => [identity, Math.max(kept(identity), rebuilt.people[identity] ?? 0)] as const)
  return { day: countedDay(state, nowMs), people: Object.fromEntries(people.filter(([, cost]) => cost > 0)) }
}

export const limitReached = (share: ShareRules): boolean => share.spent >= share.totalLimit * MICROS_PER_UNIT

/** Share of today's allowance used, 0 to 100; 100 only once it is reached. */
export function usedPercentOf(state: ShareState, nowMs: number, identity: string, dailyAllowance: number): number {
  const used = spentToday(state, nowMs)(identity)
  const allowed = dailyAllowance * MICROS_PER_UNIT
  return used >= allowed ? 100 : Math.min(99, Math.floor((used / allowed) * 100))
}

// ---- reservations --------------------------------------------------------------

/** Shortest reply worth sending a request for when its allowance leaves no room for the whole cap. */
export const MIN_OUTPUT_TOKENS = 2048

export type Reservation =
  | { ok: true; micros: number; maxOutputTokens: number }
  | { ok: false; refusal: 'paused' | 'allowance_used' | 'busy' }

/**
 * What one request may take: the cost of its estimated input and of as many
 * output tokens as both limits leave room for, at most `maxOutputTokens`.
 * `held` is what requests still running have reserved. A limit that only they
 * fill gives `busy`: it may have room again when they end.
 */
export function reserve(
  state: ShareState,
  nowMs: number,
  held: { person: number; share: number },
  request: { share: ShareRules; identity: string; dailyAllowance: number; price: ModelPrice; inputTokens: number; maxOutputTokens: number },
): Reservation {
  const today = spentToday(state, nowMs)(request.identity)
  const prompt = { input: request.inputTokens, output: 0, cacheRead: 0, cacheWrite: 0 }
  const input = costMicros(request.price, prompt)
  const perOutput = rateOf(request.price, prompt).output
  const least = Math.min(request.maxOutputTokens, MIN_OUTPUT_TOKENS)
  const limits = [
    { left: request.share.totalLimit * MICROS_PER_UNIT - request.share.spent, held: held.share, refusal: 'paused' as const },
    { left: request.dailyAllowance * MICROS_PER_UNIT - today, held: held.person, refusal: 'allowance_used' as const },
  ]
  const outputWithin = (left: number): number => {
    if (left <= 0 || left < input) return -1
    return perOutput === 0 ? Infinity : Math.floor((left - input) / perOutput)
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
  return { ok: true, maxOutputTokens: output, micros: input + Math.ceil(output * perOutput) }
}
