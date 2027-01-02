/**
 * Contract: the usage log's one writer (F-27). `recordRequest` and
 * `recordFileOps` return at once and never throw; what they were given is
 * written later, after everything recorded before it, one transaction at a
 * time. Something that cannot be written is dropped with one log line and
 * nothing else happens: no caller waits for, or learns of, its rows.
 *
 * A request, and a batch of file rows however large, each take one place in a
 * queue of at most `REQUEST_LOG_QUEUE_MAX`: while no bridge transport is
 * attached yet, while the file is being opened, and while an earlier entry is
 * being written. An entry that arrives at a full queue is dropped; the first
 * drop of a run of drops is logged with the count so far. When the file
 * cannot be opened the waiting entries are dropped with one line, and the
 * open is tried again no sooner than `REOPEN_AFTER_MS` later. A host port that
 * ended while the file was being opened is no fault of the file: the open is
 * tried again after each of `OPEN_RETRY_DELAYS_MS`, the entries still waiting;
 * after the last, only the entries that go through that bridge are dropped.
 *
 * A reader (`readRequestLog`) follows the host's current port and outlives its
 * replacement. Reads through one port, also ones that begin together, share one
 * open, so the tables are made or brought up to date once for all of them.
 *
 * The file is opened on first use. A file under its earlier name is renamed
 * before any open, its rollback journal first; when both names exist the
 * earlier file is left as it is. A rename that fails opens nothing.
 *
 * The row cap: when the writer first opens the file, and every
 * `ROW_RECHECK_MS` after, the rows of both tables are counted. Above
 * `ROW_CAP` the oldest `TRIM_SPAN_MS` of rows is deleted `TRIM_DELAY_MS`
 * later, and again after each further `TRIM_DELAY_MS` while the count stays
 * above. A delete waits its turn in the queue.
 */
import type { BrowserBridgeTransport } from '../../browser/bridge/browserBridgeProtocol'
import { createBridgeRoute } from '../../browser/bridge/browserBridgeProtocol'
import type { RuntimeConfig } from '../../runtime/interfaces/RuntimeConfig'
import { SqliteSessionMetaStore, type SessionFacts } from '../../browser/storage/SqliteSessionMetaStore'
import { getSessionMetaDbPath, projectsHome, userDataRoot } from '../../utils/conversationStoragePaths'
import { traceLine } from '../../utils/debugLog'
import { isFsTransportFailure } from '../../utils/fsTransportFailure'
import { lookUpHostHome } from '../../utils/resolveHomeDirViaBridge'
import { joinRuntimePath } from '../../utils/runtimePaths'
import { currentNames, type KeptName } from './displayNames'
import { DAY_MS } from './requestLogSchema'
import { RequestLogStore, type FileOpRow, type RequestLogRow } from './requestLogStore'
import { projectKeyOf } from './sessionProjects'

export const REQUEST_LOG_QUEUE_MAX = 256
export const REOPEN_AFTER_MS = 60_000
export const OPEN_RETRY_DELAYS_MS: readonly number[] = [250, 500, 1_000, 2_000]
/** How long a reader whose host port ended keeps asking for a live one, and how often. */
export const READ_PORT_WAIT_MS = 5_000
export const READ_PORT_RETRY_MS = 100

/** Rows of both tables together above which the oldest are deleted. */
export const ROW_CAP = 5_000_000
export const TRIM_DELAY_MS = 5 * 60_000
export const TRIM_SPAN_MS = 7 * DAY_MS
export const ROW_RECHECK_MS = DAY_MS

const LOG_FILE = 'usage.sqlite'
const EARLIER_LOG_FILE = 'requests.sqlite'

/** `<home>/.velloc/usage/usage.sqlite`. */
export function requestLogPath(homeDir: string): string {
  return joinRuntimePath(userDataRoot(homeDir), 'usage', LOG_FILE)
}

