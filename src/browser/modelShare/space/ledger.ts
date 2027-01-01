/**
 * Contract: what the items of a space say of its members' balances (F-47), as
 * pure functions. Everyone who holds the same items gets the same figures.
 *
 * Security: nobody is served more by what is read here than their own account
 * at the one who serves them allows; see `ofShare.ts`.
 */
import { MICROS_PER_UNIT } from '../bill/price'
import type { OfferBalance } from '../wire'
import { hadOf, roomLeft, usedPercent, type Account } from './balance'
import { ledgerAudience, mayShare, type Audience } from './audience'
import { readGrant, readTotal, writeTotal, type Period, type Total } from './bodies'
import { KINDS } from './item'
import { itemAt, itemsOf, type ItemStore } from './itemStore'
import { rulesIn } from './rules'
import type { SpaceSettings } from './settings'
import type { Row } from './spaceNode'

/** Moves of a total below this are not told where no percentage shows them: a cent, in millionths of a dollar. */
const STEP_MICROS = 10_000

/** The author's row about one member: for that member alone, or for all. */
const rowsAbout = (store: ItemStore, kind: number, member: string) =>
  Array.from(itemsOf(store, kind)).filter(({ key, peer }) => key === member && (peer === null || peer === member))

const utcDay = (nowMs: number): Period => {
  const day = new Date(nowMs)
  const id = day.getUTCFullYear() * 10_000 + (day.getUTCMonth() + 1) * 100 + day.getUTCDate()
  return { id, ends: Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1) / 1000 }
}

export type MemberAccount = { account: Account; period: Period }

/**
 * The member's account in the period that counts now; null while the rules are not known, or the day is the sharer's
 * own and nothing was told of it.
 */
export function accountIn(store: ItemStore, creator: string, member: string, nowMs: number): MemberAccount | null {
  const rules = rulesIn(store, creator)
  if (rules === null || rules === 'newer') return null
  const { balance, ledgerPeriod } = rules
  const grants = rowsAbout(store, KINDS.grant, member).flatMap(({ by, body }) => {
    const grant = readGrant(body)
    return grant?.ledgerPeriod === ledgerPeriod ? [{ ...grant, by }] : []
  })
  const first = grants.find(({ by }) => by === creator)
  const period = balance.period === 'none' ? { id: 0, ends: 0 } : balance.period === 'utcDay' ? utcDay(nowMs) : first ? { id: first.period, ends: first.ends } : null
  if (!period) return null
  const mayAdd = (by: string): boolean => (balance.adders === 'admins' ? rules.admins.includes(by) : balance.adders === 'creator' && by === creator)
  const added = grants.filter(grant => grant.period === period.id && mayAdd(grant.by)).reduce((sum, grant) => sum + grant.added, 0)
  const spent = rowsAbout(store, KINDS.total, member).reduce((sum, { by, body }) => {
    const total = mayShare({ ...rules, creator }, by) ? readTotal(body) : null
    return total?.ledgerPeriod === ledgerPeriod && total.period === period.id ? sum + total.earned : sum
  }, 0)
  const start = first?.start ?? balance.start ?? 0
  const earned = earnedIn(store, { ...rules, creator }, member, { ledgerPeriod, period: period.id })
  return { period, account: { start: start * MICROS_PER_UNIT, added: added * MICROS_PER_UNIT, earned, spent } }
}

type When = Pick<Total, 'ledgerPeriod' | 'period'>
const totalIn = (body: Uint8Array, { ledgerPeriod, period }: When): Total | null => {
  const total = readTotal(body)
  return total?.ledgerPeriod === ledgerPeriod && total.period === period ? total : null
}

/** What others used of this member's models: of each as much as both of the two say, so that nobody gains by their own word. */
function earnedIn(store: ItemStore, rules: Audience, member: string, when: When): number {
  if (!mayShare(rules, member)) return 0
  let earned = 0
  for (const { by, key: other, body } of itemsOf(store, KINDS.total)) {
    const mine = by === member && other !== member ? totalIn(body, when) : null
    if (!mine) continue
    const theirs = rowsAbout(store, KINDS.total, member).find(row => row.by === other)
    earned += Math.min(mine.earned, (theirs && totalIn(theirs.body, when)?.spent) ?? 0)
  }
  return earned
}

