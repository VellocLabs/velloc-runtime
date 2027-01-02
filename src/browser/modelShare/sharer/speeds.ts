/**
 * Contract: how fast replies reached a person (F-47), as pure functions. The
 * times are those of the person's own computer, from the slip it signs for
 * each reply; the tokens are those this side billed. A slip without times
 * gives no figure.
 *
 * Security: the times are what the other side says. They are shown and decide
 * nothing.
 */
import { SPEED_SPAN_MIN_MS, SPEED_TOKENS_MIN, type ModelSpeed } from '../../../models/usage/modelSpeed'
import type { BillLine, Slip } from '../bill/bill'
import { arrivalOf } from '../bill/trace'
import { FIRST_WORDS_MS } from './limits'
import type { ShareState } from './shareState'

/** One reply. `rate`: output tokens a second; null: too short to tell. */
export type ReplySpeed = { first: number; rate: number | null }

/** Replies of each computer that the figures are made from: its last ones. */
export const SPEEDS_KEPT = 20
const FIRST_MAX_MS = 3_600_000
const RATE_MAX = 1_000_000

const within = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max

/** Null when the reply did not come to its end, is tool calls alone, whose first token was before any of them came, or has no time of its own. */
export function speedOfReply({ parts }: Pick<BillLine, 'parts'>, { firstMs, tookMs, trace }: Pick<Slip, 'firstMs' | 'tookMs' | 'trace'>): ReplySpeed | null {
  const arrival = arrivalOf(trace)
  if (!arrival?.isWhole || !arrival.hasWords) return null
  if (firstMs === 0 || !within(firstMs, FIRST_MAX_MS) || tookMs < firstMs) return null
  const output = parts.reduce((sum, { tokens }) => sum + tokens.output, 0)
  const span = tookMs - firstMs
  if (output <= SPEED_TOKENS_MIN || span < SPEED_SPAN_MIN_MS) return { first: firstMs, rate: null }
  // What was made while the first words waited came with them.
  const rate = (output * 1000) / (span + (arrival.isRelayed ? FIRST_WORDS_MS : 0))
  return { first: firstMs, rate: within(rate, RATE_MAX) ? rate : null }
}

/** `after` with the speeds of those of `rows` whose slip was taken between `before` and it. */
export function withSpeeds(before: ShareState, after: ShareState, credentialId: string, rows: readonly { line: BillLine; slip: Slip }[]): ShareState {
  const from = before.credentials.find(({ id }) => id === credentialId)?.ledger
  const signed = after.credentials.find(({ id }) => id === credentialId)?.ledger?.signed
  if (!from || !signed || signed.created !== from.created) return after
  const added = rows.flatMap(({ line, slip }) => {
    const isTaken = slip.created === signed.created && slip.seq > (from.signed?.seq ?? 0) && slip.seq <= signed.seq
    const speed = isTaken ? speedOfReply(line, slip) : null
    return speed ? [speed] : []
  })
  if (added.length === 0) return after
  return {
    ...after,
    credentials: after.credentials.map(one => (one.id === credentialId ? { ...one, speeds: [...(one.speeds ?? []), ...added].slice(-SPEEDS_KEPT) } : one)),
  }
}

function median(values: readonly number[]): number | undefined {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

/** The median wait and the median rate; null without any reply that was timed. */
export function speedOf(speeds: readonly ReplySpeed[]): ModelSpeed | null {
  const first = median(speeds.map(({ first }) => first))
  if (first === undefined) return null
  const rate = median(speeds.flatMap(({ rate }) => (rate === null ? [] : [rate])))
  return { firstTokenMs: first, ...(rate === undefined ? {} : { tokensPerSecond: Math.round(rate) }) }
}

/** What was stored, without what cannot be read. */
export const readSpeeds = (raw: readonly unknown[]): ReplySpeed[] =>
  raw.flatMap(one => {
    const { first, rate } = (one ?? {}) as Record<string, unknown>
    return within(first, FIRST_MAX_MS) ? [{ first, rate: within(rate, RATE_MAX) ? rate : null }] : []
  }).slice(-SPEEDS_KEPT)
