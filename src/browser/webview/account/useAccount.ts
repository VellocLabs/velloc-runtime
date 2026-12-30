/**
 * Contract: a window's reading of `account/state` and its way to act on it
 * (F-48). Null everywhere but on the beta channel, on this person's own
 * desktop, and until the first state arrived.
 */
import { createContext, useCallback, useContext, useRef, useState, useSyncExternalStore } from 'react'

import { currentUiChannel } from '@/branding/updateChannels'
import type { RuntimeConnection } from '@/browser/runtimeClient/RuntimeConnection'

import {
  ACCOUNT_CAPABILITY, ACCOUNT_TOPIC, type AccountAction, type AccountAnswer, type AccountProblem, type AccountProvider, type AccountState,
} from '../../account/accountState'
import { NO_STORE, topicStores } from '../modelSharing/topicStore'

export type AccountConnection = Pick<RuntimeConnection, 'subscribe' | 'request' | 'can' | 'watchLinkState'>

export type AccountSource = {
  conn: AccountConnection
  /** Opens the Profile group of Settings. */
  openProfile: () => void
  openApp: ((type: string) => void) | null
  /** Asks the person for a new key, which ends this computer's shares; then signs in with `provider`. */
  askNewKey: (problem: AccountProblem, provider: AccountProvider) => void
  /** Asks the person whether to sign out though what is shared pauses; then does. */
  askPause: () => void
  /** Says something for a moment, over whatever is on screen. */
  say: (text: string) => void
}

/** Null: this window has no part in the account. */
export const AccountContext = createContext<AccountSource | null>(null)

const isState = (value: unknown): value is AccountState =>
  typeof value === 'object' && value !== null && 'account' in value && 'attempt' in value

const stores = topicStores(ACCOUNT_TOPIC, conn => conn.can(ACCOUNT_CAPABILITY, 'signIn'), isState)

export function useAccountState(conn: AccountConnection | null | undefined): AccountState | null {
  const store = conn && currentUiChannel() === 'beta' ? stores(conn) : NO_STORE
  return useSyncExternalStore(store.subscribe, store.get, () => null)
}

export function useAccount(): { source: AccountSource; state: AccountState } | null {
  const source = useContext(AccountContext)
  const state = useAccountState(source?.conn)
  return source && state ? { source, state } : null
}

/** The service is asked by the runtime, which waits this long at most in all. */
const ANSWER_MS = 90_000

export const askAccount = async <T extends object = object>(
  conn: AccountConnection, action: AccountAction, payload: object = {},
): Promise<AccountAnswer<T>> => {
  try {
    return await conn.request<AccountAnswer<T>>(`${ACCOUNT_CAPABILITY}.${action}`, payload, { timeoutMs: ANSWER_MS })
  } catch {
    return { ok: false, reason: 'failed' }
  }
}

export type AccountAct = {
  /** The answer, or null when it was not done: `problem`, and `refused` once, say why then. A press while one runs is dropped. */
  act: <T extends object = object>(action: AccountAction, payload?: object, refused?: (problem: AccountProblem) => void) => Promise<({ ok: true } & T) | null>
  /** The action that runs. */
  busy: AccountAction | null
  /** Null too when the person has to sign in once more, which the state says, or is asked first. */
  problem: AccountProblem | null
  clear: () => void
}

export function useAccountAct(conn: AccountConnection): AccountAct {
  const [busy, setBusy] = useState<AccountAction | null>(null)
  const [problem, setProblem] = useState<AccountProblem | null>(null)
  const running = useRef(false)
  const act = useCallback<AccountAct['act']>(async <T extends object>(action: AccountAction, payload?: object, refused?: (problem: AccountProblem) => void) => {
    if (running.current) return null
    running.current = true
    setBusy(action)
    setProblem(null)
    const answer = await askAccount<T>(conn, action, payload)
    running.current = false
    setBusy(null)
    if (answer.ok) return answer
    setProblem(answer.reason === 'confirming' || answer.reason === 'shares_pause' ? null : answer.reason)
    refused?.(answer.reason)
    return null
  }, [conn])
  const clear = useCallback(() => setProblem(null), [])
  return { act, busy, problem, clear }
}
