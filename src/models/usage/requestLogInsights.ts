/**
 * Contract: the summed reads of the usage log beyond the per-request ones
 * (F-27): totals, per project, per purpose, per person models are shared with
 * (F-47), file work per hour or day, and
 * file rankings. Each runs over a range the store has already checked and
 * returns groups only, never a row of either table.
 *
 * Security: these answers carry project roots and file paths. Only a caller
 * granted every grouping may ask for them (`usageGrantOf`). `forOthers` is one
 * sum over everyone: it says nothing of who or how many they are.
 */
import type { SqlValue } from '../../browser/bridge/protocol/sqlite'
import { FILE_OP_CODES, HOUR_MS, DAY_MS, NAME_ID, OUTCOME_ABORTED, OUTCOME_FAILED, OUTCOME_OK } from './requestLogSchema'

/** The groupings that read `sends` alone and carry no path, project root or agent id. */
export const SEND_BY = ['hour', 'day', 'switch', 'request'] as const

/** The groupings that read file rows or project roots. */
export const INSIGHT_BY = ['total', 'project', 'purpose', 'session', 'person', 'person_day', 'file_hour', 'file_day', 'file_read', 'file_edit', 'file_type', 'reread'] as const
export type InsightBy = (typeof INSIGHT_BY)[number]

/** Rows a `reread` answer lists at most, and a ranking's default page size. */
export const FILE_ROWS_MAX = 50
/** The largest page a ranking (`file_read`, `file_edit`, `file_type`) answers. */
export const RANKING_LIMIT_MAX = 500
/** How deep `offset + limit` may page into a ranking. */
export const RANKING_DEPTH_MAX = 10_000

/** The `order` each ranking takes; the first is its default. */
export const RANKING_ORDERS = {
  file_read: ['reads', 'readLines', 'readBytes'],
  file_edit: ['changed', 'edits', 'added', 'removed'],
  file_type: ['reads', 'files', 'readLines', 'edits', 'changed'],
} as const
export type RankingBy = keyof typeof RANKING_ORDERS
export type RankingOrder = (typeof RANKING_ORDERS)[RankingBy][number]

/** The paging and filter fields of a ranking query, as a caller may pass them. */
export type RankingOptions = {
  /** The sum to rank by, most first; one of `RANKING_ORDERS[by]`. */
  order?: RankingOrder
  /** 1..`RANKING_LIMIT_MAX`; `FILE_ROWS_MAX` when absent. */
  limit?: number
  /** Rows to skip, 0 when absent. */
  offset?: number
  /** `file_read` only: only files read exactly this many times. */
  reads?: number
}
/** Projects a `project` answer lists at most, most tokens first. */
export const PROJECT_ROWS_MAX = 500
/** Sessions a `session` answer lists at most, most tokens first. */
export const SESSION_ROWS_MAX = 50
/** People a `person` answer lists at most, highest cost first. */
export const PERSON_ROWS_MAX = 200
/** Rows a `person_day` answer lists at most, latest day first. */
export const PERSON_DAY_ROWS_MAX = 5_000
/** Purpose rows a `purpose` answer lists at most. */
export const PURPOSE_ROWS_MAX = 500
const FILE_BUCKET_ROWS_MAX = 5_000

export type InsightQuery = {
  from: number
  to: number
  by: InsightBy
  /** Only rows of sessions whose project root is this string, as stored. */
  project?: string
  /** `file_day` and `person_day` only: minutes east of UTC of the days to sum into. */
  tzOffsetMinutes?: number
} & RankingOptions

