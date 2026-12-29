/** Contract: what `modelSharing.usage` answers (F-47). Imports only types, so a window can read it alone. */
import type { CountedRate } from '../bill/price'

/**
 * One person's use of one model on one day at one price; `person` is null for someone no longer known here. So long
 * prompts that cost more, and a price that changed that day, have a row of their own.
 */
export type SharedUsageRow = {
  person: string | null
  /** Kept when they are taken off the list. */
  name: string | null
  /** Not on the list any more: taken off it, or their share was deleted. */
  removed: boolean
  /** Epoch ms of the day's first instant, and of the last request in it. */
  day: number
  lastMs: number
  modelName: string
  /** Without the cancelled ones, and those that failed without using a token. */
  requests: number
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }
  /** Hundredths of a US cent. */
  cost: number
  /** The price all of it was counted at; null when the log does not say. */
  rate: CountedRate | null
}
export const USAGE_DAYS = [1, 7, 30] as const
