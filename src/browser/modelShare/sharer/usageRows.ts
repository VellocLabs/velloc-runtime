/** Contract: what `modelSharing.usage` answers (F-47). Imports nothing, so a window can read it alone. */

/** One person's use of one model on one day; `person` is null for someone no longer known here. */
export type SharedUsageRow = {
  person: string | null
  name: string | null
  /** Epoch ms of the day's first instant, and of the last request in it. */
  day: number
  lastMs: number
  modelName: string
  /** Without the cancelled ones, and those that failed without using a token. */
  requests: number
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }
  /** Hundredths of a US cent. */
  cost: number
}
export const USAGE_DAYS = [1, 7, 30] as const
