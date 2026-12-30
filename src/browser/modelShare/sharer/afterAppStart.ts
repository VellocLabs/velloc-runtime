/**
 * Contract: what comes back by itself with a start of the app (F-47, MS-158).
 * Pure. `state.inUse` says which shares were in use when it last ended. With
 * `back` it stays for the half that starts next, which keeps its own, so that
 * deciding again after a crash in between gives the same; else it is emptied.
 */
import { pauseShare } from './people'
import type { ShareState } from './shareState'

/**
 * `back`: the shares that come back; every other one that would work is then
 * paused in `state`. Null: none was in use, so sharing is to be turned off, and
 * the shares are as they were. Without any share there is nothing to decide:
 * `back` is empty and sharing stays on.
 */
export function afterAppStart(before: ShareState, nowMs: number): { state: ShareState; back: readonly string[] | null } {
  const unused = { ...before, inUse: [] }
  const now = Math.floor(nowMs / 1000)
  const shares = before.invites.filter(({ rules, cancelled, sharingEnds }) => rules && !cancelled && (sharingEnds === 0 || now <= sharingEnds))
  if (shares.length === 0) return { state: unused, back: [] }
  const working = shares.filter(({ rules }) => !rules!.paused).map(({ id }) => id)
  const back = working.filter(id => before.inUse.includes(id))
  if (back.length === 0) return { state: unused, back: null }
  return {
    back,
    state: working.filter(id => !back.includes(id)).reduce((next, id) => {
      const paused = pauseShare(next, id, true)
      return paused.ok ? paused.state : next
    }, before),
  }
}
