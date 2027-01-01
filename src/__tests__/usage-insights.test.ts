import { DatabaseSync } from 'node:sqlite'
import { modelSpeedOf, modelSpeedState, putSharedModelSpeeds, resetModelSpeedsForTests } from '../models/usage/modelSpeedService'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import { HOUR_MS } from '../models/usage/requestLogSchema'
import { FILE_ROWS_MAX, PROJECT_ROWS_MAX, PURPOSE_ROWS_MAX, SESSION_ROWS_MAX, type FileSums } from '../models/usage/requestLogInsights'
import { RequestLogQueryError, RequestLogStore, type FileOpRow, type RequestLogRow } from '../models/usage/requestLogStore'
import { readUsageQuery, refuseUsageCall, serveUsageCall, usageGrantOf, USAGE_ALL_BY, withSessionFacts } from '../mods/app/appUsageCalls'

type SqlValue = null | number | string

const T0 = Date.UTC(2026, 10, 23, 9)

/** The `sqlite` routes over one in-memory database; every query's SQL and params are kept. */
function makeStore() {
  const db = new DatabaseSync(':memory:')
  const queries: Array<{ sql: string; params: SqlValue[] }> = []
  const ok = (result: unknown) => ({ ok: true as const, result })
  const transport = {
    request: vi.fn(async (request: { route: { capability: string; action: string }; payload: Record<string, unknown> }) => {
      const { capability, action } = request.route
      const payload = request.payload
      if (capability === 'fs') return ok({ ok: true })
      try {
        if (action === 'query') {
          const params = (payload.params ?? []) as SqlValue[]
          queries.push({ sql: String(payload.sql), params })
          const statement = db.prepare(String(payload.sql))
          statement.setReturnArrays(true)
          const rows = statement.all(...params) as unknown as SqlValue[][]
          return ok({ rows, rowCount: rows.length, truncated: false })
        }
        const statements = payload.statements as Array<{ sql: string; params?: SqlValue[] }>
        db.exec('BEGIN')
        for (const s of statements) db.prepare(s.sql).run(...(s.params ?? []))
        db.exec('COMMIT')
        return ok({ results: [] })
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        return { ok: false as const, error: { code: 'SQLITE_ERROR', message: error instanceof Error ? error.message : String(error) } }
      }
    }),
  }
  const store = new RequestLogStore({ transport: () => transport as unknown as BrowserBridgeTransport, dbPath: '/x/usage.sqlite' })
  return { db, store, queries }
}

const send = (at: number, extra: Partial<RequestLogRow> = {}): RequestLogRow => ({
  startedMs: at,
  durationMs: 100,
  sessionId: 's1',
  provider: 'p',
  model: 'm',
  usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheWriteTokens: 0 },
  outcome: 'ok',
  project: 'D:/ws',
  purpose: 'turn',
  source: 'sdk',
  ...extra,
})

const op = (at: number, extra: Partial<FileOpRow> = {}): FileOpRow => ({
  atMs: at,
  sessionId: 's1',
  project: 'D:/ws',
  repo: 'D:/ws',
  path: 'src/a.ts',
  tool: 'Read',
  op: 'read',
  bytes: 1000,
  lines: 40,
  outcome: 'ok',
  ...extra,
})

const range = { from: T0, to: T0 + 24 * HOUR_MS }

async function seeded() {
  const world = makeStore()
  const { store } = world
  await store.record(send(T0))
  await store.record(send(T0 + 5 * 60_000, { outcome: 'failed', failureKind: 'rate_limit', usage: {} }))
  await store.record(send(T0 + HOUR_MS, { project: 'D:/ws/app', purpose: 'turn', source: 'agent_tool', agentId: 'a-1' }))
  await store.record(send(T0 + 2 * HOUR_MS, { project: undefined, purpose: 'title', source: 'rename_generate_name' }))
  await store.recordFileOps([
    op(T0),
    op(T0 + 60_000),
    op(T0 + 2 * 60_000, { partial: true, bytes: 200, lines: 10 }),
    op(T0 + 3 * 60_000, { path: 'src/b.ts', bytes: 5000, lines: 200 }),
    op(T0 + 4 * 60_000, { tool: 'Edit', op: 'edit', bytes: undefined, lines: undefined, added: 5, removed: 2 }),
    op(T0 + 5 * 60_000, { tool: 'Edit', op: 'edit', bytes: undefined, lines: undefined, outcome: 'failed', failureKind: 'no_match', added: 9, removed: 9 }),
    op(T0 + HOUR_MS, { sessionId: 's2', project: 'D:/ws/app', repo: 'D:/ws/app', path: 'lib/c.ts', tool: 'Write', op: 'write', bytes: undefined, lines: undefined, added: 30, removed: 0, created: true }),
    op(T0 + HOUR_MS + 60_000, { project: 'D:/ws/app', repo: undefined, path: 'C:/Users/me/.config/x.json', bytes: 50, lines: 3 }),
  ])
  return world
}

