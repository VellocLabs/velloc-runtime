/** Contract: the fixed numbers of sharing that its screens show too (F-47). Imports nothing, so a window can read them alone. */

/** The most shares there can be, and people in each; the relay's connections per room are sized for all of them. */
export const SHARES_MAX = 3
export const PEOPLE_LIMIT_MAX = 8
/** How many people a new share is for. */
export const PLACES_DEFAULT = 5
/** The highest amount any limit can be, in hundredths of a US cent. */
export const DAILY_ALLOWANCE_MAX = 100_000_000
/** The context windows a share can be limited to, in tokens; 0 leaves each model its own. */
export const WINDOW_LIMITS: readonly number[] = [300_000, 400_000, 500_000, 600_000, 1_000_000, 0]
export const WINDOW_LIMIT_DEFAULT = 500_000
/** How long an invite can be used. */
export const INVITE_USE_BY_SECONDS = 7 * 24 * 3600
/** How long after their last reply a person still counts as using the models: a session is silent while its tools run. */
export const IN_USE_MS = 5 * 60_000
/** How long a person keeps their spot after their last reply. */
export const SPOT_HOLD_MS = 10 * 60_000
