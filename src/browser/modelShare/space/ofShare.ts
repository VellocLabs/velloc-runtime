/**
 * Contract: a share of one sharer and the people they invited as the space it
 * is (F-47), and a person's day or budget in it as an account. Pure.
 */
import { MICROS_PER_UNIT } from '../bill/price'
import { DAILY_ALLOWANCE_MAX, halfOf } from '../sharer/limits'
import { personKeyOf, type ShareCredential, type ShareState } from '../sharer/shareState'
import { addedOn, countedDay, countedDayEnd, spentToday } from '../sharer/spending'
import { budgetOf } from '../sharer/budgets'
import { ledgerAudience } from './audience'
import { hadOf, roomLeft, type Account } from './balance'
import { readSettings, sameBody, writeGrant, writeSettings, writeTotal, type Period, type ToldSettings } from './bodies'
import { KINDS } from './item'
import { itemAt, type ItemStore } from './itemStore'
import { totalToTell } from './ledger'
import { INVITE_SPACE, type SpaceSettings } from './settings'
import type { Row } from './spaceNode'

/** The space the share with this id is; null when there is no such share. Its id is the share's. */
export function spaceOf(state: Pick<ShareState, 'invites' | 'keyFingerprint'>, shareId: string): SpaceSettings | null {
  const share = state.invites.find(invite => invite.id === shareId)
  if (!share?.rules) return null
  const { balance: _terms, ...rules } = INVITE_SPACE
  return {
    ...rules, id: share.id, version: 1, epoch: 1, ledgerPeriod: 1, name: '',
    admins: [state.keyFingerprint],
    balance: { ...share.rules.balance, start: share.start },
  }
}

type Person = Pick<ShareCredential, 'person' | 'kind' | 'start' | 'ownStart' | 'added' | 'user' | 'budget'>
type Spent = Pick<ShareState, 'spending' | 'budgets'>

/**
 * What a period begins with for the person, in hundredths of a US cent: their
 * own amount whole, else the share's, of which somebody whose account is not
 * known has half.
 */
export const startOf = ({ start, ownStart, user }: Pick<ShareCredential, 'start' | 'ownStart' | 'user'>): number =>
  ownStart ?? (user ? start : halfOf(start))

/**
 * The person's account: for the day `nowMs` is in, or since they joined when
 * they have a budget. What it began with and what was added are together no
 * more than the highest amount there is; what they used is that of all their
 * computers. Somebody who only uses models earns nothing.
 */
export function accountOf(state: Spent, person: Person, nowMs: number): Account {
  const budget = budgetOf(state, person)
  const given = budget ? budget.added : addedOn(person, nowMs)
  const had = Math.min(DAILY_ALLOWANCE_MAX, startOf(person) + given)
  const added = Math.min(had, given)
  return {
    start: (had - added) * MICROS_PER_UNIT,
    added: added * MICROS_PER_UNIT,
    earned: 0,
    spent: budget ? budget.spent : spentToday(state, nowMs)(personKeyOf(person)),
  }
}

/** What the person had to spend by their account, in hundredths of a US cent. */
export const hadOn = (state: Spent, person: Person, nowMs: number): number => hadOf(accountOf(state, person, nowMs)) / MICROS_PER_UNIT

/** What the person may still use in their share now; 0 when the share is gone. */
export function roomOf(state: Pick<ShareState, 'invites' | 'keyFingerprint'> & Spent, credential: Person & Pick<ShareCredential, 'share'>, nowMs: number): number {
  const space = spaceOf(state, credential.share)
  return space ? roomLeft(space.balance, accountOf(state, credential, nowMs)) : 0
}

/** The stretch of time a person's balance is counted for now. */
export function periodOf(state: Pick<ShareState, 'spending'>, { balance }: Pick<SpaceSettings, 'balance'>, nowMs: number): Period {
  if (balance.period === 'none') return { id: 0, ends: 0 }
  return { id: Number(countedDay(state, nowMs).replaceAll('-', '')), ends: Math.floor(countedDayEnd(state, nowMs) / 1000) }
}

/**
 * The rules as the members are told them. What each begins with is a figure of theirs, so it is among the rules only
 * where everyone sees every figure.
 */
function settingsRow(store: ItemStore, me: string, settings: SpaceSettings): Row {
  const { id: _id, balance, ...rules } = settings
  const told: ToldSettings = { ...rules, kept: null, balance: { ...balance, start: settings.ledgerSeenBy === 'members' ? balance.start : null } }
  const there = itemAt(store, { by: me, peer: null }, KINDS.settings, '')
  const before = there ? readSettings(there.body) : null
  const version = before === null || before === 'newer' ? told.version : Math.max(before.version, told.version)
  const same = writeSettings({ ...told, version })
  return { kind: KINDS.settings, key: '', peer: null, body: !there || sameBody(there.body, same) ? same : writeSettings({ ...told, version: version + 1 }) }
}

/** What the sharer tells in the space `store` is of: its rules, and each member in `people` what they have and used. `member`: the fingerprint of their key. */
export function rowsToTell(
  state: Spent, settings: SpaceSettings, store: ItemStore, me: string, people: readonly { member: string; person: Person }[], nowMs: number,
): Row[] {
  const { ledgerPeriod } = settings
  const { id: period, ends } = periodOf(state, settings, nowMs)
  const rows = people.flatMap(({ member, person }): Row[] => {
    const account = accountOf(state, person, nowMs)
    const peer = ledgerAudience({ ...settings, creator: me }, member)
    const total = totalToTell(store, me, peer, { ledgerPeriod, period, earned: account.spent, spent: 0 }, member, settings.balance, account)
    const grant = { ledgerPeriod, period, ends, start: account.start / MICROS_PER_UNIT, added: account.added / MICROS_PER_UNIT }
    return [
      { kind: KINDS.grant, key: member, peer, body: writeGrant(grant) },
      { kind: KINDS.total, key: member, peer, body: writeTotal(total) },
    ]
  })
  return [settingsRow(store, me, settings), ...rows]
}
