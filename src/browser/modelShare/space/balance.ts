/**
 * Contract: a member's balance in a space (F-47), as pure functions. An
 * account is what one member had, was given, earned and spent in the period
 * that counts now, in whole millionths of a US dollar. What the rules of the
 * space leave of it decides whether the member is served.
 */
import { MICROS_PER_UNIT } from '../bill/price'
import type { BalanceRules } from './settings'

export type Account = {
  /** What the period began with. */
  start: number
  /** What was added for this member since. */
  added: number
  /** What others used of this member's models. */
  earned: number
  /** What this member used of others' models. */
  spent: number
}

/** What the member had to spend in the period, before anything was spent. */
export const hadOf = ({ start, added, earned }: Account): number => start + added + earned

export const balanceOf = (account: Account): number => hadOf(account) - account.spent

/** Stands for the room a space without a floor leaves: more than any request costs, and a whole number still. */
export const UNLIMITED_ROOM = Number.MAX_SAFE_INTEGER

/** What the member may still spend before the floor; 0 or less: nothing. */
export const roomLeft = ({ floor }: Pick<BalanceRules, 'floor'>, account: Account): number =>
  floor === null ? UNLIMITED_ROOM : balanceOf(account) - floor * MICROS_PER_UNIT

/** Share of what the member had to spend in this period that is spent, 0 to 100; 100 only once all of it is. */
export function usedPercent(account: Account): number {
  const had = hadOf(account)
  return account.spent >= had ? 100 : Math.min(99, Math.floor((account.spent / had) * 100))
}
