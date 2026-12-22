/**
 * Contract: the runtime's store of client UI state (F-43), one host SQLite file with one row per
 * (client key, scope, key). `write` only queues; queued writes reach the file together after
 * `flushDelayMs`, or at once through `flush`. `read` answers from the file with the queued writes
 * laid over it, so a read never sees an older value than the last write. A failed flush keeps its
 * writes queued (a newer write to the same row replaces them) and is tried again later.
 * Security: a client key is the hub's, never a client's own claim; this store does not check it.
 */
import { createBridgeRoute } from '../bridge/protocol/core'
import type { SqlValue } from '../bridge/protocol/sqlite'
import type { HostBridge } from '../runtimeHub/types'
import { isContendedSqliteError } from '../storage/SqliteSessionMetaStore'
import { userDataRoot } from '../../utils/conversationStoragePaths'
import { dirnameRuntimePath, joinRuntimePath } from '../../utils/runtimePaths'
import { serializeUiStateValue, type UiStateEntry, type UiStateValue, type UiStateWrite } from './uiStateProtocol'

export const UI_STATE_FILE_NAME = 'ui_state.sqlite'
export const UI_STATE_FLUSH_DELAY_MS = 1000
const LOCK_RETRIES = 3
const LOCK_BACKOFF_MS = 50
const MAX_READ_ROWS = 10_000

/** `~/.velloc/ui_state.sqlite`. */
export function uiStateDbPath(homeDir: string): string {
  return joinRuntimePath(userDataRoot(homeDir), UI_STATE_FILE_NAME)
}

const CREATE_TABLE_SQL =
  'CREATE TABLE IF NOT EXISTS ui_state (' +
  'client_key TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, ' +
  'value TEXT NOT NULL, updated_at INTEGER NOT NULL, ' +
  'PRIMARY KEY (client_key, scope, key)) WITHOUT ROWID'
// The host's SQLite has no `ON CONFLICT DO UPDATE` (SQLITE_OMIT_UPSERT). Every column is written, so
// replacing the row loses nothing.
const UPSERT_SQL =
  'INSERT OR REPLACE INTO ui_state (client_key, scope, key, value, updated_at) VALUES (?, ?, ?, ?, ?)'
const DELETE_SQL = 'DELETE FROM ui_state WHERE client_key = ? AND scope = ? AND key = ?'
const SELECT_CLIENT_SQL = 'SELECT scope, key, value FROM ui_state WHERE client_key = ?'
const SELECT_SCOPE_SQL = 'SELECT scope, key, value FROM ui_state WHERE client_key = ? AND scope = ?'

export type UiStateReadFilter = {
  /** Only these keys; every key when absent. */
  keys?: readonly string[]
  /** Only this scope; every scope when absent. */
  scope?: string
}

export type UiStateStoreOptions = {
  /** The host bridge now; null while there is none. Read per call. */
  host: () => HostBridge | null
  /** Where the file lives; may reject while the host cannot name a home. */
  dbPath: () => Promise<string>
  now?: () => number
  flushDelayMs?: number
}

type Queued = { clientKey: string; scope: string; key: string; text: string | null; at: number }

type SqlResponse = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }

const rowId = (clientKey: string, scope: string, key: string): string => `${clientKey}\u0000${scope}\u0000${key}`

export class UiStateStore {
  private readonly queue = new Map<string, Queued>()
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The flush in progress; the next one waits for it. */
  private flushing: Promise<void> = Promise.resolve()
  private schema: Promise<string> | undefined
  private disposed = false

  constructor(private readonly options: UiStateStoreOptions) {}

  /** Queue `writes` for `clientKey`. A write whose value cannot be stored is dropped. */
  write(clientKey: string, writes: readonly UiStateWrite[]): void {
    if (this.disposed) return
    const at = (this.options.now ?? Date.now)()
    for (const write of writes) {
      const text = write.value === null ? null : serializeUiStateValue(write.value)
      if (write.value !== null && text === null) continue
      this.queue.set(rowId(clientKey, write.scope, write.key), {
        clientKey,
        scope: write.scope,
        key: write.key,
        text,
        at,
      })
    }
    this.arm()
  }

