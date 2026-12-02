/** How long a wait on a local answer runs before it is reported. */
export const LONG_WAIT_WARNING_MS = 5_000

/**
 * `wait`, with one console warning naming `what` if it is still pending after
 * `afterMs`. The warning decides nothing: the wait goes on until `wait` settles.
 */
export function warnWhenLong<T>(
  what: string,
  wait: Promise<T>,
  afterMs: number = LONG_WAIT_WARNING_MS,
): Promise<T> {
  const timer = setTimeout(() => {
    console.warn(`[nexus] still waiting for ${what}`)
  }, afterMs)
  return wait.finally(() => clearTimeout(timer))
}
