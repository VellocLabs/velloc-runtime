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
 * older than a month are removed.
 *
 * Security: what is kept is what a slip holds, and nothing of a request or a
 * reply beyond that. The files are the user's own, under the folder of the key
 * they belong to.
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
}

export type HistoryLimits = { fileBytes: number; keepDays: number; writeAfterMs: number }
export const HISTORY_LIMITS: HistoryLimits = { fileBytes: 512 * 1024, keepDays: 30, writeAfterMs: 2_000 }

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

/**
 * `side`: what the files' names begin with. `now`: unix milliseconds.
 */
export function createShareHistory(
  files: HistoryFiles, side: 'sharer' | 'consumer', now: () => number, log: (message: string) => void, limits: HistoryLimits = HISTORY_LIMITS,
): ShareHistory {
  const NAME = new RegExp(`^${side}-(\\d{4}-\\d\\d-\\d\\d)-(\\d{1,6})\\.jsonl$`)
  /** The file that is written to now. */
  let open: { day: string; part: number; lines: string[]; bytes: number; books: Map<string, number> } | null = null
  let waiting: string[] = []
  let work: Promise<void> = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  let isTidy = false

  const nameOf = (day: string, part: number): string => `${side}-${day}-${part}.jsonl`

  /** Removes what is too old, once. */
  const tidy = async (names: readonly string[]): Promise<void> => {
    if (isTidy) return
    isTidy = true
    const oldest = dayOf(now() - limits.keepDays * DAY_MS)
    for (const name of names) {
      const day = NAME.exec(name)?.[1]
      if (day !== undefined && day < oldest) await files.remove(name).catch(() => undefined)
    }
  }

  /** The file for `day`: the last one of that day while it has room, else the next. */
  const openFor = async (day: string): Promise<NonNullable<typeof open>> => {
    if (open?.day === day && open.bytes < limits.fileBytes) return open
    if (open?.day === day) return (open = { day, part: open.part + 1, lines: [], bytes: 0, books: new Map() })
    const names = await files.list()
    await tidy(names)
    const part = names.reduce((most, name) => {
      const found = NAME.exec(name)
      return found?.[1] === day ? Math.max(most, Number(found[2])) : most
    }, 0)
    if (part === 0) return (open = { day, part: 1, lines: [], bytes: 0, books: new Map() })
    const text = (await files.read(nameOf(day, part))) ?? ''
    if (text.length >= limits.fileBytes) return (open = { day, part: part + 1, lines: [], bytes: 0, books: new Map() })
    const lines = text.split('\n').filter(line => line !== '')
    const books = new Map<string, number>()
    for (const line of lines) {
      if (!line.startsWith('{"book":')) continue
      try {
        const { book } = JSON.parse(line) as { book: BillParties & { k: number; created: number } }
        books.set(bookKey(book, book.created), book.k)
      } catch {
        // A line that cannot be read announces nothing.
      }
    }
    return (open = { day, part, lines, bytes: text.length, books })
  }

  const write = async (): Promise<void> => {
    const added = waiting
    waiting = []
    if (added.length === 0) return
    try {
      let file = await openFor(dayOf(now()))
      for (const entry of added) {
        const { key, book, record } = JSON.parse(entry) as { key: string; book: [BillParties, number]; record: [BillLine, Slip, SlipNote] }
        if (file.bytes >= limits.fileBytes) {
          await files.write(nameOf(file.day, file.part), `${file.lines.join('\n')}\n`)
          file = await openFor(file.day)
        }
        let k = file.books.get(key)
        const lines: string[] = []
        if (k === undefined) {
          k = file.books.size + 1
          file.books.set(key, k)
          lines.push(bookText(k, ...book))
        }
        lines.push(recordText(k, ...record))
        file.lines.push(...lines)
        file.bytes += lines.reduce((sum, line) => sum + line.length + 1, 0)
      }
      await files.write(nameOf(file.day, file.part), `${file.lines.join('\n')}\n`)
    } catch (error) {
      // What is in memory may not be what is on disk any more.
      open = null
      log(`[modelShare] history: ${added.length} records could not be written: ${String(error)}`)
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
      const parties: BillParties = { consumer: slip.consumer, sharer: slip.sharer, place: slip.place }
      waiting.push(JSON.stringify({ key: bookKey(parties, created), book: [parties, created], record: [line, slip, note] }))
      timer ??= setTimeout(() => void flush(), limits.writeAfterMs)
    },
    settled: flush,
  }
}
