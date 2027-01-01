/**
 * Contract: the rules of a space (F-47). A space is where people share models:
 * who may share in it, who sees its members and what they used, how somebody
 * joins, and how each member's balance is counted. One sharer with the people
 * they invited is the space `INVITE_SPACE` describes. Amounts are hundredths of
 * a US cent. Nothing here reads or keeps anything.
 */

/** How a member's balance is counted. */
export type BalanceRules = {
  /** `day`: it begins anew with each day of the sharer's calendar. `none`: it never does. */
  period: 'day' | 'none'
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
  /** Whose models the members use: the creator's alone, or every member's. */
  whoShares: 'creator' | 'members'
  /** Who is told who the members are. */
  rosterSeenBy: 'sharers' | 'members'
  /** Who is told what passed between two members: those two, or every member. */
  ledgerSeenBy: 'pair' | 'members'
  /** What lets somebody in: a secret their link carries, or a password they type. */
  join: 'linkSecret' | 'password'
  /** A member has to let a newcomer in. */
  approval: boolean
  /** The fingerprints of the keys that may change these rules; the creator's first. */
  admins: readonly string[]
  balance: BalanceRules
}

/** What holds in every space of one sharer and the people they invited. */
export const INVITE_SPACE = {
  whoShares: 'creator',
  rosterSeenBy: 'sharers',
  ledgerSeenBy: 'pair',
  join: 'linkSecret',
  approval: false,
  balance: { period: 'day', floor: 0, adders: 'creator' },
} as const satisfies Omit<SpaceSettings, 'id' | 'admins' | 'balance'> & { balance: Omit<BalanceRules, 'start'> }
