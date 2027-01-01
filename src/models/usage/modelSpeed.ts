/**
 * How fast a model has answered on this computer, from the usage log (F-27):
 * the median wait for the first content of a reply and the median output rate.
 * Published on one global topic; a model is named by `modelSpeedKey`.
 */

/** Snapshot + `state` deltas, each the whole `ModelSpeedState`. Readable at `observe`: figures only. */
export const MODEL_SPEED_TOPIC = 'models/speed'
export const MODEL_SPEED_CAPABILITY = 'modelSpeed'

/** The history the figures are read from. */
export const SPEED_WINDOW_MS = 7 * 24 * 3_600_000
/** The log is read again at most this often. */
export const SPEED_READ_EVERY_MS = 5 * 60_000
/** Fewer sends than this give no figure. */
export const SPEED_SAMPLES_MIN = 20
/** A rate is taken only from a reply of more tokens than this, generated over at least `SPEED_SPAN_MIN_MS`. */
export const SPEED_TOKENS_MIN = 20
export const SPEED_SPAN_MIN_MS = 200
export const FIRST_TOKEN_BUCKET_MS = 100
export const RATE_BUCKET = 5

export type ModelSpeed = {
  /** To the nearest half bucket of `FIRST_TOKEN_BUCKET_MS`. */
  firstTokenMs: number
  /** Output tokens a second; absent when too few replies could be timed. */
  tokensPerSecond?: number
}

export type ModelSpeedState = Record<string, ModelSpeed>

/** A provider and one of its models; for a router, the router and one of its rows. */
export const modelSpeedKey = (provider: string, model: string): string => `${provider}\n${model}`

/** `count` sends of `key` that fell in the bucket that begins at `value`. */
export type SpeedBucket = { key: string; value: number; count: number }

function medians(buckets: readonly SpeedBucket[]): Map<string, number> {
  const byKey = new Map<string, Map<number, number>>()
  for (const { key, value, count } of buckets) {
    const counts = byKey.get(key) ?? new Map<number, number>()
    counts.set(value, (counts.get(value) ?? 0) + count)
    byKey.set(key, counts)
  }
  const found = new Map<string, number>()
  for (const [key, counts] of byKey) {
    const total = Array.from(counts.values()).reduce((sum, count) => sum + count, 0)
    if (total < SPEED_SAMPLES_MIN) continue
    let passed = 0
    for (const value of Array.from(counts.keys()).sort((a, b) => a - b)) {
      passed += counts.get(value)!
      if (passed * 2 >= total) {
        found.set(key, value)
        break
      }
    }
  }
  return found
}

/** The figures of every key with enough sends. Each bucket stands for its middle. */
export function summarizeSpeeds(firstToken: readonly SpeedBucket[], rate: readonly SpeedBucket[]): ModelSpeedState {
  const rates = medians(rate)
  const state: ModelSpeedState = {}
  for (const [key, from] of medians(firstToken)) {
    const perSecond = rates.get(key)
    state[key] = {
      firstTokenMs: from + FIRST_TOKEN_BUCKET_MS / 2,
      ...(perSecond !== undefined ? { tokensPerSecond: Math.round(perSecond + RATE_BUCKET / 2) } : {}),
    }
  }
  return state
}

/** A figure from another computer, or undefined when it is not one. */
export function readModelSpeed(value: unknown): ModelSpeed | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { firstTokenMs, tokensPerSecond } = value as Record<string, unknown>
  const within = (figure: unknown, max: number): figure is number =>
    typeof figure === 'number' && Number.isFinite(figure) && figure >= 0 && figure <= max
  if (!within(firstTokenMs, 3_600_000)) return undefined
  return { firstTokenMs, ...(within(tokensPerSecond, 1_000_000) ? { tokensPerSecond } : {}) }
}
