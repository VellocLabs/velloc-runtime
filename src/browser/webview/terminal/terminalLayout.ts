/**
 * Which terminals a session's pane showed, remembered per viewer (F-31) in the `terminal` part of
 * the session's view (`sessionView/`): how many, which shell each ran, and which tab was active.
 * On a later visit with no live terminal the pane shows that many blank tabs and starts a shell only
 * when one is clicked, so a restored session costs nothing until it is used.
 *
 * Also the page's in-memory slots: the blank tabs waiting to be started and
 * the tab order per session, shared by every mount of the pane.
 */
import { getSessionView, updateSessionView } from '../sessionView/sessionViewStore'
import {
  TERMINAL_MEMORY_MAX_SLOTS,
  sameSessionTerminals,
  type SessionTerminalMemory,
  type TerminalSlotMemory,
} from './terminalMemory'

export type { SessionTerminalMemory, TerminalSlotMemory } from './terminalMemory'

/** What is remembered for `sessionId`, or undefined. */
export function readSessionTerminals(sessionId: string): SessionTerminalMemory | undefined {
  return getSessionView(sessionId)?.terminal
}

/** Remember `slots` for `sessionId`; the same tabs as remembered write nothing. */
export function rememberSessionTerminals(
  sessionId: string,
  slots: readonly TerminalSlotMemory[],
  active: number,
): void {
  const kept = slots.slice(0, TERMINAL_MEMORY_MAX_SLOTS).map(slot => ({ shell: slot.shell }))
  const next: SessionTerminalMemory = {
    slots: kept,
    active: Math.min(Math.max(0, active), Math.max(0, kept.length - 1)),
  }
  if (sameSessionTerminals(readSessionTerminals(sessionId), next)) return
  updateSessionView(sessionId, 'terminal', next)
}

// ---- the page's slots ------------------------------------------------------

/** A tab with no terminal behind it yet; a click starts `shell` (the default when null). */
export type TerminalPlaceholder = {
  id: string
  shell: string | null
  /** A create is in flight for it. */
  starting: boolean
}

export type SessionSlots = {
  /** Tab keys — terminal ids and placeholder ids — in display order. */
  order: readonly string[]
  placeholders: readonly TerminalPlaceholder[]
  /**
   * Each tab's number, by key: given once, in opening order, and kept for
   * the tab's life, so closing one never renumbers the others.
   */
  numbers: Readonly<Record<string, number>>
}

export const EMPTY_SLOTS: SessionSlots = { order: [], placeholders: [], numbers: {} }

const slotsBySession = new Map<string, SessionSlots>()
const slotListeners = new Set<() => void>()
let placeholderCounter = 0

function setSlots(sessionId: string, next: SessionSlots): void {
  if (next.order.length === 0 && next.placeholders.length === 0 && Object.keys(next.numbers).length === 0) {
    slotsBySession.delete(sessionId)
  }
  else slotsBySession.set(sessionId, next)
  for (const listener of [...slotListeners]) listener()
}

/** The session's slots; the same object until they change, so a store hook can compare. */
export function sessionSlots(sessionId: string): SessionSlots {
  return slotsBySession.get(sessionId) ?? EMPTY_SLOTS
}

export function subscribeTerminalSlots(listener: () => void): () => void {
  slotListeners.add(listener)
  return () => {
    slotListeners.delete(listener)
  }
}

/** Put one blank tab per entry of `shells` in the session; returns their ids in order. */
export function restorePlaceholders(sessionId: string, shells: readonly (string | null)[]): string[] {
  const current = sessionSlots(sessionId)
  const added: TerminalPlaceholder[] = shells.map(shell => ({
    id: `pending_${++placeholderCounter}`,
    shell,
    starting: false,
  }))
  setSlots(sessionId, {
    order: [...current.order, ...added.map(placeholder => placeholder.id)],
    placeholders: [...current.placeholders, ...added],
    numbers: current.numbers,
  })
  return added.map(placeholder => placeholder.id)
}

export function markPlaceholderStarting(sessionId: string, id: string, starting: boolean): void {
  const current = sessionSlots(sessionId)
  if (!current.placeholders.some(placeholder => placeholder.id === id && placeholder.starting !== starting)) return
  setSlots(sessionId, {
    order: current.order,
    placeholders: current.placeholders.map(placeholder =>
      placeholder.id === id ? { ...placeholder, starting } : placeholder,
    ),
    numbers: current.numbers,
  })
}

/** The placeholder became terminal `terminalId`: it takes the placeholder's place in the order, and its number. */
export function placeholderStarted(sessionId: string, id: string, terminalId: string): void {
  const current = sessionSlots(sessionId)
  if (!current.placeholders.some(placeholder => placeholder.id === id)) return
  const { [id]: number, ...rest } = current.numbers
  setSlots(sessionId, {
    order: current.order.map(key => (key === id ? terminalId : key)),
    placeholders: current.placeholders.filter(placeholder => placeholder.id !== id),
    numbers: number === undefined ? rest : { ...rest, [terminalId]: number },
  })
}

export function removePlaceholder(sessionId: string, id: string): void {
  const current = sessionSlots(sessionId)
  if (!current.placeholders.some(placeholder => placeholder.id === id)) return
  const { [id]: _dropped, ...numbers } = current.numbers
  setSlots(sessionId, {
    order: current.order.filter(key => key !== id),
    placeholders: current.placeholders.filter(placeholder => placeholder.id !== id),
    numbers,
  })
}

/**
 * The numbers the tabs `keys` carry: a key already numbered keeps its number;
 * a new key takes the one after the highest in use, in order. Keys no longer
 * shown are dropped, and with none left the count starts over at 1.
 */
export function numberTabs(numbers: Readonly<Record<string, number>>, keys: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {}
  let highest = 0
  for (const key of keys) {
    const known = numbers[key]
    if (known !== undefined) {
      out[key] = known
      highest = Math.max(highest, known)
    }
  }
  for (const key of keys) {
    if (out[key] !== undefined) continue
    highest += 1
    out[key] = highest
  }
  return out
}

/** Keep `numbers` as the session's tab numbers (what `numberTabs` gave the tabs shown). */
export function rememberTabNumbers(sessionId: string, numbers: Readonly<Record<string, number>>): void {
  const current = sessionSlots(sessionId)
  const keys = Object.keys(numbers)
  if (keys.length === Object.keys(current.numbers).length && keys.every(key => current.numbers[key] === numbers[key])) return
  setSlots(sessionId, { order: current.order, placeholders: current.placeholders, numbers: { ...numbers } })
}

/** Keep `order` to the keys still present, with the live ids it does not know yet appended in their own order. */
export function orderedKeys(order: readonly string[], liveIds: readonly string[], placeholderIds: readonly string[]): string[] {
  const known = new Set<string>([...liveIds, ...placeholderIds])
  const kept = order.filter(key => known.has(key))
  const seen = new Set(kept)
  for (const id of liveIds) if (!seen.has(id)) kept.push(id)
  return kept
}

/** Forget every session's slots (tests). */
export function resetTerminalSlotsForTests(): void {
  slotsBySession.clear()
  placeholderCounter = 0
}
