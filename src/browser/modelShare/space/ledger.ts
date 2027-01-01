/**
 * Contract: what the items of a space say of its members' balances (F-47), as
 * pure functions. Everyone who holds the same items gets the same figures.
 *
 * Security: nobody is served more by what is read here than their own account
 * at the one who serves them allows; see `ofShare.ts`.
 */
import { MICROS_PER_UNIT } from '../bill/price'
import type { OfferBalance } from '../wire'
import { roomLeft, usedPercent, type Account } from './balance'
import { mayShare } from './audience'
import { readGrant, readTotal, type Grant, type Period, type Total } from './bodies'
import { KINDS } from './item'
import { itemAt, itemsOf, type ItemStore } from './itemStore'
import { rulesIn } from './rules'
import type { SpaceSettings } from './settings'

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
  return { period, account: { start: start * MICROS_PER_UNIT, added: added * MICROS_PER_UNIT, earned: 0, spent } }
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
  const isMuch = account.start + account.added + account.earned <= 0 && Math.abs(next.earned - told.earned) >= STEP_MICROS
  return isShown || isMuch || next.spent !== told.spent ? next : (before ?? told)
}

export type { Grant, Total }
