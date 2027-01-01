/**
 * Contract: what the items of a space say (F-47), by kind, as bytes. A body
 * begins with its version; one of a higher version is not understood here.
 * What follows the fields that are known is ignored, so fields are added at
 * the end. Amounts of settings and grants are hundredths of a US cent, those
 * of totals millionths of a US dollar. Pure.
 *
 * Security: rules with a value this version does not know, or with an addition
 * that says it must be understood, are `newer`: nobody is served by rules that
 * are only half understood. Everything else out of its bounds is null.
 */
import { AMOUNT_MAX, LayoutReader, LayoutWriter } from './layout'
import type { SpaceSettings } from './settings'

const VERSION = 1
const NAME_BYTES_MAX = 160
const ADMINS_MAX = 8
const KEPT_MAX = 16
/** Stands for no list. */
const NO_LIST = 255
const NO_SECRET = 'AAAAAAAAAAA'
const TIME_MAX = 2 ** 40

const WHO_SHARES = ['creator', 'members'] as const
const ROSTER = ['sharers', 'members'] as const
const LEDGER = ['pair', 'members'] as const
const FORWARDING = ['none', 'members'] as const
const JOIN = ['linkSecret', 'password'] as const
const ADDERS = ['none', 'creator', 'admins'] as const
const PERIODS = ['day', 'none', 'utcDay'] as const

/**
 * The rules as all members are told them. `start` is null where each member is told their own amount alone. `kept`:
 * who stays a member in this epoch without having proven its secret yet; null: that is not told. `secretId` names the
 * secret of the epoch, which two admins can have made at once (`join.ts`), 8 bytes; empty where there is none.
 */
export type ToldSettings = Omit<SpaceSettings, 'id' | 'balance'> & {
  balance: Omit<SpaceSettings['balance'], 'start'> & { start: number | null }
  kept: readonly string[] | null
  secretId: string
}

const maybe = (out: LayoutWriter, value: number | null): LayoutWriter => out.uint(value === null ? 0 : 1, 1).amount(value ?? 0)
const readMaybe = (from: LayoutReader): number | null => {
  const isThere = from.uint(1, 1) === 1
  const value = from.amount()
  return isThere ? value : null
}

export function writeSettings(told: ToldSettings): Uint8Array {
  const out = new LayoutWriter().uint(VERSION, 1).uint(told.version, 4).uint(told.epoch, 4).uint(told.ledgerPeriod, 4)
  const choices = [
    WHO_SHARES.indexOf(told.whoShares), ROSTER.indexOf(told.rosterSeenBy), LEDGER.indexOf(told.ledgerSeenBy), FORWARDING.indexOf(told.forwarding),
    JOIN.indexOf(told.join), told.approval ? 1 : 0, ADDERS.indexOf(told.balance.adders), PERIODS.indexOf(told.balance.period),
  ]
  for (const choice of choices) out.uint(choice, 1)
  maybe(maybe(out, told.balance.floor), told.balance.start)
  out.text(told.name, 1).uint(told.admins.length, 1)
  for (const admin of told.admins) out.id(admin)
  out.uint(told.kept?.length ?? NO_LIST, 1)
  for (const member of told.kept ?? []) out.id(member)
  return out.id(told.secretId || NO_SECRET).done()
}

const list = (from: LayoutReader, length: number): string[] => {
  const ids: string[] = []
  while (ids.length < length && !from.bad) ids.push(from.id(32))
  return ids
}

export function readSettings(body: Uint8Array): ToldSettings | 'newer' | null {
  const from = new LayoutReader(body)
  const version = from.uint(1)
  if (version > VERSION) return 'newer'
  const numbers = { version: from.uint(4), epoch: from.uint(4), ledgerPeriod: from.uint(4) }
  let isNewer = false
  const choice = <T>(values: readonly T[]): T => {
    const at = from.uint(1)
    if (at >= values.length) isNewer = true
    return values[at] ?? values[0]!
  }
  const rules = {
    whoShares: choice(WHO_SHARES), rosterSeenBy: choice(ROSTER), ledgerSeenBy: choice(LEDGER), forwarding: choice(FORWARDING),
    join: choice(JOIN), approval: choice([false, true]),
  }
  const adders = choice(ADDERS)
  const period = choice(PERIODS)
  const floor = readMaybe(from)
  const start = readMaybe(from)
  const name = from.text(1, NAME_BYTES_MAX)
  const admins = list(from, from.uint(1, ADMINS_MAX))
  const keptLength = from.uint(1)
  if (keptLength !== NO_LIST && keptLength > KEPT_MAX) return null
  const kept = keptLength === NO_LIST ? null : list(from, keptLength)
  const named = from.id(8)
  const secretId = named === NO_SECRET ? '' : named
  if (from.bad || version === 0 || numbers.version === 0 || admins.length === 0) return null
  if ((floor !== null && floor > 0) || (start !== null && start < 0)) return null
  // Additions: what it is, whether it must be understood, and its bytes.
  while (from.left > 0) {
    from.uint(1)
    if (from.uint(1) !== 0) isNewer = true
    from.sized(2, body.byteLength)
    if (from.bad) return null
  }
  return isNewer ? 'newer' : { ...numbers, ...rules, name, admins, kept, secretId, balance: { period, floor, start, adders } }
}

/**
 * The stretch of time a figure is about: `id` is the day as the number yyyymmdd, or 0 where a balance never begins
 * anew, and `ends` when it is over, unix seconds, or 0.
 */
export type Period = { id: number; ends: number }
type Counted = { ledgerPeriod: number; period: number }

/** What the author gives a member in one period: what they begin it with, null for what everyone has, and all that was added. */
export type Grant = Counted & { ends: number; start: number | null; added: number }

export const writeGrant = ({ ledgerPeriod, period, ends, start, added }: Grant): Uint8Array =>
  maybe(new LayoutWriter().uint(VERSION, 1).uint(ledgerPeriod, 4).uint(period, 4).uint(ends, 6), start).amount(added).done()

export function readGrant(body: Uint8Array): Grant | null {
  const from = new LayoutReader(body)
  const version = from.uint(1)
  const grant = { ledgerPeriod: from.uint(4), period: from.uint(4), ends: from.uint(6, TIME_MAX), start: readMaybe(from), added: from.amount() }
  return from.bad || version !== VERSION || (grant.start !== null && grant.start < 0) ? null : grant
}

/** What the author earned from a member in one period, and what they spent with them. */
export type Total = Counted & { earned: number; spent: number }

export const writeTotal = ({ ledgerPeriod, period, earned, spent }: Total): Uint8Array =>
  new LayoutWriter().uint(VERSION, 1).uint(ledgerPeriod, 4).uint(period, 4).uint(Math.min(earned, AMOUNT_MAX), 6).uint(Math.min(spent, AMOUNT_MAX), 6).done()

export function readTotal(body: Uint8Array): Total | null {
  const from = new LayoutReader(body)
  const version = from.uint(1)
  const total = { ledgerPeriod: from.uint(4), period: from.uint(4), earned: from.uint(6, AMOUNT_MAX), spent: from.uint(6, AMOUNT_MAX) }
  return from.bad || version !== VERSION ? null : total
}

export const sameBody = (a: Uint8Array, b: Uint8Array): boolean => a.byteLength === b.byteLength && a.every((byte, at) => byte === b[at])
/** The key of an item about one member. */