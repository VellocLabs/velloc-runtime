/**
 * Contract: whether this runtime came with a start of the app, or in the place
 * of another one: after a crash, or for a new web build. Only the runtime host
 * page knows (P-2), and a window's page can reach the runtime before it. The
 * page says so to each runtime until one has used it.
 */

/** Where the runtime host page never comes, the runtime counts as one that took the place of another. */
export const APP_START_WAIT_MS = 30_000

export type AppStart = {
  /** The first word counts: a later one is about a page that loaded again. `use` tells the page that it was used. */
  told(isAppStart: boolean, use?: () => void): void
  /** Waits for it from the first time it is asked. */
  answer(): Promise<boolean>
  /** What depends on it is decided. */
  used(): void
}

export function createAppStart(): AppStart {
  let tell!: (isAppStart: boolean) => void
  const known = new Promise<boolean>(resolve => { tell = resolve })
  let waiting = false
  let isUsed = false
  let use: (() => void) | undefined
  return {
    told(isAppStart, tellUsed) {
      tell(isAppStart)
      use = tellUsed
      if (isUsed) use?.()
    },
    used() {
      isUsed = true
      use?.()
    },
    answer() {
      if (!waiting) {
        waiting = true
        const timer = setTimeout(() => tell(false), APP_START_WAIT_MS)
        void known.then(() => clearTimeout(timer))
      }
      return known
    },
  }
}
