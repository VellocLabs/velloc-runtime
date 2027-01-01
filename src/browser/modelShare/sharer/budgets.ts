/**
 * Contract: the budgets of people whose balance never begins anew (F-47), as
 * pure functions. A budget is what was added for one person and what they used
 * since they joined, on all their computers. Every row that is the same person
 * names the same budget, also one that was taken off the list: who comes back
 * goes on with what was left.
 *
 * Security: a budget that cannot be read leaves nothing to use until the
 * sharer adds to it, and with a row lost nobody new is let in, as it could be
 * the one that was lost.
 */
import type { ShareCredential, ShareInvite, ShareState } from './shareState'
import { DAILY_ALLOWANCE_MAX } from './limits'
import { MICROS_PER_UNIT } from '../bill/price'

export type Budget = {
  /** All that was added on top of the start, in hundredths of a US cent. */
  added: number
  /** In millionths of a US dollar, as is `held`. */
  spent: number
  /** What requests still running may cost at most; whatever is left of it when the app ended without them counts as spent. */
  held: number
}
export type Budgets = Readonly<Record<string, Budget>>

const NO_BUDGET: Budget = { added: 0, spent: 0, held: 0 }
const SPENT_MAX = Number.MAX_SAFE_INTEGER / 1024

/** Null for somebody whose balance begins anew each day. */
export const budgetOf = ({ budgets }: Pick<ShareState, 'budgets'>, { budget }: Pick<ShareCredential, 'budget'>): Budget | null =>
  budget !== null && Object.hasOwn(budgets, budget) ? budgets[budget]! : null

function change(state: ShareState, credentialId: string, step: (budget: Budget) => Budget): ShareState {
  const credential = state.credentials.find(({ id }) => id === credentialId)
  const now = credential && budgetOf(state, credential)
  return now ? { ...state, budgets: { ...state.budgets, [credential.budget!]: step(now) } } : state
}

/** The budget somebody new begins with. */
export const withNewBudget = (state: ShareState, id: string): ShareState => ({ ...state, budgets: { ...state.budgets, [id]: NO_BUDGET } })

export const withSpent = (state: ShareState, credentialId: string, micros: number): ShareState =>
  change(state, credentialId, budget => ({ ...budget, spent: budget.spent + micros }))

/** A request began that may cost `micros`, or ended, with the same below 0. */
export const withHeld = (state: ShareState, credentialId: string, micros: number): ShareState =>
  change(state, credentialId, budget => ({ ...budget, held: Math.max(0, budget.held + micros) }))

/** All that was ever added, in place of what was. */
export const withAdded = (state: ShareState, credentialId: string, added: number): ShareState =>
  change(state, credentialId, budget => ({ ...budget, added }))

/** What a row keeps of the computer that is about to be replaced on it. */
export const withPastKey = ({ budget, deviceKey, pastKeys = [] }: ShareCredential): Pick<ShareCredential, 'pastKeys'> =>
  budget === null || deviceKey === null ? {} : { pastKeys: [...new Set([...pastKeys, deviceKey])] }

/**
 * The computer and everything known to be the same person in its share have one
 * budget from now on: their account's computers, and those that have or had
 * this key, in use or not. What was added and used adds up, and the lower start of their
 * own holds.
 */
export function withOneBudget(state: ShareState, credentialId: string, userId: string | null = null): ShareState {
  const mine = state.credentials.find(({ id }) => id === credentialId)
  if (!mine || mine.budget === null) return state
  const account = mine.user?.id ?? userId
  // A computer that was given up may be somebody else's by now.
  const isOtherAccount = ({ user }: ShareCredential): boolean => account !== null && !!user && user.id !== account
  const same = state.credentials.filter(other =>
    other.share === mine.share && other.budget !== null &&
    (other.person === mine.person || (account !== null && other.user?.id === account) ||
      (mine.deviceKey !== null && (other.deviceKey === mine.deviceKey || (!!other.pastKeys?.includes(mine.deviceKey) && !isOtherAccount(other))))))
  const ids = new Set(same.map(({ budget }) => budget!))
  if (ids.size < 2) return state
  const all = [...ids].flatMap(id => (Object.hasOwn(state.budgets, id) ? [state.budgets[id]!] : []))
  const sum = (of: (budget: Budget) => number, most: number): number => Math.min(most, all.reduce((total, budget) => total + of(budget), 0))
  const own = same.flatMap(({ ownStart }) => (ownStart === null ? [] : [ownStart]))
  const budgets = Object.fromEntries(Object.entries(state.budgets).filter(([id]) => !ids.has(id)))
  return {
    ...state,
    budgets: {
      ...budgets,
      [mine.budget]: { added: sum(({ added }) => added, DAILY_ALLOWANCE_MAX), spent: sum(({ spent }) => spent, SPENT_MAX), held: sum(({ held }) => held, SPENT_MAX) },
    },
    credentials: state.credentials.map(credential => {
      if (credential.budget === null || !ids.has(credential.budget)) return credential
      const ownStart = credential.person === mine.person && own.length > 0 ? Math.min(...own) : credential.ownStart
      return { ...credential, budget: mine.budget, ownStart }
    }),
  }
}

// ---- reading back ------------------------------------------------------------

const isCount = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max

/** What was held when it was written is spent: nobody counted those requests. */
function readBudget(raw: unknown): Budget | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { added, spent, held } = raw as Record<string, unknown>
  if (!isCount(added, DAILY_ALLOWANCE_MAX) || !isCount(spent, SPENT_MAX) || !isCount(held, SPENT_MAX)) return null
  return { added, spent: Math.min(SPENT_MAX, spent + held), held: 0 }
}

/**
 * The budgets in `raw` for the people whose share has such balances; the rest
 * have none. `isRowLost`: not every stored computer is among `credentials`.
 */
export function readBudgets(
  raw: unknown, invites: readonly ShareInvite[], credentials: readonly ShareCredential[], isRowLost: boolean,
): Pick<ShareState, 'budgets' | 'invites' | 'credentials'> {
  const shares = new Set(invites.flatMap(({ id, rules }) => (rules?.balance.period === 'none' ? [id] : [])))
  const stored = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const kept = (id: string): Budget | null => (Object.hasOwn(stored, id) ? readBudget(stored[id]) : null)
  const budgets = new Map<string, Budget>()
  const emptied = new Set<string>()
  const byPerson = new Map<string, (string | null)[]>()
  for (const { person, share, budget } of credentials) if (shares.has(share)) byPerson.set(person, [...(byPerson.get(person) ?? []), budget])
  for (const [person, [first = null, ...more]] of byPerson) {
    const budget = first === null || more.some(other => other !== first) ? null : kept(first)
    if (budget && !budgets.has(first!)) budgets.set(first!, budget)
    if (!budget) emptied.add(person)
  }
  // After those that are whole: one of them may have the same id, and what it says was used is theirs too.
  for (const person of emptied) {
    const { added } = budgets.get(person) ?? kept(person) ?? NO_BUDGET
    budgets.set(person, { added, spent: Math.max(budgets.get(person)?.spent ?? 0, added * MICROS_PER_UNIT), held: 0 })
  }
  return {
    budgets: Object.fromEntries(budgets),
    invites: isRowLost ? invites.map(invite => (shares.has(invite.id) ? { ...invite, used: invite.places } : invite)) : invites,
    credentials: credentials.map(credential => {
      if (!shares.has(credential.share)) return credential.budget === null ? credential : { ...credential, budget: null }
      return emptied.has(credential.person) ? { ...credential, budget: credential.person, ownStart: 0 } : credential
    }),
  }
}
