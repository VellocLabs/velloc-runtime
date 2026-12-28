/** Contract: the fixed numbers of sharing that its screens show too (F-47). Imports nothing, so a window can read them alone. */

/** The most people one person can share with; the relay's connections per room are sized for it. */
export const PEOPLE_LIMIT_MAX = 8
/** The highest amount any limit can be, in hundredths of a US cent. */
export const DAILY_ALLOWANCE_MAX = 100_000_000
/** How long an invite can be used. */
export const INVITE_USE_BY_SECONDS = 7 * 24 * 3600
/** How long after their last reply a person still counts as using the models: a session is silent while its tools run. */
export const IN_USE_MS = 5 * 60_000
/** How long a person keeps their spot after their last reply. */
export const SPOT_HOLD_MS = 10 * 60_000