/** What the other members who share say of this one: what it used of theirs, and what it earned. */
export type SaidByOthers = Pick<Account, 'earned' | 'spent'>
export const NOTHING_SAID: SaidByOthers = { earned: 0, spent: 0 }
export function saidByOthers(store: ItemStore, creator: string, me: string, member: string, period: number): SaidByOthers {
  const rules = rulesIn(store, creator)
  if (rules === null || rules === 'newer') return NOTHING_SAID
  const when = { ledgerPeriod: rules.ledgerPeriod, period }
  const audience = { ...rules, creator }
  const spent = rowsAbout(store, KINDS.total, member).reduce((sum, { by, body }) =>
    by === me || by === member || !mayShare(audience, by) ? sum : sum + (totalIn(body, when)?.earned ?? 0), 0)
  return { earned: earnedIn(store, audience, member, when), spent }
}

/**
 * What a member may still use here. `own`: their account as this side keeps it. Security: what others say only takes
 * away from what `own` leaves.
 */
export const roomWith = (rules: Pick<SpaceSettings['balance'], 'floor'>, own: Account, { earned, spent }: SaidByOthers): number =>
  Math.min(roomLeft(rules, own), roomLeft(rules, { ...own, earned: own.earned + earned, spent: own.spent + spent }))

/**
 * What this member says of what passed between it and each of the others: what they used of its models, `earned`, and
 * what it used of theirs, `spent`, both in the period that counts. A space in which it can earn nothing hears the
 * first alone.
 */
export function totalsToTell(
  store: ItemStore, creator: string, me: string, passed: ReadonlyMap<string, { earned: number; spent: number }>, nowMs: number,
): Row[] {
  const rules = rulesIn(store, creator)
  if (rules === null || rules === 'newer') return []
  const audience = { ...rules, creator }
  return Array.from(passed).flatMap(([member, { earned, spent }]) => {
    const found = accountIn(store, creator, member, nowMs)
    if (!found || !mayShare(audience, me)) return []
    const peer = ledgerAudience(audience, member)
    const next = { ledgerPeriod: rules.ledgerPeriod, period: found.period.id, earned, spent }
    const there = itemAt(store, { by: me, peer }, KINDS.total, member)
    const before = there && totalIn(there.body, next)
    // The account holds what was told of it before.
    const account = { ...found.account, spent: found.account.spent + earned - (before?.earned ?? 0) }
    return [{ kind: KINDS.total, key: member, peer, body: writeTotal(totalToTell(store, me, peer, next, member, rules.balance, account)) }]
  })
}

/** What a member's own screens say of their balance; null while it is not known. */
export function balanceTold(store: ItemStore, creator: string, member: string, nowMs: number): OfferBalance | null {
  const rules = rulesIn(store, creator)
  const found = accountIn(store, creator, member, nowMs)
  if (!found || rules === null || rules === 'newer') return null
  const { account, period } = found
  return {
    period: rules.balance.period === 'none' ? 'none' : 'day',
    start: account.start / MICROS_PER_UNIT,
    added: account.added / MICROS_PER_UNIT,
    floor: rules.balance.floor,
    usedPercent: usedPercent(account),
    used: Math.floor(account.spent / MICROS_PER_UNIT),
    usedUp: roomLeft(rules.balance, account) <= 0,
    resetsAt: period.ends,
  }
}

/** The figures of `next`, or those told before while the difference shows nowhere: each time something is told is a message. */
export function totalToTell(store: ItemStore, me: string, peer: string | null, next: Total, member: string, rules: Pick<SpaceSettings['balance'], 'floor'>, account: Account): Total {
  const there = itemAt(store, { by: me, peer }, KINDS.total, member)
  const before = there ? readTotal(there.body) : null
  const told = before?.ledgerPeriod === next.ledgerPeriod && before.period === next.period ? before : { ...next, earned: 0, spent: 0 }
  const asTold = { ...account, spent: account.spent - next.earned + told.earned }
  const isShown = usedPercent(asTold) !== usedPercent(account) || (roomLeft(rules, asTold) <= 0) !== (roomLeft(rules, account) <= 0)
  // Who may go below nothing has used all of what they had, and the others still have to know how far they are.
  const isMuch = account.spent >= hadOf(account) && roomLeft(rules, asTold) > 0 && Math.abs(next.earned - told.earned) >= STEP_MICROS
  // What they earned by it shows as a part of what they had.
  const isSpent = next.spent !== told.spent && Math.abs(next.spent - told.spent) >= Math.max(STEP_MICROS, hadOf(account) / 100)
  return isShown || isMuch || isSpent ? next : (before ?? told)
}