type CapStep = 'count' | 'trim'
/** A step the writer runs on its own, with no row: the row cap's, or the one-time project backfill. */
type OwnStep = CapStep | 'projects'

type Waiting =
  | { row: RequestLogRow; names: readonly KeptName[]; via?: BrowserBridgeTransport }
  | { names: readonly KeptName[]; via?: BrowserBridgeTransport }
  | { fileOps: readonly FileOpRow[]; via?: BrowserBridgeTransport }
  | { cap: OwnStep }

let attached: BrowserBridgeTransport | undefined
let config: RuntimeConfig | undefined
/** The transport the entry being written arrived on. */
let current: BrowserBridgeTransport | undefined
/** The transport the last written entry went through; a row-cap step, which
 *  names none, falls back to it when no bridge is attached. */
let lastWritten: BrowserBridgeTransport | undefined
let store: RequestLogStore | undefined
/** The home the open store's file is under. */
let storeHome: string | undefined
let closedUntil = 0
/** Opens in a row that a host port's end cut short. */
let cutOpens = 0
let queue: Waiting[] = []
let draining: Promise<void> | undefined
let dropped = 0
let dropRun = false
/** The host port that is current when asked; none between two. */
export type CurrentHostPort = () => BrowserBridgeTransport | null | undefined

/** A reader's own view of the file. */
let readers = new WeakMap<CurrentHostPort, RequestLogStore>()
/** The move of a file under its earlier name, shared by every open. */
let named: Promise<void> | undefined
let capTimer: ReturnType<typeof setTimeout> | undefined
let capStarted = false
let nextFsRequest = 0

function warn(text: string, error?: unknown): void {
  const detail = error === undefined ? '' : `: ${error instanceof Error ? error.message : String(error)}`
  traceLine(`[usage] request log: ${text}${detail}`, { level: 'warn' })
}

/** The bridge the log is written through until another is attached. A row
 *  recorded with its own transport is written through that one. */
export function attachRequestLogBridge(transport: BrowserBridgeTransport, runtimeConfig?: RuntimeConfig): void {
  attached = transport
  if (runtimeConfig) config = runtimeConfig
  if (queue.length > 0) drain()
}

function isAborted(error: unknown): boolean {
  return (error as { name?: unknown } | undefined)?.name === 'AbortError'
}

/** A failure `isFsTransportFailure` recognizes: the port ended, the file was not reached. */
function portEnded(what: string): Error {
  return new Error(`transport_disposed: ${what}`)
}

