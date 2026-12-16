/**
 * Contract: the composer hint board (F-46) holds, per session, the one hint
 * the composer shows and how the person has treated the hints so far.
 * Runtime-owned and in-memory: it lives as long as the realm and is not
 * stored with the session. Every change of a session's shown hint calls the
 * change listeners once, synchronously, with the session id.
 */

/** Unused hints in a row before the session takes a rest. */
export const HINT_REST_AFTER_UNUSED = 3
/** The longest rest, in turns. */
export const HINT_MAX_REST_TURNS = 8

type Entry = {
  text: string | null
  /** Hints in a row the person sent something else over. */
  unused: number
  /** Turns still to pass without asking for a hint. */
  rest: number
}

export class ComposerHintBoard {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<(sessionId: string) => void>()

  /** The hint shown for `sessionId`, or null. */
  read(sessionId: string): string | null {
    return this.entries.get(sessionId)?.text ?? null
  }

  onChange(listener: (sessionId: string) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private entry(sessionId: string): Entry {
    let entry = this.entries.get(sessionId)
    if (!entry) {
      entry = { text: null, unused: 0, rest: 0 }
      this.entries.set(sessionId, entry)
    }
    return entry
  }

  private setText(sessionId: string, text: string | null): void {
    const entry = this.entry(sessionId)
    if (entry.text === text) return
    entry.text = text
    for (const listener of Array.from(this.listeners)) listener(sessionId)
  }

  show(sessionId: string, text: string): void {
    this.setText(sessionId, text)
  }

  /** Take the hint down; how the person treated it is not counted. */
  clear(sessionId: string): void {
    if (this.entries.has(sessionId)) this.setText(sessionId, null)
  }

  /**
   * The person sent `prompt`. A shown hint is counted as used when the
   * message opens with it, as unused otherwise; either way it comes down.
   * The third unused hint in a row starts a rest of two turns, and each
   * further one doubles it up to the cap. A used hint ends the run.
   */
  personWrote(sessionId: string, prompt: unknown): void {
    const entry = this.entries.get(sessionId)
    if (!entry || entry.text === null) return
    const used = typeof prompt === 'string' && prompt.trim().startsWith(entry.text)
    if (used) {
      entry.unused = 0
      entry.rest = 0
    } else {
      entry.unused += 1
      if (entry.unused >= HINT_REST_AFTER_UNUSED) {
        entry.rest = Math.min(HINT_MAX_REST_TURNS, 2 ** (entry.unused - HINT_REST_AFTER_UNUSED + 1))
      }
    }
    this.setText(sessionId, null)
  }

  /**
   * Whether the turn that just ended may ask for a hint. A resting session
   * answers false and the rest shortens by one turn.
   */
  takeTurn(sessionId: string): boolean {
    const entry = this.entries.get(sessionId)
    if (!entry || entry.rest === 0) return true
    entry.rest -= 1
    return false
  }

  /** Drop everything held for `sessionId`, telling no one. */
  forget(sessionId: string): void {
    this.entries.delete(sessionId)
  }
}

/** The realm's board. */
export const composerHintBoard = new ComposerHintBoard()
