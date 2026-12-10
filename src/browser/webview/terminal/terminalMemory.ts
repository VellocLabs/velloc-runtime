/**
 * Which terminals a session's pane showed (F-31): which shell each tab ran and which tab was
 * active. Only shell ids and counts are kept — never titles, paths or output.
 */

/** Tabs remembered per session. */
export const TERMINAL_MEMORY_MAX_SLOTS = 16

export type TerminalSlotMemory = { shell: string | null }

export type SessionTerminalMemory = {
  slots: TerminalSlotMemory[]
  /** Index into `slots` of the tab that was showing. */
  active: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const SHELL_ID = /^[a-z][a-z0-9_-]{0,31}$/

function sanitizeSlot(value: unknown): TerminalSlotMemory | null {
  if (!isRecord(value)) return null
  const shell = value.shell
  if (shell === null || shell === undefined) return { shell: null }
  return typeof shell === 'string' && SHELL_ID.test(shell) ? { shell } : { shell: null }
}

/** Security: a stored value is untrusted; unreadable slots are dropped, null when nothing is left. */
export function sanitizeSessionTerminals(value: unknown): SessionTerminalMemory | null {
  if (!isRecord(value) || !Array.isArray(value.slots)) return null
  const slots = value.slots
    .slice(0, TERMINAL_MEMORY_MAX_SLOTS)
    .map(sanitizeSlot)
    .filter((slot): slot is TerminalSlotMemory => slot !== null)
  const active =
    typeof value.active === 'number' && Number.isInteger(value.active) && value.active >= 0 && value.active < slots.length
      ? value.active
      : Math.max(0, slots.length - 1)
  return { slots, active }
}

export function sameSessionTerminals(a: SessionTerminalMemory | undefined, b: SessionTerminalMemory): boolean {
  return !!a && a.active === b.active && a.slots.length === b.slots.length &&
    a.slots.every((slot, index) => slot.shell === b.slots[index]?.shell)
}
