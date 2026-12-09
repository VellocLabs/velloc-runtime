/**
 * Whether the page's frame has its first values, so the boot overlay can hand over without the
 * frame changing under it: the session list names the shown session (its sidebar row, its tab and
 * kind chip) and the top bar's model picker names a model. Waited for at most
 * `REVEAL_SETTLE_CAP_MS` past the content gate; a value still missing then is drawn when it comes.
 * (P-6)
 */
import type { BrowserLlmCatalog, BrowserLlmSelection } from '../bridge/protocol/nexus_llm'
import { findActiveModel } from './activeModel'

export const REVEAL_SETTLE_CAP_MS = 1000

export type RevealSettleInput = {
  activeSessionId: string
  sessions: readonly { sessionId: string }[]
  catalog: BrowserLlmCatalog | null | undefined
  selection: BrowserLlmSelection | null | undefined
  /** The catalog load ended with no catalog: the picker has nothing more to show. */
  catalogLoadEnded: boolean
  /** The session's runtime is built: its selection is final, whatever it names. */
  initialized: boolean
}

// A list that has arrived without the shown session will not bring its row soon: settled.
export function sessionListed(input: Pick<RevealSettleInput, 'activeSessionId' | 'sessions'>): boolean {
  return !input.activeSessionId || input.sessions.length > 0
}

// A built session with a catalog shows what it will show: a model, "Select model" for a disabled
// or missing one, or a kind chip in the picker's place.
export function modelNamed(
  input: Pick<RevealSettleInput, 'catalog' | 'selection' | 'catalogLoadEnded' | 'initialized'>,
): boolean {
  return input.catalogLoadEnded ||
    findActiveModel(input.catalog, input.selection) !== null ||
    (input.initialized && input.catalog != null)
}

export function revealSettled(input: RevealSettleInput): boolean {
  return sessionListed(input) && modelNamed(input)
}