function pause(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** Rejects when no home is known, as a port's end when the host gave no answer. */
async function homeDir(transport: BrowserBridgeTransport): Promise<string> {
  // The runtime's own environment names the home when it has one; the host's
  // answer otherwise.
  const fromEnv = config?.getEnv('HOME') ?? config?.getEnv('USERPROFILE')
  if (fromEnv) return fromEnv
  const { home, answered } = await lookUpHostHome(transport)
  if (home) return home
  throw answered ? new Error('no home directory') : portEnded('the host did not answer for the home directory')
}

async function fsCall(
  transport: BrowserBridgeTransport,
  action: 'exists' | 'rename',
  payload: Record<string, string>,
): Promise<unknown> {
  nextFsRequest += 1
  const response = (await transport.request({
    id: `usagelog-fs-${nextFsRequest}`,
    route: createBridgeRoute('fs', action),
    payload,
  } as Parameters<BrowserBridgeTransport['request']>[0])) as
    | { ok: true; result: unknown }
    | { ok: false; error: { code: string; message: string } }
  if (!response.ok) throw new Error(`${response.error.code}: ${response.error.message}`)
  return response.result
}

async function moveEarlierFile(transport: BrowserBridgeTransport, home: string): Promise<void> {
  const file = requestLogPath(home)
  const earlier = joinRuntimePath(userDataRoot(home), 'usage', EARLIER_LOG_FILE)
  if ((await fsCall(transport, 'exists', { path: file })) === true) return
  if ((await fsCall(transport, 'exists', { path: earlier })) !== true) return
  // The journal first: it holds the rollback of an unfinished write, and the
  // engine looks for it beside the file under the file's own name.
  if ((await fsCall(transport, 'exists', { path: `${earlier}-journal` })) === true) {
    await fsCall(transport, 'rename', { oldPath: `${earlier}-journal`, newPath: `${file}-journal` })
  }
  await fsCall(transport, 'rename', { oldPath: earlier, newPath: file })
}

/** Resolves once the file is under its own name, or was never under another.
 *  A failed move is tried again by the next open. */
function fileNamed(transport: BrowserBridgeTransport, home: string): Promise<void> {
  named ??= moveEarlierFile(transport, home).catch(error => {
    named = undefined
    throw error
  })
  return named
}

async function openStore(transport: BrowserBridgeTransport): Promise<RequestLogStore> {
  if (store) return store
  const home = await homeDir(transport)
  await fileNamed(transport, home)
  const opened = new RequestLogStore({
    dbPath: requestLogPath(home),
    transport: () => current ?? attached ?? transport,
  })
  await opened.ensureSchema()
  store = opened
  storeHome = home
  if (!capStarted) {
    capStarted = true
    queue.push({ cap: 'projects' }, { cap: 'count' })
    drain()
  }
  return opened
}

/** The file could not be opened or reached for a reader. `code` is the bridge's or the
 *  engine's word for why, with no path in it; absent when there was none. */
export class RequestLogUnavailableError extends Error {
  readonly code: string | undefined
  constructor(cause: unknown) {
    const code = /^([A-Za-z_]+): /.exec(cause instanceof Error ? cause.message : '')?.[1]
    super(`the usage log could not be opened${code ? ` (${code})` : ''}`, { cause })
    this.name = 'RequestLogUnavailableError'
    this.code = code
  }
}

function livePort(port: CurrentHostPort): BrowserBridgeTransport {
  const transport = port()
  if (!transport) throw portEnded('no host port is attached')
  return transport
}

async function openReader(port: CurrentHostPort): Promise<RequestLogStore> {
  let reader = readers.get(port)
  if (!reader) {
    const via = livePort(port)
    const home = await homeDir(via)
    await fileNamed(via, home)
    // Reads that began together all get here; the first one's open serves them all.
    reader = readers.get(port)
    if (!reader) {
      reader = new RequestLogStore({ dbPath: requestLogPath(home), transport: () => livePort(port) })
      readers.set(port, reader)
    }
  }
  await reader.ensureSchema()
  return reader
}

/**
 * Contract: what `read` answers from the open log, each call on the file going
 * through the port that is current then. When a port ends under the open or under `read`, both
 * are done again from the start on the next one, for `READ_PORT_WAIT_MS` after
 * the first such failure; `read` must only read. Rejects with
 * `RequestLogUnavailableError` when the file cannot be opened or no port came
 * back, and with any other failure of `read` as it is. Pass the same `port` function each time: the open is
 * kept per function.
 */
export async function readRequestLog<T>(port: CurrentHostPort, read: (log: RequestLogStore) => Promise<T>): Promise<T> {
  let until: number | undefined
  for (;;) {
    let opened = false
    try {
      const log = await openReader(port)
      opened = true
      return await read(log)
    } catch (error) {
      until ??= Date.now() + READ_PORT_WAIT_MS
      const ended = isFsTransportFailure(error)
      if (!ended || Date.now() >= until) {
        if (opened && !ended) throw error
        warn('the file could not be reached for a read', error)
        throw new RequestLogUnavailableError(error)
      }
    }
    await pause(READ_PORT_RETRY_MS)
  }
}

function armCap(step: CapStep, delayMs: number): void {
  if (capTimer !== undefined) clearTimeout(capTimer)
  capTimer = setTimeout(() => {
    capTimer = undefined
    queue.push({ cap: step })
    drain()
  }, delayMs)
  // A pending check must not keep a process alive.
  ;(capTimer as { unref?: () => void }).unref?.()
}

/** Counts the rows, after deleting the oldest for `trim`, and arms the next step. */
async function capStep(opened: RequestLogStore, step: CapStep): Promise<void> {
  try {
    if (step === 'trim' && !(await opened.trimOldest(TRIM_SPAN_MS))) {
      armCap('count', ROW_RECHECK_MS)
      return
    }
    const over = (await opened.rowCount()) > ROW_CAP
    armCap(over ? 'trim' : 'count', over ? TRIM_DELAY_MS : ROW_RECHECK_MS)
  } catch (error) {
    warn('the row cap was not checked', error)
    armCap('count', ROW_RECHECK_MS)
  }
}

/** Fills the project of rows written before it was recorded, once per file,
 *  from the session metadata beside the transcripts. */
async function projectStep(opened: RequestLogStore, transport: BrowserBridgeTransport): Promise<void> {
  if (!storeHome) return
  const meta = new SqliteSessionMetaStore({ transport, dbPath: getSessionMetaDbPath(projectsHome(storeHome)) })
  try {
    await opened.backfillProjects(async () => {
      const keyed = new Map<string, string>()
      for (const [sessionId, root] of await meta.readProjectRoots()) {
        const key = projectKeyOf(root)
        if (key) keyed.set(sessionId, key)
      }
      return keyed
    })
  } catch (error) {
    warn('the projects of earlier rows were not filled', error)
  }
}

/** The title, project root and type of `sessionIds` from the session metadata
 *  beside the transcripts, keyed by session id, the project as the log keys
 *  it (`projectKeyOf`); an unknown session is left out. The home is resolved
 *  through `transport`, so a reader needs no write to have opened the log.
 *  Empty when there is no home or the metadata cannot be read. */
export async function readSessionFacts(sessionIds: readonly string[], transport: BrowserBridgeTransport): Promise<Map<string, SessionFacts>> {
  if (sessionIds.length === 0) return new Map()
  try {
    const home = storeHome ?? (await homeDir(transport))
    const facts = await new SqliteSessionMetaStore({ transport, dbPath: getSessionMetaDbPath(projectsHome(home)) }).readSessionFacts(sessionIds)
    // The project as the log keys it, so a row matches `by: 'project'` and the `project` filter.
    for (const [sessionId, fact] of facts) {
      const key = fact.project !== undefined ? projectKeyOf(fact.project) : undefined
      const { project: _root, ...rest } = fact
      facts.set(sessionId, key ? { ...rest, project: key } : rest)
    }
    return facts
  } catch (error) {
    warn('the session facts were not read', error)
    return new Map()
  }
}

/** Drops the waiting entries. A row-cap step among them comes again later. */
function dropWaiting(entries: Waiting[]): void {
  if (entries.some(entry => 'cap' in entry && entry.cap !== 'projects')) armCap('count', ROW_RECHECK_MS)
  queue = queue.filter(entry => !entries.includes(entry))
}

/** The transport an entry is written through; undefined while there is none. */
function transportOf(entry: Waiting): BrowserBridgeTransport | undefined {
  if ('cap' in entry) return attached ?? lastWritten
  return entry.via ?? attached
}

async function writeWaiting(): Promise<void> {
  for (;;) {
    const next = queue[0]
    const transport = next && transportOf(next)
    if (next && !transport && 'cap' in next && queue.length > 1) {
      // A row-cap step with no bridge must not hold back rows that name theirs.
      dropWaiting([next])
      continue
    }
    if (!next || !transport) return
    if (Date.now() < closedUntil) {
      dropWaiting(queue)
      return
    }
    let opened: RequestLogStore
    current = transport
    try {
      opened = await openStore(transport)
    } catch (error) {
      current = undefined
      if (isAborted(error)) {
        // The bridge the row came on was closed with its client; the file is not at fault.
        dropWaiting([next])
        warn('a row was dropped, its bridge is closed')
        if (attached === transport) attached = undefined
        if (lastWritten === transport) lastWritten = undefined
        continue
      }
      if (isFsTransportFailure(error)) {
        const delay = OPEN_RETRY_DELAYS_MS[cutOpens]
        if (delay !== undefined) {
          cutOpens += 1
          await pause(delay)
          continue
        }
        cutOpens = 0
        const lost = queue.filter(entry => transportOf(entry) === transport)
        warn(`the host connection ended while the file was opened, ${lost.length} row(s) dropped`, error)
        dropWaiting(lost)
        continue
      }
      cutOpens = 0
      closedUntil = Date.now() + REOPEN_AFTER_MS
      warn(`the file could not be opened, ${queue.length} row(s) dropped`, error)
      dropWaiting(queue)
      return
    }
    cutOpens = 0
    queue.shift()
    try {
      if ('row' in next) await opened.record(next.row, next.names)
      else if ('names' in next) await opened.keepNames(next.names)
      else if ('fileOps' in next) await opened.recordFileOps(next.fileOps)
      else if (next.cap === 'projects') await projectStep(opened, transport)
      else await capStep(opened, next.cap)
      lastWritten = transport
    } catch (error) {
      warn('a row was not written', error)
    } finally {
      current = undefined
    }
  }
}

function drain(): void {
  if (draining) return
  draining = writeWaiting()
    .catch(error => warn('the writer stopped', error))
    .finally(() => {
      draining = undefined
      const next = queue[0]
      if (next && transportOf(next) && Date.now() >= closedUntil) drain()
    })
}

function enqueue(entry: Waiting): void {
  try {
    if (Date.now() < closedUntil) return
    if (queue.length >= REQUEST_LOG_QUEUE_MAX) {
      dropped += 1
      if (!dropRun) {
        dropRun = true
        warn(`the queue is full, a row was dropped (${dropped} so far)`)
      }
      return
    }
    dropRun = false
    queue.push(entry)
    drain()
  } catch (error) {
    warn('a row was not queued', error)
  }
}

/** What the row's provider and model are called now; a row is never lost for its names. */
function namesOf(row: RequestLogRow): KeptName[] {
  try {
    return currentNames(row.provider, row.model)
  } catch (error) {
    warn('the names of a row were not found', error)
    return []
  }
}

/** Queues one send for writing. `via`: the bridge transport the request ran
 *  on, when the caller has it. */
export function recordRequest(row: RequestLogRow, via?: BrowserBridgeTransport): void {
  enqueue({ row, names: namesOf(row), ...(via ? { via } : {}) })
}

/** Queues names for keeping. `via` as for `recordRequest`. */
export function keepDisplayNames(names: readonly KeptName[], via?: BrowserBridgeTransport): void {
  if (names.length === 0) return
  enqueue({ names, ...(via ? { via } : {}) })
}

/** Queues file rows for writing in one transaction: all of them, or none.
 *  `via` as for `recordRequest`. */
export function recordFileOps(rows: readonly FileOpRow[], via?: BrowserBridgeTransport): void {
  if (rows.length === 0) return
  enqueue({ fileOps: [...rows], ...(via ? { via } : {}) })
}

/** Test hooks. */
export function requestLogQueueLength(): number {
  return queue.length
}

/** Opens the file as the writer's first entry would. */
export async function openRequestLogWriter(): Promise<void> {
  if (attached) await openStore(attached)
}

export async function requestLogIdle(): Promise<void> {
  while (draining) await draining
}

export function resetRequestLog(): void {
  attached = undefined
  config = undefined
  current = undefined
  lastWritten = undefined
  store = undefined
  storeHome = undefined
  closedUntil = 0
  cutOpens = 0
  queue = []
  dropped = 0
  dropRun = false
  readers = new WeakMap()
  named = undefined
  if (capTimer !== undefined) clearTimeout(capTimer)
  capTimer = undefined
  capStarted = false
}
