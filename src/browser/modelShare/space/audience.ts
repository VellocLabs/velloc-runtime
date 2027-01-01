/**
 * Contract: who may be told what in a space (F-47). Every layer that sends,
 * keeps or passes on something asks here, and here only the rules of the space
 * are asked. Members are named by the fingerprints of their keys. Pure.
 *
 * Security: somebody who shares is known to everyone, since nobody could use
 * their models otherwise. Two members who do not share learn of each other
 * only where the rules show every member to every other.
 */
import type { StreamName } from './itemStore'
import type { SpaceSettings } from './settings'

export type Audience = Pick<SpaceSettings, 'whoShares' | 'rosterSeenBy' | 'ledgerSeenBy' | 'forwarding'> & { creator: string }

/** What holds until the rules of a space are known: as little as in any. */
export const unknownRules = (creator: string): Audience =>
  ({ creator, whoShares: 'creator', rosterSeenBy: 'sharers', ledgerSeenBy: 'pair', forwarding: 'none' })

export const mayShare = ({ whoShares, creator }: Audience, member: string): boolean => whoShares === 'members' || member === creator

/** Whether `who` may learn that `other` is in the space. */
export const mayKnowOf = (rules: Audience, who: string, other: string): boolean =>
  who === other || rules.rosterSeenBy === 'members' || mayShare(rules, who) || mayShare(rules, other)

export const maySee = (rules: Audience, who: string, { by, peer }: StreamName): boolean =>
  peer === null ? mayKnowOf(rules, who, by) : who === by || who === peer

/** Whom what passes between the author and `other` is told: null for every member. */
export const ledgerAudience = ({ ledgerSeenBy }: Audience, other: string): string | null => (ledgerSeenBy === 'members' ? null : other)
