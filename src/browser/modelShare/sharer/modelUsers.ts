/**
 * Contract: who is using the shared models when the app ends or ended (F-47,
 * MS-156). Pure. The status line, the badge and the switch say who is using
 * them at the moment, by a shorter time.
 */
import { shareOf, standingOf } from './people'
import { personKeyOf, type ShareCredential, type ShareState } from './shareState'
import { MICROS_PER_UNIT, allowanceOn, limitReached, spentToday } from './spending'

/** How long after their last traffic a person counts: a request, or a part of its reply. */
export const TRAFFIC_MS = 30 * 60_000

/**
 * `until`: Unix milliseconds at which they stop counting if nothing more happens. `shares`: every share they count in,
 * by the id of its invite; `id` is their place in the one that counts longest.
 */
export type ModelUser = { id: string; until: number; shares: readonly string[] }

/** Their share's total limit and their own allowance for today leave something. */
function hasSomethingLeft(state: ShareState, credential: ShareCredential, nowMs: number): boolean {
  const rules = shareOf(state, credential.share)
  const used = Math.floor(spentToday(state, nowMs)(personKeyOf(credential)) / MICROS_PER_UNIT)
  return rules !== null && !limitReached(rules) && used < allowanceOn(credential, nowMs)
}

/**
 * `replying`: the credential ids with a reply in progress. Whoever is stopped,
 * removed or over never counts; whoever is at a limit does until the reply in
 * progress ends. One computer in several shares is one person, and so
 * are all computers signed in to one account. Someone at today's allowance can count again from midnight.
 */
export function modelUsers(state: ShareState, replying: ReadonlySet<string>, nowMs: number): ModelUser[] {
  const accounts = new Map(state.credentials.flatMap(({ deviceKey, user }) => (deviceKey !== null && user ? [[deviceKey, user.id] as const] : [])))
  const people = new Map<string, ModelUser>()
  for (const credential of state.credentials) {
    const { id, share, deviceKey, lastUsedAt, sharingEnds } = credential
    // Invited again and not back yet: no computer of theirs can send.
    if (deviceKey === null || standingOf(state, credential, Math.floor(nowMs / 1000)) !== 'usable') continue
    const isReplying = replying.has(id)
    if (!isReplying && !hasSomethingLeft(state, credential, nowMs)) continue
    // After the clock was set back a time can lie ahead: a little ahead is now, further off it says nothing.
    if (!isReplying && lastUsedAt * 1000 > nowMs + TRAFFIC_MS) continue
    const until = Math.min((isReplying ? nowMs : Math.min(lastUsedAt * 1000, nowMs)) + TRAFFIC_MS, sharingEnds === 0 ? Infinity : sharingEnds * 1000)
    if (nowMs >= until) continue
    const person = accounts.get(deviceKey) ?? deviceKey
    const known = people.get(person)
    const shares = [...new Set([...known?.shares ?? [], share])]
    people.set(person, known && known.until >= until ? { ...known, shares } : { id, until, shares })
  }
  return [...people.values()]
}