  async read(clientKey: string, filter: UiStateReadFilter = {}): Promise<UiStateEntry[]> {
    const keys = filter.keys ? new Set(filter.keys) : null
    const wanted = (scope: string, key: string) =>
      (filter.scope === undefined || filter.scope === scope) && (keys === null || keys.has(key))
    const rows = new Map<string, UiStateEntry>()
    const path = await this.ready()
    const response = await this.sqlite('query', {
      path,
      mode: 'ro',
      sql: filter.scope === undefined ? SELECT_CLIENT_SQL : SELECT_SCOPE_SQL,
      params: filter.scope === undefined ? [clientKey] : [clientKey, filter.scope],
      maxRows: MAX_READ_ROWS,
    })
    for (const row of (response as { rows: SqlValue[][] }).rows) {
      const [scope, key, text] = row
      if (typeof scope !== 'string' || typeof key !== 'string' || typeof text !== 'string') continue
      if (!wanted(scope, key)) continue
      const value = parseValue(text)
      if (value !== undefined) rows.set(rowId(clientKey, scope, key), { scope, key, value })
    }
    for (const [id, queued] of this.queue) {
      if (queued.clientKey !== clientKey || !wanted(queued.scope, queued.key)) continue
      const value = queued.text === null ? undefined : parseValue(queued.text)
      if (value === undefined) rows.delete(id)
      else rows.set(id, { scope: queued.scope, key: queued.key, value })
    }
    return [...rows.values()]
  }

  /** Write every queued row now. Rejects when the file cannot be written; the rows stay queued. */
  flush(): Promise<void> {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    const run = this.flushing.catch(() => {}).then(() => this.writeQueued())
    this.flushing = run
    return run
  }

  /** Stop the timer; queued rows are written only by a `flush` called before this. */
  dispose(): void {
    this.disposed = true
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }

  private arm(): void {
    if (this.timer !== undefined || this.queue.size === 0 || this.disposed) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.flush().catch(() => this.arm())
    }, this.options.flushDelayMs ?? UI_STATE_FLUSH_DELAY_MS)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  private async writeQueued(): Promise<void> {
    if (this.queue.size === 0) return
    const taken = [...this.queue.entries()]
    this.queue.clear()
    try {
      const path = await this.ready()
      await this.sqlite('batch', {
        path,
        mode: 'rw',
        atomic: true,
        statements: taken.map(([, row]) =>
          row.text === null
            ? { sql: DELETE_SQL, params: [row.clientKey, row.scope, row.key] }
            : { sql: UPSERT_SQL, params: [row.clientKey, row.scope, row.key, row.text, row.at] },
        ),
      })
    } catch (error) {
      // Put back what no newer write replaced, so the next flush carries it.
      for (const [id, row] of taken) if (!this.queue.has(id)) this.queue.set(id, row)
      throw error
    }
  }

  /** The file's path once its table exists. A failed bring-up is tried again by the next call. */
  private ready(): Promise<string> {
    this.schema ??= (async () => {
      const path = await this.options.dbPath()
      await this.request(createBridgeRoute('fs', 'mkdir'), { path: dirnameRuntimePath(path) })
      await this.sqlite('batch', { path, mode: 'rwc', atomic: true, statements: [{ sql: CREATE_TABLE_SQL }] })
      return path
    })().catch(error => {
      this.schema = undefined
      throw error
    })
    return this.schema
  }

  private async sqlite(action: 'query' | 'batch', payload: Record<string, unknown>): Promise<unknown> {
    const route = createBridgeRoute('sqlite', action)
    let response = await this.request(route, payload)
    for (let attempt = 1; attempt <= LOCK_RETRIES && !response.ok && isContended(response.error); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, LOCK_BACKOFF_MS * attempt))
      response = await this.request(route, payload)
    }
    if (!response.ok) throw new Error(`${response.error.code}: ${response.error.message}`)
    return response.result
  }

  private async request(route: Parameters<HostBridge['request']>[0], payload: unknown): Promise<SqlResponse> {
    const host = this.options.host()
    if (!host) throw new Error('host_unavailable: the runtime has no host bridge right now')
    return (await host.request(route, payload)) as SqlResponse
  }
}

function isContended(error: { code: string; message: string }): boolean {
  return isContendedSqliteError(new Error(`${error.code}: ${error.message}`))
}

function parseValue(text: string): UiStateValue | undefined {
  try {
    const value = JSON.parse(text) as unknown
    return value === null ? undefined : (value as UiStateValue)
  } catch {
    return undefined
  }
}