describe('usage log insights', () => {
  it('sums tokens and file work over the range, a failed edit adding no lines', async () => {
    const { store } = await seeded()
    expect(await store.query({ ...range, by: 'total' })).toEqual({
      by: 'total',
      total: {
        requests: 4,
        failures: 1,
        inputTokens: 300,
        outputTokens: 30,
        cacheReadTokens: 3000,
        cacheWriteTokens: 0,
        reads: 5,
        readBytes: 7250,
        readLines: 293,
        edits: 3,
        failedEdits: 1,
        added: 35,
        removed: 2,
        filesRead: 3,
        filesChanged: 2,
        filesCreated: 1,
        filesReadBeforeChange: 1,
      },
      forOthers: { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    })
  })

  it('narrows every grouping to one project as stored, a subdirectory being a project of its own', async () => {
    const { store } = await seeded()
    const total = await store.query({ ...range, by: 'total', project: 'D:/ws/app' })
    expect(total).toMatchObject({ total: { requests: 1, reads: 1, edits: 1, added: 30 } })
    const hours = await store.query({ ...range, by: 'hour', project: 'D:/ws' })
    expect(hours.by === 'hour' && hours.buckets.map(b => [b.start, b.requests])).toEqual([[T0, 2]])
    const none = await store.query({ ...range, by: 'total', project: 'D:/nowhere' })
    expect(none).toMatchObject({ total: { requests: 0, reads: 0 } })
  })

  it('lists projects with tokens and file work side by side, most tokens first, then most lines added', async () => {
    const { store } = await seeded()
    const answer = await store.query({ ...range, by: 'project' })
    expect(answer.by === 'project' && answer.projects.map(p => [p.project, p.requests, p.inputTokens, p.reads, p.edits, p.added])).toEqual([
      ['D:/ws/app', 1, 100, 1, 1, 30],
      ['D:/ws', 2, 100, 4, 2, 5],
      [undefined, 1, 100, 0, 0, 0],
    ])
  })

  it('sums what was used by people models are shared with apart from the projects, as one figure and no person in it', async () => {
    const { store, queries } = await seeded()
    const shared = (at: number, extra: Partial<RequestLogRow> = {}) => store.record(send(T0 + at, { sessionId: undefined, project: undefined, source: 'shared', costMicros: 40, ...extra }))
    await shared(1, { person: 'ada' })
    await shared(2, { person: 'bob' })
    await shared(3, { person: 'bob', outcome: 'failed', failureKind: 'rate_limit', usage: {} })
    const forOthers = { requests: 3, failures: 1, inputTokens: 200, outputTokens: 20, cacheReadTokens: 2000, cacheWriteTokens: 0 }
    const projects = await store.query({ ...range, by: 'project' })
    const total = await store.query({ ...range, by: 'total' })
    if (projects.by !== 'project' || total.by !== 'total') throw new Error('another answer')
    expect(projects.forOthers).toEqual(forOthers)
    expect(total.forOthers).toEqual(forOthers)
    // Counted in the sums as before: theirs and the one title request of no project.
    expect(projects.projects.find(row => row.project === undefined)).toMatchObject({ requests: 4, inputTokens: 300 })
    expect(total.total.requests).toBe(7)
    expect(JSON.stringify([projects, total])).not.toMatch(/ada|bob|person|cost/i)
    // The client's SQLite is built without window functions; the one of these tests has them.
    expect(queries.filter(q => /\bOVER\b/i.test(q.sql))).toEqual([])
  })

  it('has nothing used by others in a project, in a range without requests, or when nothing was shared', async () => {
    const { store } = await seeded()
    await store.record(send(T0 + 1, { sessionId: undefined, project: undefined, person: 'ada', source: 'shared' }))
    const none = { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    for (const by of ['total', 'project'] as const) {
      expect(await store.query({ ...range, by, project: 'D:/ws' })).toMatchObject({ forOthers: none })
      expect(await store.query({ from: T0 - HOUR_MS, to: T0, by })).toMatchObject({ forOthers: none })
      expect(await store.query({ from: T0 + HOUR_MS, to: range.to, by })).toMatchObject({ forOthers: none })
    }
  })

  it('sums what others used also when more projects exist than are listed', async () => {
    const { store } = makeStore()
    for (let i = 0; i <= PROJECT_ROWS_MAX; i++) await store.record(send(T0 + i, { project: `D:/p${i}` }))
    await store.record(send(T0 + 1, { project: undefined, person: 'ada', source: 'shared', usage: { inputTokens: 1 } }))
    expect(await store.query({ ...range, by: 'project' })).toMatchObject({ truncated: true, forOthers: { requests: 1, inputTokens: 1 } })
  })

  it('groups requests by purpose and caller tag, sub-agents apart', async () => {
    const { store } = await seeded()
    const answer = await store.query({ ...range, by: 'purpose' })
    expect(answer.by === 'purpose' && answer.purposes.map(p => [p.purpose, p.source, p.subAgent, p.requests])).toEqual([
      ['title', 'rename_generate_name', false, 1],
      ['turn', 'agent_tool', true, 1],
      ['turn', 'sdk', false, 2],
    ])
  })

  it('ranks sessions by tokens, most first, within the range and project', async () => {
    const { store } = makeStore()
    await store.record(send(T0, { sessionId: 'small' }))
    await store.record(send(T0 + 1, { sessionId: 'big', usage: { inputTokens: 5000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 } }))
    await store.record(send(T0 + 2, { sessionId: 'big', outcome: 'failed', failureKind: 'rate_limit', usage: {} }))
    await store.record(send(T0 + 3, { sessionId: 'other', project: 'D:/elsewhere' }))
    await store.record(send(T0 - 1, { sessionId: 'before', usage: { inputTokens: 99_999 } }))
    const answer = await store.query({ ...range, by: 'session' })
    expect(answer.by === 'session' && answer.sessions.map(row => [row.sessionId, row.requests, row.failures, row.inputTokens + row.outputTokens + row.cacheReadTokens])).toEqual([
      ['big', 2, 1, 5500],
      ['other', 1, 0, 1110],
      ['small', 1, 0, 1110],
    ])
    expect(answer.by === 'session' && answer.truncated).toBe(false)
    const narrow = await store.query({ ...range, by: 'session', project: 'D:/ws' })
    expect(narrow.by === 'session' && narrow.sessions.map(row => row.sessionId)).toEqual(['big', 'small'])
  })

  it('says when the session list was cut at its cap', async () => {
    const { store } = makeStore()
    for (let i = 0; i <= SESSION_ROWS_MAX; i++) await store.record(send(T0 + i, { sessionId: `s${i}` }))
    const answer = await store.query({ ...range, by: 'session' })
    expect(answer.by === 'session' && [answer.sessions.length, answer.truncated]).toEqual([SESSION_ROWS_MAX, true])
  })

  it('fills each listed session its title, project and type, leaving what is unknown absent', () => {
    const zero = { requests: 1, failures: 0, inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    const filled = withSessionFacts(
      { by: 'session', sessions: [{ sessionId: 'a', ...zero }, { sessionId: 'b', ...zero }, { sessionId: 'c', ...zero }], truncated: false },
      new Map([
        ['a', { title: 'Fix the login page', project: 'D:/ws', type: 'code' }],
        ['b', { type: 'chat' }],
      ]),
    )
    expect(filled.by === 'session' && filled.sessions.map(row => [row.sessionId, row.title, row.project, row.type])).toEqual([
      ['a', 'Fix the login page', 'D:/ws', 'code'],
      ['b', undefined, undefined, 'chat'],
      ['c', undefined, undefined, undefined],
    ])
    expect(filled.by === 'session' && ['title', 'project', 'type'].some(key => key in filled.sessions[2]!)).toBe(false)
    expect(filled.by === 'session' && filled.sessions[0]!.inputTokens).toBe(1)
  })

  it('buckets file work by hour, and by day in the asked time zone', async () => {
    const { store } = await seeded()
    const hours = await store.query({ ...range, by: 'file_hour' })
    expect(hours.by === 'file_hour' && hours.buckets.map(b => [b.start, b.reads, b.added])).toEqual([
      [T0, 4, 5],
      [T0 + HOUR_MS, 1, 30],
    ])
    const days = await store.query({ ...range, by: 'file_day', tzOffsetMinutes: -10 * 60 })
    // 09:00 UTC is 23:00 the day before at UTC-10; 10:00 UTC is the next day there.
    expect(days.by === 'file_day' && days.buckets.map(b => [b.start, b.reads])).toEqual([
      [Date.UTC(2026, 10, 22) + 10 * HOUR_MS, 4],
      [Date.UTC(2026, 10, 23) + 10 * HOUR_MS, 1],
    ])
  })

  it('ranks files by reads and by lines changed, one row per repository and path', async () => {
    const { store } = await seeded()
    const read = await store.query({ ...range, by: 'file_read' })
    expect(read.by === 'file_read' && read.files.map(f => [f.repo, f.path, f.reads, f.edits])).toEqual([
      ['D:/ws', 'src/a.ts', 3, 2],
      ['D:/ws', 'src/b.ts', 1, 0],
      [undefined, 'C:/Users/me/.config/x.json', 1, 0],
    ])
    const edit = await store.query({ ...range, by: 'file_edit' })
    expect(edit.by === 'file_edit' && edit.files.map(f => [f.path, f.edits, f.failedEdits, f.added, f.removed])).toEqual([
      ['lib/c.ts', 1, 0, 30, 0],
      ['src/a.ts', 2, 1, 5, 2],
    ])
    expect(read).toMatchObject({ truncated: false, total: { files: 3, reads: 5, readLines: 293 } })
    expect(edit).toMatchObject({ truncated: false, total: { files: 2, edits: 3, failedEdits: 1, added: 35, removed: 2 } })
  })

  it('counts files created and files read before their first applied change', async () => {
    const { store } = makeStore()
    const edit = { tool: 'Edit', op: 'edit', bytes: undefined, lines: undefined, added: 1, removed: 1 } as const
    await store.recordFileOps([
      op(T0, { path: 'after.ts', ...edit }),
      op(T0 + 1, { path: 'after.ts' }),
      op(T0, { path: 'before.ts' }),
      op(T0 + 1, { path: 'before.ts', ...edit }),
      op(T0, { path: 'made.ts', tool: 'Write', op: 'write', bytes: undefined, lines: undefined, added: 3, removed: 0, created: true }),
      op(T0 + 2, { path: 'made.ts', ...edit }),
      op(T0, { path: 'unread.ts', ...edit }),
      op(T0, { path: 'failed-read.ts', outcome: 'failed', failureKind: 'not_found' }),
      op(T0 + 1, { path: 'failed-read.ts', ...edit }),
      op(T0, { path: 'failed-edit.ts' }),
      op(T0 + 1, { path: 'failed-edit.ts', ...edit, outcome: 'failed', failureKind: 'no_match' }),
      op(T0, { path: 'failed-write.ts', tool: 'Write', op: 'write', bytes: undefined, lines: undefined, outcome: 'failed', failureKind: 'denied', created: true }),
    ])
    const answer = await store.query({ ...range, by: 'total' })
    expect(answer).toMatchObject({ total: { filesRead: 4, filesChanged: 7, filesCreated: 1, filesReadBeforeChange: 1 } })
    const none = await store.query({ from: T0 + HOUR_MS, to: T0 + 2 * HOUR_MS, by: 'total' })
    expect(none).toMatchObject({ total: { filesCreated: 0, filesReadBeforeChange: 0 } })
  })

  it('counts partial reads per file and keeps the largest applied whole-file read', async () => {
    const { store } = makeStore()
    await store.recordFileOps([
      op(T0, { path: 'big.ts', bytes: 1000 }),
      op(T0 + 1, { path: 'big.ts', bytes: 4000 }),
      op(T0 + 2, { path: 'big.ts', partial: true, bytes: 9000 }),
      op(T0 + 3, { path: 'big.ts', tool: 'Edit', op: 'edit', bytes: 12000, lines: undefined, added: 1, removed: 0 }),
      op(T0, { path: 'slices.ts', partial: true, bytes: 200 }),
      op(T0 + 1, { path: 'slices.ts', partial: true, bytes: 300 }),
      op(T0 + 2, { path: 'slices.ts', tool: 'Edit', op: 'edit', bytes: undefined, lines: undefined, added: 1, removed: 0 }),
    ])
    const read = await store.query({ ...range, by: 'file_read' })
    expect(read.by === 'file_read' && read.files.map(f => [f.path, f.reads, f.partialReads, f.maxReadBytes])).toEqual([
      ['big.ts', 3, 1, 4000],
      ['slices.ts', 2, 2, 0],
    ])
    const edited = await store.query({ ...range, by: 'file_edit' })
    expect(edited.by === 'file_edit' && edited.files.map(f => [f.path, f.partialReads, f.maxReadBytes]).sort()).toEqual([
      ['big.ts', 1, 4000],
      ['slices.ts', 2, 0],
    ])
  })

  it('lists whole-file reads repeated in one session with the bytes read again', async () => {
    const { store } = await seeded()
    const answer = await store.query({ ...range, by: 'reread' })
    expect(answer).toEqual({
      by: 'reread',
      rereads: [{ sessionId: 's1', repo: 'D:/ws', path: 'src/a.ts', reads: 2, readBytes: 2000, extraBytes: 1000 }],
    })
  })

  it('sums each person\u2019s use by local day and model, cancelled and unanswered requests told apart', async () => {
    const { store } = await seeded()
    const day = Math.floor(T0 / 86_400_000) * 86_400_000
    const shared = (at: number, extra: Partial<RequestLogRow> = {}) => store.record(send(at, { person: 'ada', costMicros: 40, source: 'shared', ...extra }))
    await shared(day + 1_000)
    await shared(day + 2_000, { outcome: 'aborted' })
    await shared(day + 3_000, { model: 'n' })
    await shared(day + 2_500, { model: 'n', outcome: 'failed', usage: {}, costMicros: 0 })
    // Failed after it had used something.
    await shared(day + 2_600, { model: 'n', outcome: 'failed' })
    // One hour east of UTC this is already the next day.
    await shared(day + 23.5 * 3_600_000)
    const answer = await store.query({ from: day, to: day + 86_400_000, by: 'person_day', tzOffsetMinutes: 60 })
    expect(answer.by === 'person_day' && answer.days.map(row => [row.person, row.start - day, row.model, row.requests, row.aborted, row.unanswered, row.lastMs - day, row.costMicros])).toEqual([
      ['ada', 23 * 3_600_000, 'm', 1, 0, 0, 23.5 * 3_600_000, 40],
      ['ada', -3_600_000, 'm', 2, 1, 0, 2_000, 80],
      ['ada', -3_600_000, 'n', 3, 0, 1, 3_000, 80],
    ])
  })

  it('caps a ranking at its row limit and says more exist', async () => {
    const { store } = makeStore()
    await store.recordFileOps(Array.from({ length: FILE_ROWS_MAX + 5 }, (_, i) => op(T0 + i, { path: `f${i}.ts` })))
    const answer = await store.query({ ...range, by: 'file_read' })
    expect(answer.by === 'file_read' && answer.files).toHaveLength(FILE_ROWS_MAX)
    expect(answer).toMatchObject({ truncated: true, total: { files: FILE_ROWS_MAX + 5, reads: FILE_ROWS_MAX + 5 } })
  })

  it('keeps the prices a person\u2019s use of one model was counted at apart, and names each', async () => {
    const { store } = makeStore()
    const shared = (at: number, rate?: string) => store.record(send(T0 + at, { person: 'ada', costMicros: 40, source: 'shared', ...(rate ? { rate } : {}) }))
    for (const [at, rate] of [[1, '4 15 0.4 5 272000'], [2, '2 10 0.2 2.5 0'], [3, '4 15 0.4 5 272000'], [4]] as const) await shared(at, rate)
    const answer = await store.query({ ...range, by: 'person_day' })
    expect(answer.by === 'person_day' && answer.days.map(row => [row.rate, row.requests, row.costMicros])).toEqual([
      [undefined, 1, 40], ['2 10 0.2 2.5 0', 1, 40], ['4 15 0.4 5 272000', 2, 80],
    ])
  })

  it('sums what each person models are shared with cost, and leaves this person\u2019s own requests out', async () => {
    const { store } = await seeded()
    await store.record(send(T0 + 1, { person: 'ada', costMicros: 40, source: 'shared' }))
    await store.record(send(T0 + 2, { person: 'bob', costMicros: 90, source: 'shared' }))
    await store.record(send(T0 + 3, { person: 'ada', costMicros: 60, source: 'shared' }))
    const answer = await store.query({ ...range, by: 'person' })
    expect(answer.by === 'person' && answer.people.map(p => [p.person, p.costMicros, p.inputTokens])).toEqual([
      ['ada', 100, 200], ['bob', 90, 100],
    ])
  })

  it('says when a project or purpose list was cut at its cap, and not when it fits', async () => {
    const { store } = makeStore()
    for (let i = 0; i <= Math.max(PROJECT_ROWS_MAX, PURPOSE_ROWS_MAX); i++) {
      await store.record(send(T0 + i, { project: `D:/p${i}`, purpose: `p${i}` }))
    }
    const projects = await store.query({ ...range, by: 'project' })
    expect(projects.by === 'project' && [projects.projects.length, projects.truncated]).toEqual([PROJECT_ROWS_MAX, true])
    const purposes = await store.query({ ...range, by: 'purpose' })
    expect(purposes.by === 'purpose' && [purposes.purposes.length, purposes.truncated]).toEqual([PURPOSE_ROWS_MAX, true])
    const narrow = await store.query({ ...range, by: 'project', project: 'D:/p0' })
    expect(narrow.by === 'project' && [narrow.projects.length, narrow.truncated]).toEqual([1, false])
  })

  it('walks file rows by time, or by project when narrowed, never by the file index', async () => {
    const { db, store, queries } = await seeded()
    for (const project of [undefined, 'D:/ws']) {
      for (const by of ['total', 'project', 'file_hour', 'file_read', 'file_edit', 'file_type', 'reread'] as const) {
        queries.length = 0
        await store.query({ ...range, by, ...(project ? { project } : {}) })
        const fileReads = queries.filter(q => q.sql.includes('FROM file_ops'))
        expect(fileReads.length).toBeGreaterThan(0)
        if (by === 'total') expect(fileReads).toHaveLength(1)
        // The page and its totals come from the one scan.
        if (by === 'file_read' || by === 'file_edit' || by === 'file_type') expect(fileReads.map(q => q.sql.split('FROM file_ops').length - 1)).toEqual([1])
        for (const q of fileReads) {
          const plan = db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all(...q.params) as Array<{ detail: string }>
          const details = plan.map(row => row.detail).filter(detail => /file_ops/.test(detail))
          expect(details).toHaveLength(1)
          expect(details.join('\n')).toContain(project ? 'file_ops_project' : 'file_ops_at')
          expect(details.join('\n')).not.toContain('file_ops_file')
        }
      }
    }
  })

  it('refuses a router narrowing on a grouping that reads file rows', async () => {
    const { store } = makeStore()
    await expect(store.query({ ...range, by: 'file_read', router: 'r' })).rejects.toBeInstanceOf(RequestLogQueryError)
  })
})

type FileModel = FileSums & { repo?: string; path: string }

/** 130 files under three extensions (one upper-cased), none, and dot names; reads, lines and edits repeat so ties are common. */
function rankingFixture(): FileOpRow[] {
  const ops: FileOpRow[] = []
  const edit = { tool: 'Edit', op: 'edit', bytes: undefined, lines: undefined } as const
  const shapes = [(i: number) => `src/m${i}.TS`, (i: number) => `lib/m${i}.py`, (i: number) => `bin/m${i}`, (i: number) => `cfg/.rc${i}`, (i: number) => `C:\\x\\n${i}.Json`]
  for (let i = 0; i < 130; i++) {
    const path = shapes[i % shapes.length]!(i)
    const repo = i % 5 === 4 ? undefined : i % 2 === 0 ? 'D:/ws' : 'D:/ws2'
    const at = T0 + i * 1000
    for (let r = 0; r < 1 + (i % 4); r++) ops.push(op(at + r, { repo, path, lines: (i % 10) * 10, bytes: (i % 10) * 250 }))
    if (i % 5 === 0) ops.push(op(at + 10, { repo, path, outcome: 'failed', failureKind: 'not_found', lines: 99, bytes: 999 }))
    if (i % 2 === 0) ops.push(op(at + 20, { repo, path, ...edit, added: i % 6, removed: 1 }))
    if (i % 4 === 0) ops.push(op(at + 30, { repo, path, ...edit, op: 'write', outcome: 'failed', failureKind: 'denied', added: 7, removed: 7 }))
    if (i % 12 === 0) ops.push(op(at + 40, { repo, path, ...edit, added: 2, removed: 0 }))
  }
  return ops
}

/** The per-file sums of the fixture, computed apart from SQL. */
function fileModels(ops: FileOpRow[]): FileModel[] {
  const byKey = new Map<string, FileModel>()
  for (const o of ops) {
    const key = `${o.repo ?? ''}\u0000${o.path}`
    const m = byKey.get(key) ?? { ...(o.repo !== undefined ? { repo: o.repo } : {}), path: o.path, reads: 0, readBytes: 0, readLines: 0, edits: 0, failedEdits: 0, added: 0, removed: 0 }
    byKey.set(key, m)
    const ok = o.outcome === 'ok'
    if (o.op === 'read') {
      m.reads++
      if (ok) (m.readBytes += o.bytes ?? 0), (m.readLines += o.lines ?? 0)
    } else {
      m.edits++
      if (!ok) m.failedEdits++
      else (m.added += o.added ?? 0), (m.removed += o.removed ?? 0)
    }
  }
  return [...byKey.values()]
}

const changedOf = (m: FileSums) => m.added + m.removed
const byText = (a: string | undefined, b: string | undefined) => (a === b ? 0 : a === undefined ? -1 : b === undefined ? 1 : a < b ? -1 : 1)
const ranked = <T,>(rows: T[], keys: Array<(row: T) => number>, names: (a: T, b: T) => number) =>
  [...rows].sort((a, b) => {
    for (const key of keys) if (key(b) !== key(a)) return key(b) - key(a)
    return names(a, b)
  })
const byFile = (a: FileModel, b: FileModel) => byText(a.repo, b.repo) || byText(a.path, b.path)
const extOf = (path: string) => {
  const name = path.replace(/\\/g, '/').split('/').pop()!
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}
const sumAll = (rows: FileSums[]) =>
  rows.reduce((t, m) => ({ reads: t.reads + m.reads, readBytes: t.readBytes + m.readBytes, readLines: t.readLines + m.readLines, edits: t.edits + m.edits, failedEdits: t.failedEdits + m.failedEdits, added: t.added + m.added, removed: t.removed + m.removed }), { reads: 0, readBytes: 0, readLines: 0, edits: 0, failedEdits: 0, added: 0, removed: 0 })
const fileKey = (f: { repo?: string; path: string; reads: number; readLines: number; edits: number; added: number; removed: number }) => [f.repo, f.path, f.reads, f.readLines, f.edits, f.added, f.removed]

describe('usage log rankings', () => {
  async function ranking() {
    const world = makeStore()
    const ops = rankingFixture()
    await world.store.recordFileOps(ops)
    return { ...world, models: fileModels(ops) }
  }

  it('ranks the files read by read lines, 100 to a page, with the total of every file read', async () => {
    const { store, models } = await ranking()
    const read = models.filter(m => m.reads > 0)
    const expected = ranked(read, [m => m.readLines, m => m.reads, m => m.readBytes], byFile)
    const answer = await store.query({ ...range, by: 'file_read', order: 'readLines', limit: 100 })
    expect(answer.by === 'file_read' && answer.files.map(fileKey)).toEqual(expected.slice(0, 100).map(fileKey))
    expect(answer).toMatchObject({ truncated: true, total: { files: read.length, ...sumAll(read) } })
    const rest = await store.query({ ...range, by: 'file_read', order: 'readLines', limit: 100, offset: 100 })
    expect(rest.by === 'file_read' && [rest.files.length, rest.truncated]).toEqual([30, false])
  })

  it('ranks by reads then read bytes when no order is given', async () => {
    const { store, models } = await ranking()
    const expected = ranked(models.filter(m => m.reads > 0), [m => m.reads, m => m.readBytes], byFile)
    const answer = await store.query({ ...range, by: 'file_read' })
    expect(answer.by === 'file_read' && answer.files.map(fileKey)).toEqual(expected.slice(0, FILE_ROWS_MAX).map(fileKey))
    const edited = ranked(models.filter(m => m.edits > 0), [changedOf, m => m.edits], byFile)
    const edits = await store.query({ ...range, by: 'file_edit' })
    expect(edits.by === 'file_edit' && edits.files.map(fileKey)).toEqual(edited.slice(0, FILE_ROWS_MAX).map(fileKey))
    expect(edits).toMatchObject({ truncated: true, total: { files: edited.length, ...sumAll(edited) } })
  })

  it('keeps only files read exactly the asked number of times, failed reads counted, still in order', async () => {
    const { store, models, queries } = await ranking()
    const once = models.filter(m => m.reads === 1)
    expect(once.length).toBeGreaterThan(10)
    const answer = await store.query({ ...range, by: 'file_read', reads: 1, order: 'readLines', limit: 10 })
    expect(answer.by === 'file_read' && answer.files.map(fileKey)).toEqual(ranked(once, [m => m.readLines, m => m.reads, m => m.readBytes], byFile).slice(0, 10).map(fileKey))
    expect(answer).toMatchObject({ truncated: true, total: { files: once.length, reads: once.length } })
    queries.length = 0
    const none = await store.query({ ...range, by: 'file_read', reads: 0 })
    expect(none).toMatchObject({ files: [], truncated: false, total: { files: 0, reads: 0 } })
    // An empty first page is already the totals: one file scan, not two.
    expect(queries.filter(q => q.sql.includes('FROM file_ops'))).toHaveLength(1)
  })

  it('ranks files by writes with failed writes counted, and by lines added or removed', async () => {
    const { store, models } = await ranking()
    const edited = models.filter(m => m.edits > 0)
    const byEdits = await store.query({ ...range, by: 'file_edit', order: 'edits', limit: 100 })
    expect(byEdits.by === 'file_edit' && byEdits.files.map(fileKey)).toEqual(ranked(edited, [m => m.edits, changedOf], byFile).slice(0, 100).map(fileKey))
    expect(byEdits.by === 'file_edit' && byEdits.files[0]!.failedEdits).toBeGreaterThan(0)
    const byAdded = await store.query({ ...range, by: 'file_edit', order: 'added', limit: 20 })
    expect(byAdded.by === 'file_edit' && byAdded.files.map(fileKey)).toEqual(ranked(edited, [m => m.added, m => m.edits, changedOf], byFile).slice(0, 20).map(fileKey))
    const byChanged = await store.query({ ...range, by: 'file_edit', order: 'changed', limit: 100 })
    expect(byChanged.by === 'file_edit' && byChanged.files.map(fileKey)).toEqual(ranked(edited, [changedOf, m => m.edits], byFile).slice(0, 100).map(fileKey))
  })

  it('sums files by lower-cased extension, none for a bare or dot-led name, the types adding up to the total', async () => {
    const { store, models } = await ranking()
    const types = new Map<string, FileSums & { ext: string; files: number }>()
    for (const m of models) {
      const ext = extOf(m.path)
      const t = types.get(ext) ?? { ext, files: 0, ...sumAll([]) }
      types.set(ext, { ext, files: t.files + 1, ...sumAll([t, m]) })
    }
    const expected = ranked([...types.values()], [t => t.edits, t => t.files], (a, b) => byText(a.ext, b.ext))
    const answer = await store.query({ ...range, by: 'file_type', order: 'edits', limit: 10 })
    expect(answer).toEqual({ by: 'file_type', types: expected, truncated: false, total: { files: models.length, ...sumAll(models) } })
    expect(expected.map(t => t.ext).sort()).toEqual(['', '.json', '.py', '.ts'])
    const all = await store.query({ ...range, by: 'total' })
    expect(all).toMatchObject({ total: sumAll(models) })
    const first = await store.query({ ...range, by: 'file_type', limit: 1 })
    expect(first.by === 'file_type' && [first.types.map(t => t.ext), first.truncated]).toEqual([[ranked(expected, [t => t.reads, t => t.files], (a, b) => byText(a.ext, b.ext))[0]!.ext], true])
  })

  it('pages with offset exactly as a longer page lists the same rows', async () => {
    const { store } = await ranking()
    for (const by of ['file_read', 'file_edit'] as const) {
      const long = await store.query({ ...range, by, limit: 60 })
      const page = await store.query({ ...range, by, limit: 30, offset: 30 })
      expect('files' in page && page.files).toEqual('files' in long && long.files.slice(30, 60))
    }
  })

  it('carries the total of every file on a page past the last one, and zeros where no file is kept', async () => {
    const { store, models } = await ranking()
    const read = models.filter(m => m.reads > 0)
    const edited = models.filter(m => m.edits > 0)
    for (const [by, kept] of [['file_read', read], ['file_edit', edited], ['file_type', models]] as const) {
      const past = await store.query({ ...range, by, offset: 5_000 })
      expect(past).toEqual({ by, [by === 'file_type' ? 'types' : 'files']: [], truncated: false, total: { files: kept.length, ...sumAll(kept) } })
      const none = await store.query({ from: T0 - 2 * HOUR_MS, to: T0 - HOUR_MS, by })
      expect(none).toEqual({ by, [by === 'file_type' ? 'types' : 'files']: [], truncated: false, total: { files: 0, ...sumAll([]) } })
    }
  })

  it('refuses a ranking field out of range, naming what it takes', async () => {
    const { store } = makeStore()
    const bad: Array<[Record<string, unknown>, RegExp]> = [
      [{ by: 'file_read', limit: 0 }, /limit must be a whole number from 1 to 500/],
      [{ by: 'file_read', limit: 501 }, /limit must be a whole number from 1 to 500/],
      [{ by: 'file_read', limit: 1.5 }, /limit must be a whole number/],
      [{ by: 'file_read', order: 'nope' }, /order of by file_read must be one of reads, readLines, readBytes/],
      [{ by: 'file_edit', order: 'reads' }, /order of by file_edit must be one of changed, edits, added, removed/],
      [{ by: 'file_read', reads: -1 }, /reads must be a whole number, 0 or more/],
      [{ by: 'file_read', offset: -1 }, /offset must be a whole number, 0 or more/],
      [{ by: 'file_read', offset: 9_600, limit: 500 }, /offset \+ limit must be at most 10000/],
      [{ by: 'file_edit', reads: 1 }, /reads applies to by file_read only/],
      [{ by: 'hour', limit: 10 }, /apply to by file_read, file_edit, file_type only/],
      [{ by: 'file_read', offset: 9_960 }, /offset \+ limit must be at most 10000 \(limit counts as 50 when absent\)/],
    ]
    for (const [fields, message] of bad) {
      expect(() => readUsageQuery({ ...range, ...fields }, { all: true })).toThrow(message)
      await expect(store.query({ ...range, ...fields } as never)).rejects.toThrow(message)
      await expect(store.query({ ...range, ...fields } as never)).rejects.toBeInstanceOf(RequestLogQueryError)
    }
    expect(() => readUsageQuery({ ...range, by: 'constructor', limit: 5 }, { all: true })).toThrow(/by must be one of/)
    await expect(store.query({ ...range, by: 'constructor', limit: 5 } as never)).rejects.toThrow(/apply to by file_read, file_edit, file_type only/)
    expect(readUsageQuery({ ...range, by: 'file_read', order: 'readLines', limit: 500, offset: 9_500, reads: 0 }, { all: true })).toEqual({
      ...range,
      by: 'file_read',
      order: 'readLines',
      limit: 500,
      offset: 9_500,
      reads: 0,
    })
  })
})

describe('$.usage grants', () => {
  const router = { providerId: 'mod.sr.route', router: true }

  it('grants a router its own requests, an app marked to read all usage everything, and nothing to others', () => {
    expect(usageGrantOf(router, false)).toEqual({ router: 'mod.sr.route' })
    expect(usageGrantOf(undefined, true)).toEqual({ all: true })
    expect(usageGrantOf(router, true)).toEqual({ all: true })
    expect(usageGrantOf({ providerId: 'mod.x.direct', router: false }, false)).toBeNull()
    expect(usageGrantOf(undefined, false)).toBeNull()
    expect(refuseUsageCall('query', null)).toMatch(/open to a router's settings app/)
    expect(refuseUsageCall('drop', { all: true })).toMatch(/offers query/)
    expect(refuseUsageCall('query', { router: 'r' })).toBeNull()
  })

  it('reads every grouping without a path for a router, its own router forced, and no project', () => {
    const grant = { router: 'mod.sr.route' }
    expect(readUsageQuery({ from: 0, to: 1, by: 'switch', router: 'someone-else' }, grant)).toEqual({ from: 0, to: 1, by: 'switch', router: 'mod.sr.route' })
    for (const by of ['total', 'project', 'purpose', 'session', 'file_hour', 'file_day', 'file_read', 'file_edit', 'file_type', 'reread']) {
      expect(() => readUsageQuery({ from: 0, to: 1, by }, grant)).toThrow(expect.objectContaining({ name: 'NotAllowedError' }))
    }
    expect(() => readUsageQuery({ from: 0, to: 1, by: 'hour', project: 'D:/ws' }, grant)).toThrow(expect.objectContaining({ name: 'NotAllowedError' }))
  })

  it('reads every grouping, with a project, for an app marked to read all usage, across all routers', () => {
    for (const by of USAGE_ALL_BY) {
      expect(readUsageQuery({ from: 0, to: 1, by, project: 'D:/ws', router: 'r' }, { all: true })).toEqual({ from: 0, to: 1, by, project: 'D:/ws' })
    }
    for (const by of ['person', 'person_day']) expect(() => readUsageQuery({ from: 0, to: 1, by }, { all: true })).toThrow(TypeError)
    expect(() => readUsageQuery({ from: 0, to: 1, by: 'everything' }, { all: true })).toThrow(TypeError)
    expect(() => readUsageQuery({ from: 0, to: 1, by: 'hour', project: '' }, { all: true })).toThrow(TypeError)
  })

  it('fails as unavailable when the log answers nothing', async () => {
    await expect(serveUsageCall({ all: true }, 'query', [{ from: 0, to: 1, by: 'total' }], async () => undefined)).rejects.toMatchObject({ name: 'NotSupportedError' })
    await expect(serveUsageCall(null, 'query', [{ from: 0, to: 1, by: 'total' }], async () => undefined)).rejects.toMatchObject({ name: 'NotAllowedError' })
  })
})

describe('the median speeds of the log', () => {
  const timed = (at: number, firstContentMs: number, extra: Partial<RequestLogRow> = {}) =>
    send(T0 + at, { firstContentMs, durationMs: firstContentMs + 1000, usage: { outputTokens: 130 }, ...extra })

  it('takes the middle send of each model, and counts a router\u2019s sends for its row too', async () => {
    const { store } = makeStore()
    for (let i = 0; i < 20; i++) await store.record(timed(i, i < 12 ? 1420 : 9000, { router: { provider: 'r', row: 'free' } }))
    const speed = { firstTokenMs: 1450, tokensPerSecond: 133 }
    expect(await store.speeds(T0, T0 + HOUR_MS)).toEqual({ 'p\nm': speed, 'r\nfree': speed })
  })

  it('says nothing of a model with too few sends, nor a rate where too few could be timed', async () => {
    const { store } = makeStore()
    for (let i = 0; i < 19; i++) await store.record(timed(i, 500, { model: 'few' }))
    for (let i = 0; i < 20; i++) await store.record(timed(i, 500, { model: 'burst', durationMs: 550 }))
    await store.record(timed(30, 500, { model: 'few', outcome: 'failed', failureKind: 'timeout' }))
    expect(await store.speeds(T0, T0 + HOUR_MS)).toEqual({ 'p\nburst': { firstTokenMs: 550 } })
  })
})

describe('the speeds of a shared provider', () => {
  it('are the sharer\u2019s, in place of this computer\u2019s own, until the provider is gone', async () => {
    resetModelSpeedsForTests()
    const { db, store } = makeStore()
    const now = T0 + HOUR_MS
    for (let i = 0; i < 20; i++) await store.record(send(T0 + i, { firstContentMs: 400, provider: 'shared.x', model: 'row' }))
    putSharedModelSpeeds('shared.x', {})
    expect(await store.speeds(T0, now)).toHaveProperty(['shared.x\nrow'])
    expect(modelSpeedOf('shared.x', 'row')).toBeUndefined()
    putSharedModelSpeeds('shared.x', { row: { firstTokenMs: 900 } })
    expect(modelSpeedState()).toEqual({ 'shared.x\nrow': { firstTokenMs: 900 } })
    putSharedModelSpeeds('shared.x', null)
    expect(modelSpeedState()).toEqual({})
    db.close()
  })
})
