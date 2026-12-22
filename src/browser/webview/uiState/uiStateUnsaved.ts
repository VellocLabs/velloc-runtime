/**
 * Which client rows the runtime may not have on disk yet (F-43). The runtime answers a put before
 * it writes the file, so a client that quits right after a change would boot on the file's older
 * value. A changed row is marked in localStorage beside its cached value, and the mark goes once
 * the put was answered and the runtime has had time to write. At boot a marked row's cached value
 * wins over the runtime's. Session views need no mark: they compare `usedAt`.
 */
const UNSAVED_STORAGE_KEY = 'nexus:uiState:unsaved'

/** From a put's answer to its mark going: well past the runtime's one-second write queue. */
export const UI_STATE_SETTLE_MS = 3000

/** Names this page's marks, so that another window's newer mark is not taken away. */
const pageId = Math.random().toString(36).slice(2)
/** Row key → its latest write in this page. */
const latest = new Map<string, number>()
let writes = 0

function readMarks(): Record<string, string> {
  try {
    const marks = JSON.parse(globalThis.localStorage?.getItem(UNSAVED_STORAGE_KEY) ?? '{}') as unknown
    return marks && typeof marks === 'object' && !Array.isArray(marks) ? { ...(marks as Record<string, string>) } : {}
  } catch {
    return {}
  }
}

function writeMarks(marks: Record<string, string>): void {
  try {
    if (Object.keys(marks).length === 0) globalThis.localStorage?.removeItem(UNSAVED_STORAGE_KEY)
    else globalThis.localStorage?.setItem(UNSAVED_STORAGE_KEY, JSON.stringify(marks))
  } catch {
    // Storage may be unavailable; then there is no cached value to prefer either.
  }
}

/** The client rows whose cached value is newer than what the runtime is known to have stored. */
export function unsavedUiStateKeys(): ReadonlySet<string> {
  return new Set(Object.keys(readMarks()))
}

/** This page changed the client row `key`. */
export function markUiStateUnsaved(key: string): void {
  latest.set(key, (writes += 1))
  const marks = readMarks()
  if (marks[key] === pageId) return
  marks[key] = pageId
  writeMarks(marks)
}

/**
 * Call when a put of `keys` is sent; the returned function, called on its answer, takes their marks
 * away after `UI_STATE_SETTLE_MS`, except a row's that changed again since. A put that fails keeps them.
 */
export function trackUiStatePut(keys: readonly string[]): () => void {
  const sent = keys.map(key => [key, latest.get(key)] as const)
  return () => {
    const timer = setTimeout(() => {
      const marks = readMarks()
      let changed = false
      for (const [key, write] of sent) {
        if (latest.get(key) !== write || marks[key] !== pageId) continue
        delete marks[key]
        changed = true
      }
      if (changed) writeMarks(marks)
    }, UI_STATE_SETTLE_MS)
    ;(timer as { unref?: () => void }).unref?.()
  }
}