export type TokenSums = {
  requests: number
  failures: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export type FileSums = {
  /** Read calls, the bytes and lines they returned. */
  reads: number
  readBytes: number
  readLines: number
  /** Edit, write, remove and move calls; `failedEdits` of them did not apply. */
  edits: number
  failedEdits: number
  /** Lines of the changes that applied. */
  added: number
  removed: number
}

/** `filesCreated`: files an applied change created. `filesReadBeforeChange`: files changed in the range that an applied read
 *  in the range reached before their first applied change. */
export type InsightTotal = TokenSums &
  FileSums & { filesRead: number; filesChanged: number; filesCreated: number; filesReadBeforeChange: number }
/** `project` absent: requests or files of no known project. */
export type InsightProject = TokenSums & FileSums & { project?: string }
/** `title`, `project` (the project root) and `type` (the template type: `chat`, `code`, `agent`, ...)
 *  are filled by the caller from the session metadata; each is absent when the session has none. */
export type InsightSession = TokenSums & { sessionId: string; title?: string; project?: string; type?: string }
export type InsightPurpose = TokenSums & { purpose?: string; source?: string; subAgent: boolean }
/** `person` is the opaque identity limits are kept under. */
export type InsightPerson = TokenSums & { person: string; costMicros: number }
/** One person's use of one model on one day at one `rate`, absent when none was recorded. `aborted` of `requests` were cancelled, `unanswered` failed
 *  without using a token; `lastMs` is when the last one began. */
export type InsightPersonDay = InsightPerson & { start: number; provider: string; model: string; rate?: string; aborted: number; unanswered: number; lastMs: number }
export type InsightFileBucket = FileSums & { start: number }
/** `repo` absent: `path` is absolute, outside any repository. `partialReads`: reads given an offset or a limit.
 *  `maxReadBytes`: the largest applied whole-file read, 0 when none. */
export type InsightFile = FileSums & { repo?: string; path: string; partialReads: number; maxReadBytes: number }
export type InsightReread = { sessionId: string; repo?: string; path: string; reads: number; readBytes: number; extraBytes: number }
/** `ext`: the lower-cased extension of the path's last segment with its dot (`.ts`), `''` when it has none. */
export type InsightFileType = FileSums & { ext: string; files: number }
/** The sums of every file the ranking would list at any offset; `files` counts them. */
export type InsightRankingTotal = FileSums & { files: number }

/** `forOthers`: of the requests of the range, those made for people models are shared with, all of them in one sum. They
 *  are of no project, so they are counted in `total` and in the row without `project`, and are none when narrowed to one. */
export type InsightResult =
  | { by: 'total'; total: InsightTotal; forOthers: TokenSums }
  | { by: 'project'; projects: InsightProject[]; truncated: boolean; forOthers: TokenSums }
  | { by: 'purpose'; purposes: InsightPurpose[]; truncated: boolean }
  | { by: 'session'; sessions: InsightSession[]; truncated: boolean }
  | { by: 'person'; people: InsightPerson[]; truncated: boolean }
  | { by: 'person_day'; days: InsightPersonDay[]; truncated: boolean }
  | { by: 'file_hour' | 'file_day'; buckets: InsightFileBucket[]; truncated: boolean }
  | { by: 'file_read' | 'file_edit'; files: InsightFile[]; truncated: boolean; total: InsightRankingTotal }
  | { by: 'file_type'; types: InsightFileType[]; truncated: boolean; total: InsightRankingTotal }
  | { by: 'reread'; rereads: InsightReread[] }

export type InsightRead = (sql: string, params: SqlValue[], maxRows?: number) => Promise<{ rows: SqlValue[][]; truncated: boolean }>

const READ = FILE_OP_CODES.read

const num = (value: SqlValue | undefined): number => (typeof value === 'number' ? value : Number(value ?? 0) || 0)
const text = (value: SqlValue | undefined): string | undefined => (typeof value === 'string' ? value : undefined)

const TOKEN_COLUMNS = `COUNT(*), SUM(CASE WHEN s.outcome = ${OUTCOME_FAILED} THEN 1 ELSE 0 END),
  TOTAL(s.input_tokens), TOTAL(s.output_tokens), TOTAL(s.cache_read_tokens), TOTAL(s.cache_write_tokens)`

const FILE_SUMS = [
  `SUM(f.op = ${READ})`,
  `TOTAL(CASE WHEN f.op = ${READ} AND f.outcome = ${OUTCOME_OK} THEN f.bytes END)`,
  `TOTAL(CASE WHEN f.op = ${READ} AND f.outcome = ${OUTCOME_OK} THEN f.lines END)`,
  `SUM(f.op <> ${READ})`,
  `SUM(f.op <> ${READ} AND f.outcome = ${OUTCOME_FAILED})`,
  `TOTAL(CASE WHEN f.op <> ${READ} AND f.outcome = ${OUTCOME_OK} THEN f.added END)`,
  `TOTAL(CASE WHEN f.op <> ${READ} AND f.outcome = ${OUTCOME_OK} THEN f.removed END)`,
]
const FILE_COLUMNS = FILE_SUMS.join(', ')
const WHOLE_READ = `f.op = ${READ} AND f.outcome = ${OUTCOME_OK} AND f.partial = 0`

const tokensAt = (row: SqlValue[], at: number): TokenSums => ({
  requests: num(row[at]),
  failures: num(row[at + 1]),
  inputTokens: num(row[at + 2]),
  outputTokens: num(row[at + 3]),
  cacheReadTokens: num(row[at + 4]),
  cacheWriteTokens: num(row[at + 5]),
})

const filesAt = (row: SqlValue[], at: number): FileSums => ({
  reads: num(row[at]),
  readBytes: num(row[at + 1]),
  readLines: num(row[at + 2]),
  edits: num(row[at + 3]),
  failedEdits: num(row[at + 4]),
  added: num(row[at + 5]),
  removed: num(row[at + 6]),
})

/** Scan by time; a project narrows through its own index. Named so a grouping by file never walks the file index instead. */
const fileIndex = (query: InsightQuery): string => (query.project !== undefined ? 'file_ops_project' : 'file_ops_at')

/** The range and project clause of `alias`, with its params appended. */
function where(alias: 's' | 'f', query: InsightQuery, params: SqlValue[]): string {
  const at = alias === 's' ? 's.started_ms' : 'f.at_ms'
  params.push(Math.floor(query.from), Math.floor(query.to))
  if (query.project === undefined) return `${at} >= ? AND ${at} < ?`
  params.push(query.project)
  return `${at} >= ? AND ${at} < ? AND ${alias}.project = COALESCE(${NAME_ID}, -1)`
}

export async function insightQuery(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  switch (query.by) {
    case 'total':
      return total(read, query)
    case 'project':
      return projects(read, query)
    case 'purpose':
      return purposes(read, query)
    case 'person':
      return people(read, query)
    case 'person_day':
      return personDays(read, query)
    case 'session':
      return sessions(read, query)
    case 'file_hour':
    case 'file_day':
      return fileBuckets(read, query)
    case 'file_read':
    case 'file_edit':
      return files(read, query)
    case 'file_type':
      return fileTypes(read, query)
    case 'reread':
      return rereads(read, query)
  }
}

async function total(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const sendParams: SqlValue[] = []
  const fileParams: SqlValue[] = []
  const [sends, fileRows, others] = await Promise.all([
    read(`SELECT ${TOKEN_COLUMNS} FROM sends s WHERE ${where('s', query, sendParams)}`, sendParams),
    // One row per file in the range, then summed: a file's first applied read and change are compared within its own row.
    read(
      `SELECT ${FILE_SUMS.map((_, i) => `TOTAL(g.s${i})`).join(', ')},
        TOTAL(g.s0 > 0), TOTAL(g.s3 > 0), TOTAL(g.created), TOTAL(g.first_read < g.first_change)
      FROM (
        SELECT ${FILE_SUMS.map((sum, i) => `${sum} AS s${i}`).join(', ')},
          MAX(f.op <> ${READ} AND f.outcome = ${OUTCOME_OK} AND f.created = 1) AS created,
          MIN(CASE WHEN f.op = ${READ} AND f.outcome = ${OUTCOME_OK} THEN f.at_ms END) AS first_read,
          MIN(CASE WHEN f.op <> ${READ} AND f.outcome = ${OUTCOME_OK} THEN f.at_ms END) AS first_change
        FROM file_ops f INDEXED BY ${fileIndex(query)}
        WHERE ${where('f', query, fileParams)}
        GROUP BY f.repo, f.path
      ) g`,
      fileParams,
    ),
    forOthers(read, query),
  ])
  const s = sends.rows[0] ?? []
  const f = fileRows.rows[0] ?? []
  return {
    by: 'total',
    total: {
      ...tokensAt(s, 0),
      ...filesAt(f, 0),
      filesRead: num(f[FILE_SUMS.length]),
      filesChanged: num(f[FILE_SUMS.length + 1]),
      filesCreated: num(f[FILE_SUMS.length + 2]),
      filesReadBeforeChange: num(f[FILE_SUMS.length + 3]),
    },
    forOthers: others,
  }
}

/** What the people models are shared with used in the range, all of them in one sum. */
async function forOthers(read: InsightRead, query: InsightQuery): Promise<TokenSums> {
  const params: SqlValue[] = []
  const result = await read(`SELECT ${TOKEN_COLUMNS} FROM sends s WHERE ${where('s', query, params)} AND s.person IS NOT NULL`, params)
  return tokensAt(result.rows[0] ?? [], 0)
}

async function projects(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const params: SqlValue[] = []
  const sendRange = where('s', query, params)
  const fileRange = where('f', query, params)
  const [result, others] = await Promise.all([read(
    `SELECT n.text, SUM(t.c0), SUM(t.c1), SUM(t.c2), SUM(t.c3), SUM(t.c4), SUM(t.c5),
      SUM(t.d0), SUM(t.d1), SUM(t.d2), SUM(t.d3), SUM(t.d4), SUM(t.d5), SUM(t.d6)
    FROM (
      SELECT s.project AS project, COUNT(*) AS c0, SUM(CASE WHEN s.outcome = ${OUTCOME_FAILED} THEN 1 ELSE 0 END) AS c1,
        TOTAL(s.input_tokens) AS c2, TOTAL(s.output_tokens) AS c3, TOTAL(s.cache_read_tokens) AS c4, TOTAL(s.cache_write_tokens) AS c5,
        0 AS d0, 0 AS d1, 0 AS d2, 0 AS d3, 0 AS d4, 0 AS d5, 0 AS d6
      FROM sends s WHERE ${sendRange} GROUP BY s.project
      UNION ALL
      SELECT f.project, 0, 0, 0, 0, 0, 0, ${FILE_COLUMNS}
      FROM file_ops f INDEXED BY ${fileIndex(query)} WHERE ${fileRange} GROUP BY f.project
    ) t LEFT JOIN names n ON n.id = t.project
    GROUP BY t.project
    ORDER BY SUM(t.c2) + SUM(t.c3) + SUM(t.c4) + SUM(t.c5) DESC, SUM(t.d5) DESC, n.text
    LIMIT ${PROJECT_ROWS_MAX + 1}`,
    params,
  ), forOthers(read, query)])
  const list = result.rows.slice(0, PROJECT_ROWS_MAX).map((row): InsightProject => {
    const project = text(row[0])
    return { ...(project !== undefined ? { project } : {}), ...tokensAt(row, 1), ...filesAt(row, 7) }
  })
  return { by: 'project', projects: list, truncated: result.rows.length > PROJECT_ROWS_MAX, forOthers: others }
}

async function purposes(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const params: SqlValue[] = []
  const result = await read(
    `SELECT pu.text, so.text, s.agent IS NOT NULL AS sub, ${TOKEN_COLUMNS}
    FROM sends s
      LEFT JOIN names pu ON pu.id = s.purpose
      LEFT JOIN names so ON so.id = s.source
    WHERE ${where('s', query, params)}
    GROUP BY s.purpose, s.source, sub
    ORDER BY pu.text, so.text, sub
    LIMIT ${PURPOSE_ROWS_MAX + 1}`,
    params,
  )
  const list = result.rows.slice(0, PURPOSE_ROWS_MAX).map((row): InsightPurpose => {
    const purpose = text(row[0])
    const source = text(row[1])
    return {
      ...(purpose !== undefined ? { purpose } : {}),
      ...(source !== undefined ? { source } : {}),
      subAgent: num(row[2]) === 1,
      ...tokensAt(row, 3),
    }
  })
  return { by: 'purpose', purposes: list, truncated: result.rows.length > PURPOSE_ROWS_MAX }
}

async function people(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const params: SqlValue[] = []
  const result = await read(
    `SELECT pe.text, TOTAL(s.cost_micros), ${TOKEN_COLUMNS}
    FROM sends s
      JOIN names pe ON pe.id = s.person
    WHERE ${where('s', query, params)}
    GROUP BY s.person
    ORDER BY TOTAL(s.cost_micros) DESC, pe.text
    LIMIT ${PERSON_ROWS_MAX + 1}`,
    params,
  )
  const list = result.rows
    .slice(0, PERSON_ROWS_MAX)
    .map((row): InsightPerson => ({ person: text(row[0]) ?? '', costMicros: num(row[1]), ...tokensAt(row, 2) }))
  return { by: 'person', people: list, truncated: result.rows.length > PERSON_ROWS_MAX }
}

async function personDays(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const offsetMs = (query.tzOffsetMinutes ?? 0) * 60_000
  const params: SqlValue[] = [offsetMs]
  const result = await read(
    `SELECT pe.text, (s.started_ms + CAST(? AS INTEGER)) / ${DAY_MS} AS day, p.text, m.text,
      SUM(CASE WHEN s.outcome = ${OUTCOME_ABORTED} THEN 1 ELSE 0 END),
      SUM(CASE WHEN s.outcome = ${OUTCOME_FAILED} AND IFNULL(s.input_tokens, 0) + IFNULL(s.output_tokens, 0)
        + IFNULL(s.cache_read_tokens, 0) + IFNULL(s.cache_write_tokens, 0) = 0 THEN 1 ELSE 0 END), MAX(s.started_ms), TOTAL(s.cost_micros), r.text, ${TOKEN_COLUMNS}
    FROM sends s
      JOIN names pe ON pe.id = s.person
      JOIN names p ON p.id = s.provider
      JOIN names m ON m.id = s.model
      LEFT JOIN names r ON r.id = s.rate
    WHERE ${where('s', query, params)}
    GROUP BY s.person, day, s.provider, s.model, s.rate
    ORDER BY day DESC, pe.text, p.text, m.text, r.text
    LIMIT ${PERSON_DAY_ROWS_MAX + 1}`,
    params,
    PERSON_DAY_ROWS_MAX + 1,
  )
  const days = result.rows.slice(0, PERSON_DAY_ROWS_MAX).map((row): InsightPersonDay => ({
    person: text(row[0]) ?? '',
    start: num(row[1]) * DAY_MS - offsetMs,
    provider: text(row[2]) ?? '',
    model: text(row[3]) ?? '',
    aborted: num(row[4]),
    unanswered: num(row[5]),
    lastMs: num(row[6]),
    costMicros: num(row[7]),
    ...(text(row[8]) !== undefined ? { rate: text(row[8]) } : {}),
    ...tokensAt(row, 9),
  }))
  return { by: 'person_day', days, truncated: result.rows.length > PERSON_DAY_ROWS_MAX }
}

async function sessions(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const params: SqlValue[] = []
  const result = await read(
    `SELECT se.text, ${TOKEN_COLUMNS}
    FROM sends s
      JOIN names se ON se.id = s.session
    WHERE ${where('s', query, params)}
    GROUP BY s.session
    ORDER BY TOTAL(s.input_tokens) + TOTAL(s.output_tokens) + TOTAL(s.cache_read_tokens) + TOTAL(s.cache_write_tokens) DESC, se.text
    LIMIT ${SESSION_ROWS_MAX + 1}`,
    params,
  )
  const list = result.rows
    .slice(0, SESSION_ROWS_MAX)
    .map((row): InsightSession => ({ sessionId: text(row[0]) ?? '', ...tokensAt(row, 1) }))
  return { by: 'session', sessions: list, truncated: result.rows.length > SESSION_ROWS_MAX }
}

async function fileBuckets(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const unit = query.by === 'file_day' ? DAY_MS : HOUR_MS
  const offsetMs = query.by === 'file_day' ? (query.tzOffsetMinutes ?? 0) * 60_000 : 0
  const params: SqlValue[] = [offsetMs]
  const range = where('f', { ...query, from: Math.floor(query.from / HOUR_MS) * HOUR_MS, to: Math.ceil(query.to / HOUR_MS) * HOUR_MS }, params)
  const result = await read(
    `SELECT ((f.at_ms / ${HOUR_MS}) * ${HOUR_MS} + CAST(? AS INTEGER)) / ${unit} AS bucket, ${FILE_COLUMNS}
    FROM file_ops f INDEXED BY ${fileIndex(query)}
    WHERE ${range}
    GROUP BY bucket ORDER BY bucket`,
    params,
    FILE_BUCKET_ROWS_MAX,
  )
  const buckets = result.rows.map((row): InsightFileBucket => ({ start: num(row[0]) * unit - offsetMs, ...filesAt(row, 1) }))
  return { by: query.by as 'file_hour' | 'file_day', buckets, truncated: result.truncated }
}

const isWhole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0

/** A ranking query's fields with their defaults filled. */
export type Ranking = { order: RankingOrder; limit: number; offset: number; reads?: number }

/**
 * Contract: checks the ranking fields of a query of grouping `by`; returns them with their
 * defaults for a ranking, null for any other grouping. Throws a `TypeError` naming the field
 * and what it takes, also for a ranking field passed to a grouping that is not a ranking.
 */
export function rankingOf(by: string, options: { order?: unknown; limit?: unknown; offset?: unknown; reads?: unknown }): Ranking | null {
  const { order, limit, offset, reads } = options
  if (!Object.hasOwn(RANKING_ORDERS, by)) {
    if (order !== undefined || limit !== undefined || offset !== undefined || reads !== undefined) {
      throw new TypeError(`$.usage.query: order, limit, offset and reads apply to by ${Object.keys(RANKING_ORDERS).join(', ')} only`)
    }
    return null
  }
  const orders: readonly string[] = RANKING_ORDERS[by as RankingBy]
  if (order !== undefined && (typeof order !== 'string' || !orders.includes(order))) {
    throw new TypeError(`$.usage.query: order of by ${by} must be one of ${orders.join(', ')}`)
  }
  if (limit !== undefined && (!isWhole(limit) || limit < 1 || limit > RANKING_LIMIT_MAX)) {
    throw new TypeError(`$.usage.query: limit must be a whole number from 1 to ${RANKING_LIMIT_MAX}`)
  }
  if (offset !== undefined && !isWhole(offset)) throw new TypeError('$.usage.query: offset must be a whole number, 0 or more')
  const page = { limit: (limit as number | undefined) ?? FILE_ROWS_MAX, offset: (offset as number | undefined) ?? 0 }
  if (page.offset + page.limit > RANKING_DEPTH_MAX) {
    const counted = limit === undefined ? ` (limit counts as ${FILE_ROWS_MAX} when absent)` : ''
    throw new TypeError(`$.usage.query: offset + limit must be at most ${RANKING_DEPTH_MAX}${counted}`)
  }
  if (reads !== undefined) {
    if (by !== 'file_read') throw new TypeError('$.usage.query: reads applies to by file_read only')
    if (!isWhole(reads)) throw new TypeError('$.usage.query: reads must be a whole number, 0 or more')
  }
  return { order: (order as RankingOrder | undefined) ?? (orders[0] as RankingOrder), ...page, ...(reads !== undefined ? { reads: reads as number } : {}) }
}

/** The column of one file group (`g`) each order ranks by. */
const ORDER_COLUMN: Record<RankingOrder, string> = {
  reads: 's0',
  readBytes: 's1',
  readLines: 's2',
  edits: 's3',
  added: 's5',
  removed: 's6',
  changed: 'changed',
  files: 'files',
}
/** The orders that break ties after the asked one, before the names. */
const TIE_ORDERS: Record<RankingBy, readonly RankingOrder[]> = {
  file_read: ['reads', 'readBytes'],
  file_edit: ['edits', 'changed'],
  file_type: ['files'],
}
const orderBy = (by: RankingBy, ranking: Ranking, names: string): string =>
  [...new Set([ranking.order, ...TIE_ORDERS[by]])].map(order => `${ORDER_COLUMN[order]} DESC`).join(', ') + `, ${names}`

/** The length of `x` up to and including its last `ch`, 0 when it has none. */
const upToLast = (x: string, ch: string): string => `length(rtrim(${x}, replace(${x}, '${ch}', '')))`
const SLASHED_PATH = `replace(p.text, '\\', '/')`
const FILE_NAME = `substr(${SLASHED_PATH}, ${upToLast(SLASHED_PATH, '/')} + 1)`
/** Of a file name column `name`: from its last dot on, lower-cased; '' with no dot or only a leading one. */
const extensionOf = (name: string): string => `CASE WHEN ${upToLast(name, '.')} > 1 THEN lower(substr(${name}, ${upToLast(name, '.')})) ELSE '' END`

/** One row per file in the range the ranking keeps (`file_ops` read through its range index), with its params appended. */
function fileGroups(query: InsightQuery, ranking: Ranking, params: SqlValue[]): string {
  const range = where('f', query, params)
  const having = [query.by === 'file_edit' ? `SUM(f.op <> ${READ}) > 0` : query.by === 'file_read' ? `SUM(f.op = ${READ}) > 0` : '']
  if (ranking.reads !== undefined) {
    having.push(`SUM(f.op = ${READ}) = ?`)
    params.push(ranking.reads)
  }
  const kept = having.filter(Boolean)
  return `SELECT r.text AS repo, p.text AS path, ${FILE_SUMS.map((sum, i) => `${sum} AS s${i}`).join(', ')},
      TOTAL(CASE WHEN f.op <> ${READ} AND f.outcome = ${OUTCOME_OK} THEN f.added + f.removed END) AS changed,
      SUM(f.op = ${READ} AND f.partial = 1) AS partial_reads,
      MAX(CASE WHEN ${WHOLE_READ} THEN f.bytes END) AS max_read_bytes${query.by === 'file_type' ? `,\n      ${FILE_NAME} AS name` : ''}
    FROM file_ops f INDEXED BY ${fileIndex(query)}
      LEFT JOIN names r ON r.id = f.repo
      JOIN names p ON p.id = f.path
    WHERE ${range}
    GROUP BY f.repo, f.path${kept.length > 0 ? `\n    HAVING ${kept.join(' AND ')}` : ''}`
}

/** A ranking's totals when no group is kept. */
const NO_FILE_TOTALS: InsightRankingTotal = {
  files: 0, reads: 0, readBytes: 0, readLines: 0, edits: 0, failedEdits: 0, added: 0, removed: 0,
}

/** The sums of every group `fileGroups` keeps, at any offset. */
async function rankingTotal(read: InsightRead, query: InsightQuery, ranking: Ranking): Promise<InsightRankingTotal> {
  const params: SqlValue[] = []
  const result = await read(`SELECT COUNT(*), ${FILE_SUMS.map((_, i) => `TOTAL(g.s${i})`).join(', ')} FROM (${fileGroups(query, ranking, params)}) g`, params, 1)
  const row = result.rows[0] ?? []
  return { files: num(row[0]), ...filesAt(row, 1) }
}

async function files(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const by = query.by as 'file_read' | 'file_edit'
  const ranking = rankingOf(by, query) as Ranking
  const params: SqlValue[] = []
  const groups = fileGroups(query, ranking, params)
  const result = await read(
    `SELECT g.repo, g.path, ${FILE_SUMS.map((_, i) => `g.s${i}`).join(', ')}, g.partial_reads, g.max_read_bytes,
      COUNT(*) OVER () AS total_files, ${FILE_SUMS.map((_, i) => `TOTAL(g.s${i}) OVER () AS t${i}`).join(', ')}
      FROM (${groups}) g
      ORDER BY ${orderBy(by, ranking, 'g.repo, g.path')}
      LIMIT ${ranking.limit + 1} OFFSET ${ranking.offset}`,
    params,
    ranking.limit + 1,
  )
  const list = result.rows.slice(0, ranking.limit).map((row): InsightFile => {
    const repo = text(row[0])
    return {
      ...(repo !== undefined ? { repo } : {}),
      path: text(row[1]) ?? '',
      ...filesAt(row, 2),
      partialReads: num(row[2 + FILE_SUMS.length]),
      maxReadBytes: num(row[3 + FILE_SUMS.length]),
    }
  })
  const first = result.rows[0]
  const total = first
    ? { files: num(first[2 + FILE_SUMS.length + 2]), ...filesAt(first, 3 + FILE_SUMS.length + 2) }
    : ranking.offset === 0 ? NO_FILE_TOTALS : await rankingTotal(read, query, ranking)
  return { by, files: list, truncated: result.rows.length > ranking.limit, total }
}

async function fileTypes(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const ranking = rankingOf('file_type', query) as Ranking
  const params: SqlValue[] = []
  const groups = fileGroups(query, ranking, params)
  const result = await read(
    `SELECT t.ext, COUNT(*) AS files, ${FILE_SUMS.map((_, i) => `TOTAL(t.s${i}) AS s${i}`).join(', ')}, TOTAL(t.changed) AS changed,
      MAX(t.total_files) AS total_files, ${FILE_SUMS.map((_, i) => `MAX(t.t${i}) AS t${i}`).join(', ')}
      FROM (
        SELECT ${extensionOf('g.name')} AS ext, g.*,
          COUNT(*) OVER () AS total_files, ${FILE_SUMS.map((_, i) => `TOTAL(g.s${i}) OVER () AS t${i}`).join(', ')}
        FROM (${groups}) g
      ) t
      GROUP BY t.ext
      ORDER BY ${orderBy('file_type', ranking, 't.ext')}
      LIMIT ${ranking.limit + 1} OFFSET ${ranking.offset}`,
    params,
    ranking.limit + 1,
  )
  const types = result.rows.slice(0, ranking.limit).map((row): InsightFileType => ({ ext: text(row[0]) ?? '', files: num(row[1]), ...filesAt(row, 2) }))
  const first = result.rows[0]
  const total = first
    ? { files: num(first[2 + FILE_SUMS.length + 1]), ...filesAt(first, 3 + FILE_SUMS.length + 1) }
    : ranking.offset === 0 ? NO_FILE_TOTALS : await rankingTotal(read, query, ranking)
  return { by: 'file_type', types, truncated: result.rows.length > ranking.limit, total }
}

async function rereads(read: InsightRead, query: InsightQuery): Promise<InsightResult> {
  const params: SqlValue[] = []
  const result = await read(
    `SELECT se.text, r.text, p.text, COUNT(*), TOTAL(f.bytes), TOTAL(f.bytes) - MAX(f.bytes)
    FROM file_ops f INDEXED BY ${fileIndex(query)}
      JOIN names se ON se.id = f.session
      LEFT JOIN names r ON r.id = f.repo
      JOIN names p ON p.id = f.path
    WHERE ${where('f', query, params)} AND ${WHOLE_READ}
    GROUP BY f.session, f.repo, f.path
    HAVING COUNT(*) > 1
    ORDER BY TOTAL(f.bytes) - MAX(f.bytes) DESC, COUNT(*) DESC, p.text
    LIMIT ${FILE_ROWS_MAX}`,
    params,
    FILE_ROWS_MAX,
  )
  const list = result.rows.map((row): InsightReread => {
    const repo = text(row[1])
    return {
      sessionId: text(row[0]) ?? '',
      ...(repo !== undefined ? { repo } : {}),
      path: text(row[2]) ?? '',
      reads: num(row[3]),
      readBytes: num(row[4]),
      extraBytes: num(row[5]),
    }
  })
  return { by: 'reread', rereads: list }
}
