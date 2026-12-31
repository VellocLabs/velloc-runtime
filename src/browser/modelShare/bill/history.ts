/**
 * Contract: the lines of a bill with their slips, as each side keeps them on
 * its own disk (F-47). A file is text, one JSON object to a line. A bill is
 * announced once in each file, under a small number `k`, and every record
 * after that names its bill by that number: `a` is the line as the sharer
 * stated it, `b` what the consumer said of it, `sig` the consumer's signature.
 * A sharer may add what it worked out differently (`differs`), or that it had
 * nothing to compare with (`unchecked`); neither is signed for.
 *
 * A day has a file of its own, and a full one is followed by the next. Files
 * older than a month are removed, and the oldest when there are too many.
 *
 * Security: what is kept is what a slip holds, and nothing of a request or a
 * reply beyond that. The files are the user's own, under the folder of the key
 * they belong to. The other side decides how many rows come and how long they
 * are, so what all files take together is limited.
 */
import { base64UrlEncode } from '../base64url'
import type { BillLine, BillParties, Slip } from './bill'

/** Where the files are. `list`: the names there. */
export type HistoryFiles = {
  list(): Promise<string[]>
  /** Null when there is no such file. */
  read(name: string): Promise<string | null>
  write(name: string, text: string): Promise<void>
  remove(name: string): Promise<void>
}

/** What a sharer adds to a slip it took. */
export type SlipNote = { differs: readonly number[] } | { unchecked: true } | null

export type ShareHistory = {
  /** Keeps `line` with the slip the consumer signed for it. Never rejects: what cannot be written is logged. */
  add(created: number, line: BillLine, slip: Slip, note?: SlipNote): void
  /** Resolves when everything added so far is on disk, or could not be put there. */
  settled(): Promise<void>
  /** The same, and nothing is written after it: the folder may be deleted then. */
  close(): Promise<void>
}

/** What the names of a side's files begin with. */
export type HistorySide = 'sharer' | 'consumer'

/** `files`: how many each side keeps, whatever their age. */
export type HistoryLimits = { fileBytes: number; files: number; keepDays: number; writeAfterMs: number }
export const HISTORY_LIMITS: HistoryLimits = { fileBytes: 512 * 1024, files: 200, keepDays: 30, writeAfterMs: 2_000 }
/** Rows that wait for a disk that takes none. */
const WAITING_MAX = 1_000

const NO_TICKET = base64UrlEncode(new Uint8Array(16))
const DAY_MS = 24 * 60 * 60 * 1000
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const bookKey = ({ consumer, sharer, place }: BillParties, created: number): string => `${consumer} ${sharer} ${place} ${created}`

/** One record of a file, as text. */
export function recordText(k: number, line: BillLine, slip: Slip, note: SlipNote = null): string {
  const { state, reason, firstMs, tookMs, at, trace, signature } = slip
  return JSON.stringify({ k, a: line, b: { state, reason, firstMs, tookMs, at, trace }, sig: signature, ...(note ?? {}) })
}

/** The line that announces a bill in a file. */
export const bookText = (k: number, { consumer, sharer, place }: BillParties, created: number): string =>
  JSON.stringify({ book: { k, pair: 0, consumer, sharer, place, ticket: NO_TICKET, created } })

/** The files of one side among `names`, the oldest first. */
function filesOf(side: HistorySide, names: readonly string[]): { name: string; day: string; part: number }[] {
  const pattern = new RegExp(`^${side}-(\\d{4}-\\d\\d-\\d\\d)-(\\d{1,6})\\.jsonl$`)
  return names
    .flatMap(name => {
      const found = pattern.exec(name)
      return found ? [{ name, day: found[1]!, part: Number(found[2]) }] : []
    })
    .sort((a, b) => (a.day === b.day ? a.part - b.part : a.day < b.day ? -1 : 1))
}

/** The names of one side's files that are not kept any more: those of too long ago, and the oldest of too many. */
export function outdated(side: HistorySide, names: readonly string[], nowMs: number, { keepDays, files }: Pick<HistoryLimits, 'keepDays' | 'files'> = HISTORY_LIMITS): string[] {
  const oldest = dayOf(nowMs - keepDays * DAY_MS)
  const own = filesOf(side, names)
  return own.filter(({ day }, at) => day < oldest || at < own.length - files).map(({ name }) => name)
}

/** The bills that `text` announces, with their numbers. */
function booksIn(text: string): Map<string, number> {
  const books = new Map<string, number>()
  for (const line of text.split('\n')) {
    if (!line.startsWith('{"book":')) continue
    try {
      const { book } = JSON.parse(line) as { book: BillParties & { k: number; created: number } }
      if (Number.isSafeInteger(book.k)) books.set(bookKey(book, book.created), book.k)
    } catch {
      // A line that cannot be read announces nothing.
    }
  }
  return books
}

/**
 * `now`: unix milliseconds. The file is read again for every write, so what
 * another runtime of the same key added before stays; of two writes in the
 * same moment the last one counts. Rows that could not be written are tried
 * again with the next one.
 */
export function createShareHistory(
  files: HistoryFiles, side: HistorySide, now: () => number, log: (message: string) => void, limits: HistoryLimits = HISTORY_LIMITS,
): ShareHistory {
  const waiting: { created: number; line: BillLine; slip: Slip; note: SlipNote }[] = []
  let work: Promise<void> = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  /** Writes as many of the waiting rows as the file of today has room for. */
  const writeSome = async (): Promise<void> => {
    const today = dayOf(now())
    const names = await files.list()
    const last = filesOf(side, names).findLast(({ day }) => day === today)
    const found = last ? ((await files.read(last.name)) ?? '') : ''
    const isFull = found.length >= limits.fileBytes
    const name = `${side}-${today}-${(last?.part ?? 1) + (isFull ? 1 : 0)}.jsonl`
    let text = isFull ? '' : found
    if (text === '') {
      for (const old of outdated(side, [...names.filter(one => one !== name), name], now(), limits)) await files.remove(old).catch(() => undefined)
    } else if (!text.endsWith('\n')) text += '\n'
    const books = booksIn(text)
    let written = 0
    for (const { created, line, slip, note } of waiting) {
      if (text.length >= limits.fileBytes) break
      const parties: BillParties = { consumer: slip.consumer, sharer: slip.sharer, place: slip.place }
      const key = bookKey(parties, created)
      let k = books.get(key)
      if (k === undefined) {
        k = Math.max(0, ...books.values()) + 1
        books.set(key, k)
        text += `${bookText(k, parties, created)}\n`
      }
      text += `${recordText(k, line, slip, note)}\n`
      written += 1
    }
    await files.write(name, text)
    waiting.splice(0, written)
  }

  const write = async (): Promise<void> => {
    try {
      while (waiting.length > 0) await writeSome()
    } catch (error) {
      log(`[modelShare] history: ${waiting.length} rows could not be written: ${String(error)}`)
    }
  }

  const flush = (): Promise<void> => {
    clearTimeout(timer)
    timer = undefined
    work = work.then(write)
    return work
  }

  return {
    add(created, line, slip, note = null) {
      if (closed) return
      // Only the last ones to come are given up, since the first may be on their way to the disk.
      if (waiting.length < WAITING_MAX) waiting.push({ created, line, slip, note })
      else log('[modelShare] history: a row was given up, too many wait')
      // Also then: the disk may take them by now.
      timer ??= setTimeout(() => void flush(), limits.writeAfterMs)
    },
    settled: flush,
    close() {
      closed = true
      return flush()
    },
  }
}
