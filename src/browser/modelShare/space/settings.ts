/**
 * Contract: the rules of a space (F-47). A space is where people share models:
 * who may share in it, who sees its members and what they used, how somebody
 * joins, and how each member's balance is counted. One sharer with the people
 * they invited is the space `INVITE_SPACE` describes. Amounts are hundredths of
 * a US cent.
 *
 * Security: rules read back from disk are not trusted. Those that break a
 * bound, or that this version cannot count by, are none, which serves nobody.
 */
import { DAILY_ALLOWANCE_MAX } from '../sharer/limits'

/** How a member's balance is counted. */
export type BalanceRules = {
  /** `day`: it begins anew with each day of the sharer's calendar; `utcDay`: with each day in UTC, for several who share. `none`: it never does. */
  period: 'day' | 'utcDay' | 'none'
  /** What a member has when a period begins, unless they were given an amount of their own. */
  start: number
  /** Nobody is served below it; 0 at most. Null: there is none, and a balance only says who used how much. */
  floor: number | null
  /** Who may add to a member's balance. */
  adders: 'none' | 'creator' | 'admins'
}

export type SpaceSettings = {
  /** 16 bytes, base64url. */
  id: string
  /** Grows with each change; of two the higher holds. */
  version: number
  /** Grows when the secret that lets people in is another one. */
  epoch: number
  /** Grows when everyone's account begins from nothing. */
  ledgerPeriod: number
  /** What its members call it; empty: they are not told a name. */
  name: string
  /** Whose models the members use: the creator's alone, or every member's. */
  whoShares: 'creator' | 'members'
  /** Who is told who the members are. */
  rosterSeenBy: 'sharers' | 'members'
  /** Who is told what passed between two members: those two, or every member. */
  ledgerSeenBy: 'pair' | 'members'
  /** Who passes on what two members who cannot reach each other have to say to one another: nobody, or any member. */
  forwarding: 'none' | 'members'
  /** What lets somebody in: a secret their link carries, or a password they type. */
  join: 'linkSecret' | 'password'
  /** A member has to let a newcomer in. */
  approval: boolean
  /** The fingerprints of the keys that may change these rules; the creator's first. */
  admins: readonly string[]
  balance: BalanceRules
}

/** What a share keeps of them: the amount stands beside it, on the share and on each of its people. */
export type BalanceTerms = Omit<BalanceRules, 'start' | 'period'> & { period: Exclude<BalanceRules['period'], 'utcDay'> }

const ADDERS: readonly unknown[] = ['none', 'creator', 'admins']
const isAmount = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

/** Whether `value` can be what a member has when a period begins. */
export const isStart = (value: unknown): value is number => isAmount(value, 0, DAILY_ALLOWANCE_MAX)

export function readBalanceTerms(raw: unknown): BalanceTerms | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const { period, floor, adders } = raw as Record<string, unknown>
  if ((period !== 'day' && period !== 'none') || !ADDERS.includes(adders)) return null
  if (floor !== null && !isAmount(floor, -DAILY_ALLOWANCE_MAX, 0)) return null
  return { period, floor, adders: adders as BalanceTerms['adders'] }
}

/** What a share keeps of how it is a space, beside `BalanceTerms`. */
export type SpaceTerms = Pick<SpaceSettings, 'version' | 'epoch' | 'ledgerPeriod' | 'name' | 'whoShares' | 'rosterSeenBy' | 'ledgerSeenBy' | 'forwarding' | 'join' | 'approval'>

const CHOICES = {
  whoShares: ['creator', 'members'], rosterSeenBy: ['sharers', 'members'], ledgerSeenBy: ['pair', 'members'], forwarding: ['none', 'members'],
  join: ['linkSecret', 'password'], approval: [false, true],
} as const satisfies { [K in keyof SpaceTerms]?: readonly SpaceTerms[K][] }
const NAME_MAX = 40
const isNumber = (value: unknown): boolean => isAmount(value, 1, 0xffff_ffff)

export function readSpaceTerms(raw: unknown): SpaceTerms | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const terms = raw as Record<keyof SpaceTerms, unknown>
  const { version, epoch, ledgerPeriod, name, whoShares, rosterSeenBy, ledgerSeenBy, forwarding, join, approval } = terms
  if (!isNumber(version) || !isNumber(epoch) || !isNumber(ledgerPeriod) || typeof name !== 'string' || name.length > NAME_MAX) return null
  for (const [key, values] of Object.entries(CHOICES)) if (!(values as readonly unknown[]).includes(terms[key as keyof SpaceTerms])) return null
  return { version, epoch, ledgerPeriod, name, whoShares, rosterSeenBy, ledgerSeenBy, forwarding, join, approval } as SpaceTerms
}

/** What a space of one sharer and the people they invited begins with; of these only `approval` and the balance's `period` can be another. */
export const INVITE_SPACE = {
  whoShares: 'creator',
  rosterSeenBy: 'sharers',
  ledgerSeenBy: 'pair',
  forwarding: 'none',
  join: 'linkSecret',
  approval: false,
  balance: { period: 'day', floor: 0, adders: 'creator' },
} as const satisfies Omit<SpaceSettings, 'id' | 'version' | 'epoch' | 'ledgerPeriod' | 'name' | 'admins' | 'balance'> & { balance: BalanceTerms }

/** How a new share is a space. */
export const inviteTerms = (): SpaceTerms => {
  const { balance: _balance, ...rules } = INVITE_SPACE
  return { version: 1, epoch: 1, ledgerPeriod: 1, name: '', ...rules }
}

/** How the balance of each person of a share is counted: anew each day, or as a budget that lasts until it is used up. */
export const termsFor = (period: BalanceTerms['period']): BalanceTerms => ({ ...INVITE_SPACE.balance, period })
