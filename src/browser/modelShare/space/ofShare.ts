/**
 * Contract: a share of one sharer and the people they invited, read as a
 * space (F-47), and a person's day in it read as an account. Pure. What a
 * share keeps is not changed by being read this way.
 */
import { MICROS_PER_UNIT } from '../bill/price'
import { personKeyOf, type ShareCredential, type ShareState } from '../sharer/shareState'
import { allowanceOn, extraOn, spentToday } from '../sharer/spending'
import { roomLeft, type Account } from './balance'
import { INVITE_SPACE, type SpaceSettings } from './settings'

/** The space the share with this id is; null when there is no such share. Its id is the share's. */
export function spaceOf(state: Pick<ShareState, 'invites' | 'keyFingerprint'>, shareId: string): SpaceSettings | null {
  const share = state.invites.find(invite => invite.id === shareId && invite.rules !== null)
  if (!share) return null
  return { ...INVITE_SPACE, id: share.id, admins: [state.keyFingerprint], balance: { ...INVITE_SPACE.balance, start: share.dailyAllowance } }
}

type Person = Pick<ShareCredential, 'person' | 'kind' | 'dailyAllowance' | 'ownAllowance' | 'extra' | 'user'>

/**
 * The person's account for the day `nowMs` is in: what the day allows them
 * less what was added for that day alone, that addition, and what they used
 * on all their computers. Somebody who only uses models earns nothing.
 */
export function accountOf(state: Pick<ShareState, 'spending'>, person: Person, nowMs: number): Account {
  const allowed = allowanceOn(person, nowMs)
  const added = Math.min(allowed, extraOn(person, nowMs))
  return {
    start: (allowed - added) * MICROS_PER_UNIT,
    added: added * MICROS_PER_UNIT,
    earned: 0,
    spent: spentToday(state, nowMs)(personKeyOf(person)),
  }
}

/** What the person may still use in their share now; 0 or less when the share is gone. */
export function roomOf(state: Pick<ShareState, 'invites' | 'keyFingerprint' | 'spending'>, credential: Person & Pick<ShareCredential, 'share'>, nowMs: number): number {
  const space = spaceOf(state, credential.share)
  return space ? roomLeft(space.balance, accountOf(state, credential, nowMs)) : 0
}
