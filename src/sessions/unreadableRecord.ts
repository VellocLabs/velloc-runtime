/** A conversation's stored record that is there but cannot be read: the error, its judgement and the wait for it. */

export const RECORD_UNREADABLE = 'record_unreadable'

/** Contract: thrown by a backend's `load` for a record that is there and cannot be read, and by a store asked to write into it. */
export class RecordUnreadableError extends Error {
  readonly code = RECORD_UNREADABLE

  constructor(sessionId: string, options?: { cause?: unknown }) {
    super(`The record of session ${sessionId} cannot be read.`, options)
    this.name = 'RecordUnreadableError'
  }
}

export function isRecordUnreadableError(error: unknown): error is RecordUnreadableError {
  return (error as { code?: unknown } | null)?.code === RECORD_UNREADABLE
}

/**
 * Whether stored text that gave no entry is a damaged record: none of its lines is a JSON object. A single line that
 * starts an object is a first write, under way or cut off, and not a lost conversation.
 */
export function isDamagedRecord(text: string): boolean {
  const lines = text.split('\n').filter(line => line.trim().length > 0)
  if (lines.length === 0) return false
  if (lines.length === 1 && lines[0]!.startsWith('{')) return false
  return !lines.some(line => {
    try {
      const value: unknown = JSON.parse(line)
      return typeof value === 'object' && value !== null
    } catch {
      return false
    }
  })
}

const RECHECK_MS = 5_000
const RECHECK_MAX_MS = 60_000
/** A check of a large record: one that took longer is followed by a longer rest. */
const LONG_CHECK_MS = 2_000

/** Asks every `everyMs` and calls `reopen` once `canRead` says yes and the session is idle; returns the call that stops waiting. */
export function whenRecordReadable(watch: {
  canRead(): Promise<boolean>
  isBusy(): boolean
  reopen(): void
}, everyMs = RECHECK_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const wait = (took = 0): void => {
    timer = setTimeout(() => void check(), took > LONG_CHECK_MS ? RECHECK_MAX_MS : everyMs)
  }
  const check = async (): Promise<void> => {
    const startedAt = Date.now()
    const readable = await watch.canRead().catch(() => false)
    if (stopped) return
    if (readable && !watch.isBusy()) watch.reopen()
    else wait(Date.now() - startedAt)
  }
  wait()
  return () => {
    stopped = true
    if (timer !== null) clearTimeout(timer)
  }
}
