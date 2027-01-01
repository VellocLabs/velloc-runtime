/**
 * Contract: a share of one sharer and the people they invited as the space it
 * is (F-47), and a person's day in it as an account. Pure.
 */
import { MICROS_PER_UNIT } from '../bill/price'
import { DAILY_ALLOWANCE_MAX, halfOf } from '../sharer/limits'
import { personKeyOf, type ShareCredential, type ShareState } from '../sharer/shareState'
import { addedOn, spentToday } from '../sharer/spending'
import { roomLeft, type Account } from './balance'
import { INVITE_SPACE, type SpaceSettings } from './settings'

/** The space the share with this id is; null when there is no such share. Its id is the share's. */
export function spaceOf(state: Pick<ShareState, 'invites' | 'keyFingerprint'>, shareId: string): SpaceSettings | null {
  const share = state.invites.find(invite => invite.id === shareId)
  if (!share?.rules) return null
  const { whoShares, rosterSeenBy, ledgerSeenBy, join, approval } = INVITE_SPACE
  return {
    id: share.id, whoShares, rosterSeenBy, ledgerSeenBy, join, approval,
    admins: [state.keyFingerprint],
    balance: { ...share.rules.balance, start: share.start },
  }
}

type Person = Pick<ShareCredential, 'person' | 'kind' | 'start' | 'ownStart' | 'added' | 'user'>

/**
 * What a period begins with for the person, in hundredths of a US cent: their
 * own amount whole, else the share's, of which somebody whose account is not
 * known has half.
 */
export const startOf = ({ start, ownStart, user }: Pick<ShareCredential, 'start' | 'ownStart' | 'user'>): number =>
  ownStart ?? (user ? start : halfOf(start))

/**
 * What the person has for the day `nowMs` is in, in hundredths of a US cent:
 * what it began with and what was added for that day alone, together no more
 * than the highest amount there is. Their bill is held against it.
 */
export const hadOn = (person: Pick<ShareCredential, 'start' | 'ownStart' | 'added' | 'user'>, nowMs: number): number =>
  Math.min(DAILY_ALLOWANCE_MAX, startOf(person) + addedOn(person, nowMs))

/**
 * The person's account for the day `nowMs` is in: `hadOn` as what the day
 * began with and what was added, and what they used on all their computers.
 * Somebody who only uses models earns nothing.
 */
export function accountOf(state: Pick<ShareState, 'spending'>, person: Person, nowMs: number): Account {
  const had = hadOn(person, nowMs)
  const added = Math.min(had, addedOn(person, nowMs))
  return {
    start: (had - added) * MICROS_PER_UNIT,
    added: added * MICROS_PER_UNIT,
    earned: 0,
    spent: spentToday(state, nowMs)(personKeyOf(person)),
  }
}

/** What the person may still use in their share now; 0 when the share is gone. */
export function roomOf(state: Pick<ShareState, 'invites' | 'keyFingerprint' | 'spending'>, credential: Person & Pick<ShareCredential, 'share'>, nowMs: number): number {
  const space = spaceOf(state, credential.share)
  return space ? roomLeft(space.balance, accountOf(state, credential, nowMs)) : 0
}
