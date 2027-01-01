/**
 * Contract: the lines of a bill with their slips, as each side keeps them on
 * its own disk (F-47). A file is text, one JSON object to a line. A bill is
 * announced once in each file, under a small number `k`, and every record
 * after that names its bill by that number: `a` is the line as the sharer
 * stated it, `b` what the consumer said of it, `sig` the consumer's signature.
 * A sharer may add what it worked out differently (`differs`), or that it had
 * nothing to compare with (`unchecked`); neither is signed for. A line whose
 * bill made way for another before it had a slip is kept by the sharer as `a`
 * alone, marked `unsigned`.
 *
 * A day has a file of its own, and a full one is followed by the next. Files
 * older than a month are removed, and the oldest when there are too many.
 * Rows are only ever added at the end, so a write that is broken off leaves
 * every row before it as it was, and at worst a last one that cannot be read.
 *
 * Security: what is kept is what a slip holds, and nothing of a request or a
 * reply beyond that. The files are the user's own, under the folder of the key
 * they belong to. The other side decides how many rows come and how long they
 * are, so what all files take together is limited.
 */
import { PAIR_SPACE, type BillLine, type BillParties, type Slip } from './bill'

/** Where the files are. `list`: the names there. */
export type HistoryFiles = {
  list(): Promise<string[]>
  /** Null when there is no such file. */
  read(name: string): Promise<string | null>
  /** Puts `text` at the end of the file, which is made when there is none. */
  append(name: string, text: string): Promise<void>
  remove(name: string): Promise<void>
}

/** What a sharer adds to a slip it took. */
export type SlipNote = { differs: readonly number[] } | { unchecked: true } | null

/** A line with its slip, as `put` takes it. */
export type SignedRow = { line: BillLine; slip: Slip; note: SlipNote }

export type ShareHistory = {
  /** Keeps `line` with the slip the consumer signed for it. Never rejects: what cannot be written is logged. */
  add(created: number, line: BillLine, slip: Slip, note?: SlipNote): void
  /**
   * The same for several, at once and together: resolves to how many of them,
   * from the first on, are on disk. The others are not tried again, since
   * whoever asked will with the slips.
   */
  put(created: number, rows: readonly SignedRow[]): Promise<number>
  /** Keeps a line of the bill created `created` between `parties` that was given up without a slip. */
  addUnsigned(created: number, parties: BillParties, line: BillLine): void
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

const DAY_MS = 24 * 60 * 60 * 1000
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const bookKey = ({ consumer, sharer, place, space }: BillParties, created: number): string => `${consumer} ${sharer} ${place} ${space} ${created}`

/** One record of a file, as text. `slip` null: the line has none. */
export function recordText(k: number, line: BillLine, slip: Slip | null, note: SlipNote = null): string {
  if (!slip) return JSON.stringify({ k, a: line, unsigned: true })
  const { state, reason, firstMs, tookMs, at, trace, signature } = slip
  return JSON.stringify({ k, a: line, b: { state, reason, firstMs, tookMs, at, trace }, sig: signature, ...(note ?? {}) })
}

/** The line that announces a bill in a file. */
export const bookText = (k: number, { consumer, sharer, place, space }: BillParties, created: number): string =>
  JSON.stringify({ book: { k, pair: PAIR_SPACE, consumer, sharer, place, space, created } })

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

/** The bills that a row at the end of `text` can name, by their numbers: of two with the same number, the later one. */
function booksIn(text: string): Map<number, string> {
  const books = new Map<number, string>()
  for (const line of text.split('\n')) {
    if (!line.startsWith('{"book":')) continue
    try {
      const { book } = JSON.parse(line) as { book: BillParties & { k: number; created: number } }
      if (Number.isSafeInteger(book.k)) books.set(book.k, bookKey(book, book.created))
    } catch {
      // A line that cannot be read announces nothing.
    }
  }
  return books
}

/** How many characters `a` and `b` begin with alike. */
function sameLength(a: string, b: string): number {
  let at = 0
  while (at < a.length && at < b.length && a[at] === b[at]) at += 1
  return at
}

/**
 * `now`: unix milliseconds. The file is read again for every write, since
 * another runtime of the same key may have added to it. Rows that could not be
 * written are tried again with the next one.
 */
export function createShareHistory(
  files: HistoryFiles, side: HistorySide, now: () => number, log: (message: string) => void, limits: HistoryLimits = HISTORY_LIMITS,
): ShareHistory {
  type Row = { created: number; parties: BillParties; line: BillLine; slip: Slip | null; note: SlipNote }
  const waiting: Row[] = []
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
    const text = isFull ? '' : found
    // A row that was broken off stays a line of its own.
    let added = text === '' || text.endsWith('\n') ? '' : '\n'
    if (text === '') {
      for (const old of outdated(side, [...names.filter(one => one !== name), name], now(), limits)) await files.remove(old).catch(() => undefined)
    }
    const named = booksIn(text)
    const books = new Map(Array.from(named, ([k, key]) => [key, k] as const))
    /** How long `added` is at the end of each row. */
    const ends: number[] = []
    for (const { created, parties, line, slip, note } of waiting) {
      if (text.length + added.length >= limits.fileBytes) break
      const key = bookKey(parties, created)
      let k = books.get(key)
      if (k === undefined) {
        k = Math.max(0, ...named.keys()) + 1
        named.set(k, key)
        books.set(key, k)
        added += `${bookText(k, parties, created)}\n`
      }
      added += `${recordText(k, line, slip, note)}\n`
      ends.push(added.length)
    }
    try {
      await files.append(name, added)
    } catch (error) {
      // Some of them can be there all the same, and are not written twice.
      const now = (await files.read(name).catch(() => null)) ?? ''
      const landed = now.startsWith(text) ? sameLength(now.slice(text.length), added) : 0
      // A row is whole without the end of its line.
      waiting.splice(0, ends.filter(end => end - 1 <= landed).length)
      throw error
    }
    waiting.splice(0, ends.length)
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

  const partiesOf = ({ consumer, sharer, place, space }: Slip): BillParties => ({ consumer, sharer, place, space })

  const add = (row: Row): void => {
    if (closed) return
    // Only the last ones to come are given up, since the first may be on their way to the disk.
    if (waiting.length < WAITING_MAX) waiting.push(row)
    else log('[modelShare] history: a row was given up, too many wait')
    // Also then: the disk may take them by now.
    timer ??= setTimeout(() => void flush(), limits.writeAfterMs)
  }

  return {
    add: (created, line, slip, note = null) => add({ created, parties: partiesOf(slip), line, slip, note }),
    addUnsigned: (created, parties, line) => add({ created, parties, line, slip: null, note: null }),
    async put(created, rows) {
      // The disk may take those that wait by now.
      if (!closed && waiting.length + rows.length > WAITING_MAX) await flush()
      if (closed || waiting.length + rows.length > WAITING_MAX) return 0
      const own = new Set(rows.map(({ line, slip, note }): Row => ({ created, parties: partiesOf(slip), line, slip, note })))
      waiting.push(...own)
      await flush()
      // They are written in order, so those that still wait are the last ones.
      const left = waiting.filter(row => own.has(row)).length
      if (left > 0) waiting.splice(0, waiting.length, ...waiting.filter(row => !own.has(row)))
      return rows.length - left
    },
    settled: flush,
    close() {
      closed = true
      return flush()
    },
  }
}
