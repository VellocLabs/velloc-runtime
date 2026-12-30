/**
 * The session surface of the protocol (P-3). The hub owns ONE virtual `MessagePort` handed to
 * `PortMessageRouter`; requests become router messages, manager posts are classified onto topics and
 * published once. Wire shape: `evt.type` is the message `type`; `evt.payload` the message without
 * `type` (and `sessionId`).
 */
import type {
  AgentRuntimeWorkerInitPayload,
  AgentRuntimeWorkerSnapshot,
  AgentWorkerInboundMessage,
} from '../worker/workerProtocol'
import type { SessionCard } from '../worker/sharedWorkerProtocol'
import type { NexusAgentChangeSection, NexusSessionsSummaryPayload } from '../bridge/protocol/ui'
import {
  parseTopic,
  topic,
  wireError,
  type EvtForm,
  type Scope,
  type ScopeMode,
  type TopicId,
} from '../runtimeProtocol'
import { currentTemplateChannel } from '../../branding/updateChannels'
import { cliOfTypeInAnyChannel } from '../../prompting/templateCatalog'
import { buildEntryUrl } from './buildEntry'
import { scopeAllows, type CapabilityRegistry } from './CapabilityRegistry'
import { knownProjectRootOrRefuse } from './knownProjects'
import {
  computeRestartReadiness,
  UNREADABLE_WORK_INPUTS,
  type RestartWorkInputs,
} from './restartReadiness'
import type { TopicBroker } from './TopicBroker'
import { modRosterAttach, modRosterDetach } from '../../mods/modSlotRegistry'
import { turnBoard } from '../../sessions/turnBoard'
import { turnTopic } from '../../sessions/turnProtocol'
import { forgetComposerHint } from '../../composerHint/hintRun'
import { hintTopic } from '../../composerHint/hintProtocol'
import { sessionDetailEvent, sessionDetailSnapshot } from './sessionDetailProjection'
import type { ActionSpec, ConnectionInfo, HandlerRequest, TopicProvider } from './types'

// ---- opening a session -------------------------------------------------------------

/**
 * Security: `session.open` — the runtime builds the init payload. Anyone may name the template and
 * model; only `full` may override init fields; a new `projectRoot` is `full`, below `full` it must be
 * a known project, bound in the runtime's spelling (also for `session.updateSessionMetadata`).
 */
export type SessionOpenPayload = {
  sessionId: string
  templateType?: string
  selection?: { providerId: string; modelId: string; thinkingTier?: string }
  /** The id came from a client's persisted pointer and may name a deleted session. */
  restored?: boolean
  /** Re-run init on the live runtime (the folder re-bind; idle and empty sessions only). */
  reinit?: boolean
  /** A launch by the user: a new session starts as the last one of its type was set to start (F-9).
   *  `full` only: the last folder need not be one a narrower scope may bind; below it, ignored. */
  lastChoice?: boolean
  /** Bind this host folder: any folder at `full`, a known project below it. */
  projectRoot?: string
  /** `full` only: init fields the desktop supplies itself. Per-session keys are ignored here. */
  init?: Partial<AgentRuntimeWorkerInitPayload>
}

export const SESSION_OPEN_FULL_FIELDS = ['init'] as const

/** The host half of an init payload: everything but the per-session keys. */
export type HostEnvironment = Omit<
  AgentRuntimeWorkerInitPayload,
  'sessionId' | 'projectRoot' | 'restoredSessionId' | 'forceReinit' | 'traceId' | 'startFromLastChoice'
>

/** How long `retireForUpdate` waits for the UI-state write before ending the runtime anyway. */
const RETIRE_FLUSH_WAIT_MS = 2000

const PER_SESSION_INIT_KEYS = [
  'sessionId',
  'projectRoot',
  'restoredSessionId',
  'forceReinit',
  'traceId',
  'startFromLastChoice',
] as const

/**
 * Security: a `session.open` from a client below `full`. `full`-only fields are refused, a named
 * folder must be a known project (taken in the runtime's spelling), and the last choice of a type
 * is dropped: the folder it would bind need not be one this scope may name.
 */
export async function sessionOpenBelowFull(
  open: SessionOpenPayload,
  knownRoots: () => Promise<readonly string[]>,
): Promise<SessionOpenPayload> {
  const named = SESSION_OPEN_FULL_FIELDS.filter(field => open[field] !== undefined)
  if (named.length > 0) {
    throw wireError('forbidden_scope', `session.open: '${named.join("', '")}' need scope 'full'`)
  }
  const { lastChoice: _dropped, ...narrowed } = open
  if (narrowed.projectRoot === undefined) return narrowed
  return { ...narrowed, projectRoot: knownProjectRootOrRefuse(narrowed.projectRoot, await knownRoots(), 'session.open') }
}

/** The host half of an init payload: the payload minus its per-session keys. */
export function hostEnvironmentOf(payload: Partial<AgentRuntimeWorkerInitPayload>): HostEnvironment {
  const env: Record<string, unknown> = { ...payload }
  for (const key of PER_SESSION_INIT_KEYS) delete env[key]
  return env as HostEnvironment
}

function isSessionOpenPayload(value: unknown): value is SessionOpenPayload {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>
  if (typeof p.sessionId !== 'string' || p.sessionId === '') return false
  if (p.templateType !== undefined && typeof p.templateType !== 'string') return false
  if (p.projectRoot !== undefined && typeof p.projectRoot !== 'string') return false
  if (p.lastChoice !== undefined && typeof p.lastChoice !== 'boolean') return false
  if (p.init !== undefined && (!p.init || typeof p.init !== 'object')) return false
  if (p.selection !== undefined) {
    const sel = p.selection as Record<string, unknown> | null
    if (!sel || typeof sel.providerId !== 'string' || typeof sel.modelId !== 'string') return false
  }
  return true
}

// ---- what the manager provides ----------------------------------------------------

export type SessionSurfaceHost = {
  /** `PortMessageRouter.handle(port, {data})` — the manager's single inbound entry. */
  dispatch(port: MessagePort, data: unknown): void
  /** Add the port to a live session's fan-out set; false when the session is not live. */
  attachSessionPort(sessionId: string, port: MessagePort): boolean
  detachSessionPort(sessionId: string, port: MessagePort): void
  /** `session.subscribe {all:true}` semantics without the list reply. */
  subscribeSessionList(port: MessagePort): void
  unsubscribeSessionList(port: MessagePort): void
  getSessionSnapshot(sessionId: string): AgentRuntimeWorkerSnapshot | null
  /** The session's sub-agent file-change sections: the diff topic's snapshot. */
  getAgentChanges?(sessionId: string): NexusAgentChangeSection[]
  buildSessionInfoList(): SessionCard[]
  /** Whether that list holds every stored session yet. */
  isSessionListComplete?(): boolean | undefined
  /** The current `session.summary` payload, built now. */
  buildSessionSummary?(): NexusSessionsSummaryPayload
  /** The tool-detail sidecar (cache, then disk across candidate sessions), or null. */
  loadToolDetail(sessionId: string, toolCallId: string): Promise<unknown>
  /**
   * A session's PERSISTED transcript, read without creating a runtime — what
   * the shutdown read-only tab renders. A failed read comes back as `error`,
   * never as an empty list.
   */
  loadPersistedTranscript(
    sessionId: string,
  ): Promise<{ messages: unknown[]; error?: string }>
  /** Drain the worker-realm tracer ring and console ring (what `trace.flush` posts). */
  flushTrace(): { records: unknown; logEntries: unknown }
  /**
   * Open a session from a client's `session.open`: build the init payload and
   * run it through the manager's init path, with `port` as the requesting
   * port. Scope has been checked already. Rejects when there is nothing to
   * build from (no host environment published yet).
   */
  /** `panelId` is the opening client's panel — the window whose boot overlay
   *  this session's runtime build reports progress to. */
  openSession(port: MessagePort, payload: SessionOpenPayload, panelId: string | undefined): Promise<void>
  /**
   * The folders a connection with this session scope may name below `full`:
   * the workspace index and the folders of the sessions it may see
   * (`knownProjects.ts`).
   */
  knownProjectRoots(sessionScope: Scope['sessions']): Promise<readonly string[]>
  /** `runtime.publishHostEnvironment`: the desktop's host half of every init payload. */
  publishHostEnvironment(environment: HostEnvironment): void
  /**
   * `runtime.getRestartReadiness`: the worker-memory work sources (sessions'
   * phases and asks, live tasks, teammates, headless routine runs). A source
   * the manager cannot read comes back `null`, which counts as blocking.
   */
  getRestartReadinessInputs(): RestartWorkInputs
  /**
   * `runtime.retireForUpdate`: end this runtime so the next page load starts the staged build's.
   * Gives up the alive lock at once and ends the realm shortly after.
   */
  retireRuntime(): void
}

// ---- classification of manager → port messages onto topics ---------------------------

export type ClassifiedMessage = {
  topic: TopicId
  type: string
  form: EvtForm
  payload: Record<string, unknown>
}

const STREAM_TYPES = new Set(['worker.stream'])
const TRANSCRIPT_TYPES = new Set(['worker.messages'])
const DIFF_TYPES = new Set([
  'worker.agentChanges',
  'worker.turnDiffHistory',
  'worker.turnDiffDetail',
  'worker.sessionChangeFigures',
])
const SESSIONS_TYPES = new Set([
  'session.list',
  'session.updated',
  'session.removed',
  'session.forked',
  'session.summary',
])
const TASK_TYPES = new Set(['task.stopped', 'task.resumed', 'task.transcript', 'task.turnDiff'])
const DIAG_STREAM_TYPES = new Set(['trace.record', 'worker.log'])

/**
 * Where a manager message goes. `null` = not a topic event: a point-to-point
 * reply the legacy port protocol has (`toolDetail.ready`, `trace.snapshot`,
 * `worker.log.snapshot` — the protocol answers those requests from host
 * methods instead) or something unknown, which is dropped.
 */
export function classifyManagerMessage(data: unknown): ClassifiedMessage | null {
  if (!data || typeof data !== 'object') return null
  const message = data as Record<string, unknown>
  const type = message.type
  if (typeof type !== 'string') return null

  if (type.startsWith('worker.') && typeof message.sessionId === 'string') {
    const { type: _t, sessionId, ...payload } = message
    const kind = STREAM_TYPES.has(type)
      ? 'stream'
      : TRANSCRIPT_TYPES.has(type)
        ? 'transcript'
        : DIFF_TYPES.has(type)
          ? 'diff'
          : 'state'
    return { topic: topic.session(sessionId as string, kind), type, form: 'delta', payload }
  }
  // A session's status (phase / active tool / counters) is that session's, not
  // the list's: it rides `session/<id>/state`, read by whoever shows the session.
  if (type === 'session.currentState') {
    const sessionId = (message.payload as { sessionId?: unknown } | undefined)?.sessionId
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const { type: _t, ...payload } = message
    return { topic: topic.session(sessionId, 'state'), type, form: 'delta', payload }
  }
  const { type: _type, ...payload } = message
  if (SESSIONS_TYPES.has(type) || (type === 'worker.error' && typeof message.sessionId !== 'string')) {
    return { topic: topic.sessions(), type, form: 'delta', payload }
  }
  if (TASK_TYPES.has(type)) return { topic: topic.tasks(), type, form: 'delta', payload }
  if (DIAG_STREAM_TYPES.has(type)) return { topic: topic.diagTrace(), type, form: 'delta', payload }
  return null
}

// ---- the virtual port ----------------------------------------------------------------

/**
 * A `MessagePort` in shape only: the manager posts to it, nothing is ever
 * received on it. `postMessage` is the only method with behaviour.
 */
export function createRuntimeTopicPort(onMessage: (data: unknown) => void): MessagePort {
  const port = {
    postMessage: (data: unknown) => onMessage(data),
    start: () => {},
    close: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
    onmessage: null,
    onmessageerror: null,
  }
  return port as unknown as MessagePort
}

// ---- action tables -------------------------------------------------------------------

type WorkerAct = AgentWorkerInboundMessage['type'] extends infer T
  ? T extends `worker.${infer A}`
    ? A
    : never
  : never

/**
 * Every `worker.*` inbound message as a `session.<act>` action with its scope; `satisfies` makes a
 * missing row fail `tsc`. Excluded: `worker.init`, the host bridge's replies and events, and
 * `worker.hostTransportChanged`, which only the runtime itself sends.
 */
export const WORKER_ACTION_SCOPES = {
  // Push the user's agent settings onto every live session; refresh the host's
  // plugins. Manager-level: both ride on settings a manager may already write.
  applyRuntimeSettings: 'manager',
  reloadPlugins: 'manager',
  // Reload the session's mods whose module text changed: it loads code into
  // the session's workers, so full only (the same bar as `mods.reload`).
  reloadMods: 'full',
  submitMessage: 'control',
  interrupt: 'control',
  clearPendingMessage: 'control',
  removeInjectMessage: 'control',
  resolveToolUseConfirm: 'control',
  addPermissionRule: 'control',
  applyPermissionUpdate: 'control',
  clearPlanApproval: 'control',
  rejectPlanApproval: 'control',
  setModelSelection: 'control',
  setPermissionMode: 'control',
  setSkipDangerousMode: 'control',
  // Writes the user settings file, like `/autocompact` from the composer.
  setAutoCompactWindow: 'control',
  updateSessionMetadata: 'control',
  cancelAutoTitle: 'control',
  refreshModelCatalog: 'control',
  getMessages: 'observe',
  getMessagesSince: 'observe',
  getState: 'observe',
  getToolCallDetail: 'observe',
  getTurnDiffDetail: 'observe',
  getTurnDiffHistory: 'observe',
  getSkillBody: 'observe',
  getContextPanel: 'observe',
} as const satisfies Record<Exclude<WorkerAct, 'init' | 'bridgeResponse' | 'bridgeEvent' | 'hostTransportChanged'>, ScopeMode>

/** Manager-level session actions that are not `worker.*` messages. */
export const SESSION_MANAGER_ACTION_SCOPES = {
  open: 'control',
  list: 'observe',
  rename: 'control',
  // Writes one flag into the session's metadata, like `rename`.
  pin: 'control',
  // Takes a child out from under its parent: one metadata flag, like `pin` (F-36).
  detachLineage: 'control',
  // The person's archive / unarchive: stops the session, then one flag; its
  // clean runtime-made worktree is removed and comes back on unarchive, like
  // `delete`'s own cleanup. (F-36)
  archive: 'control',
  fork: 'control',
  delete: 'control',
  getToolDetail: 'observe',
  transcript: 'observe',
} as const satisfies Record<string, ScopeMode>

export const TASK_ACTION_SCOPES = {
  stop: 'control',
  resume: 'control',
  transcript: 'observe',
  recoverBackground: 'observe',
  // Reads a sub-agent's diff hunks, like the session's own getTurnDiffDetail.
  turnDiff: 'observe',
} as const satisfies Record<string, ScopeMode>

// ---- what a session-bound connection may see -------------------------------------------

/** Whether `conn` may see `sessionId` — the session-topic rule, read for one row. */
const sessionVisibleTo = (conn: ConnectionInfo, sessionId: unknown): boolean =>
  conn.scope.sessions === 'all' || (typeof sessionId === 'string' && conn.scope.sessions.includes(sessionId))

/** `rows` cut to the ones whose `key` names a session `conn` may see. */
const rowsVisibleTo = <T>(conn: ConnectionInfo, rows: readonly T[], key: keyof T & string): T[] =>
  rows.filter(row => sessionVisibleTo(conn, (row as Record<string, unknown>)[key]))

/**
 * Security: a CLI session (F-34) is a coding-agent CLI's terminal, which is
 * `full` scope, and its title is terminal output, so a connection below
 * `full` never sees one.
 */
const seesCliSessions = (conn: ConnectionInfo): boolean => conn.scope.mode === 'full'
const isCliSessionRow = (row: unknown): boolean =>
  cliOfTypeInAnyChannel((row as { templateType?: unknown } | null)?.templateType as string | undefined) !== undefined
const withoutCliRows = <T>(rows: readonly T[]): T[] => rows.filter(row => !isCliSessionRow(row))

/**
 * A `sessions` event with its CLI sessions removed: list rows by their type,
 * summary rows (which carry no type) and their sub-agent and skill rows by the
 * session they belong to. An update about one is withheld.
 */
function withoutCliSessions(type: string | undefined, payload: unknown, cliSessionIds: () => ReadonlySet<string>): unknown {
  const inner = innerOf(payload)
  switch (type) {
    case 'session.list':
      return Array.isArray(inner?.sessions)
        ? { ...(payload as object), payload: { ...inner, sessions: withoutCliRows(inner.sessions as unknown[]) } }
        : payload
    case 'session.summary': {
      const cli = cliSessionIds()
      const rows = (key: string, by: string) =>
        Array.isArray(inner?.[key])
          ? { [key]: (inner[key] as Record<string, unknown>[]).filter(row => !cli.has(row[by] as string)) }
          : {}
      return {
        ...(payload as object),
        payload: { ...inner, ...rows('sessions', 'sessionId'), ...rows('subAgents', 'spawnerSessionId'), ...rows('skills', 'spawnerSessionId') },
      }
    }
    case 'session.updated':
      return isCliSessionRow(inner?.session) ? undefined : payload
    default:
      return payload
  }
}

const innerOf = (payload: unknown): Record<string, unknown> | null => {
  const inner = (payload as { payload?: unknown } | null)?.payload
  return inner && typeof inner === 'object' ? (inner as Record<string, unknown>) : null
}

/**
 * A `sessions` topic event as ONE connection may see it. A connection with
 * every session gets it as published. One bound to a list of sessions gets a
 * list (`session.list`, `session.summary`) cut to those sessions, a
 * per-session event only when it names one of them, a manager-level
 * `worker.error` (no session) as is — and nothing else: an event shape this
 * table does not know is withheld (`undefined`), never passed through.
 */
export function sessionsEventFor(
  conn: ConnectionInfo,
  type: string | undefined,
  payload: unknown,
  cliSessionIds: () => ReadonlySet<string>,
): unknown {
  const visible = sessionsEventInScope(conn, type, payload)
  return visible === undefined || seesCliSessions(conn) ? visible : withoutCliSessions(type, visible, cliSessionIds)
}

function sessionsEventInScope(conn: ConnectionInfo, type: string | undefined, payload: unknown): unknown {
  if (conn.scope.sessions === 'all') return payload
  const inner = innerOf(payload)
  switch (type) {
    case 'session.list': {
      const sessions = Array.isArray(inner?.sessions) ? (inner.sessions as SessionCard[]) : []
      return { ...(payload as object), payload: { ...inner, sessions: rowsVisibleTo(conn, sessions, 'sessionId') } }
    }
    case 'session.summary': {
      const rows = (key: string, by: string) =>
        Array.isArray(inner?.[key]) ? { [key]: rowsVisibleTo(conn, inner[key] as Record<string, unknown>[], by) } : {}
      return {
        ...(payload as object),
        payload: { ...inner, ...rows('sessions', 'sessionId'), ...rows('subAgents', 'spawnerSessionId'), ...rows('skills', 'spawnerSessionId') },
      }
    }
    case 'session.updated':
      return sessionVisibleTo(conn, (inner?.session as { sessionId?: unknown } | undefined)?.sessionId) ? payload : undefined
    case 'session.removed':
      return sessionVisibleTo(conn, inner?.sessionId) ? payload : undefined
    case 'session.forked':
      // The requester's ack: it named the source, and may see the fork land.
      return sessionVisibleTo(conn, inner?.fromSessionId) ? payload : undefined
    case 'worker.error':
      return payload
    default:
      return undefined
  }
}

/** A `tasks` topic event as ONE connection may see it: every one names the task's session. */
export function tasksEventFor(conn: ConnectionInfo, payload: unknown): unknown {
  return sessionVisibleTo(conn, innerOf(payload)?.sessionId) ? payload : undefined
}

const textOrUndefined = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

/** The session a payload names; an empty string is no session. */
const sessionIdOf = (payload: unknown): string | undefined =>
  textOrUndefined((payload as { sessionId?: unknown } | null)?.sessionId)
/**
 * `session.fork` acts on `fromSessionId` — the only id its manager handler
 * reads — so that is the id judged against `scope.sessions`. Reading
 * `sessionId` first let a payload carrying both pass the check on a session
 * the connection may see and fork one it may not.
 */
const forkSourceOf = (payload: unknown): string | undefined =>
  textOrUndefined((payload as { fromSessionId?: unknown } | null)?.fromSessionId)
const hasSessionId = (payload: unknown): boolean => sessionIdOf(payload) !== undefined
const isObject = (payload: unknown): boolean => !!payload && typeof payload === 'object'

/**
 * The manager message for an authorized action. `type` is set LAST so a
 * payload smuggling its own `type` cannot change what the hub authorized.
 */
export function managerMessage(type: string, payload: unknown): Record<string, unknown> {
  const fields = isObject(payload) ? (payload as Record<string, unknown>) : {}
  const { type: _ignored, ...rest } = fields
  return { ...rest, type }
}

// ---- install ---------------------------------------------------------------------------

export type SessionSurface = {
  /** The virtual port the manager sees. */
  port: MessagePort
  /** Forget a session's topics (after `session.removed`). */
  dropSessionTopics(sessionId: string): void
  /** Submit to a session as its own `session.submitMessage` would. */
  submit(sessionId: string, payload: Record<string, unknown>): void
}

export function installSessionSurface(
  hub: {
    registry: CapabilityRegistry
    broker: TopicBroker
    readonly bootBuild?: string | null
    /** Every open connection (RuntimeHub's ConnectionHub). Absent = unreadable,
     *  so `getRestartReadiness` reports `other_clients`. */
    readonly connections?: { list(): readonly ConnectionInfo[] }
    /** Writes what must outlast the runtime before `retireForUpdate` ends it; never rejects. */
    flushBeforeRetire?(): Promise<void>
  },
  host: SessionSurfaceHost,
): SessionSurface {
  const { registry, broker } = hub

  const port = createRuntimeTopicPort(data => {
    const classified = classifyManagerMessage(data)
    if (!classified) return
    broker.publish(classified.topic, classified.payload, { type: classified.type, form: classified.form })
  })

  // ---- session topics: attach/detach the virtual port per session --------------------

  const attachedKinds = new Map<string, Set<string>>()
  // Per session, how many of its topics each connection holds: its first is
  // its attach to the session's roster, its last its detach (`session.attach`
  // / `session.detach` for the session's mods).
  const clientTopics = new Map<string, Map<string, number>>()
  const rosterSubscribed = (sessionId: string, conn: ConnectionInfo) => {
    let held = clientTopics.get(sessionId)
    if (!held) {
      held = new Map()
      clientTopics.set(sessionId, held)
    }
    const count = (held.get(conn.connectionId) ?? 0) + 1
    held.set(conn.connectionId, count)
    if (count === 1) modRosterAttach(sessionId, { clientId: conn.connectionId, surface: 'desktop' })
  }
  const rosterUnsubscribed = (sessionId: string, conn: ConnectionInfo) => {
    const held = clientTopics.get(sessionId)
    const count = held?.get(conn.connectionId)
    if (!held || count === undefined) return
    if (count > 1) {
      held.set(conn.connectionId, count - 1)
      return
    }
    held.delete(conn.connectionId)
    if (held.size === 0) clientTopics.delete(sessionId)
    modRosterDetach(sessionId, conn.connectionId)
  }
  const sessionTopicProvider: TopicProvider = {
    matches: id => parseTopic(id)?.family === 'session',
    authorize: (id, conn) => {
      const parsed = parseTopic(id)
      if (parsed?.family !== 'session') return false
      if (!(conn.scope.sessions === 'all' || conn.scope.sessions.includes(parsed.sessionId))) return false
      return seesCliSessions(conn) || !host.buildSessionInfoList().some(row => row.sessionId === parsed.sessionId && isCliSessionRow(row))
    },
    async *snapshot(id, conn) {
      const parsed = parseTopic(id)
      if (parsed?.family !== 'session') return
      if (conn.delegated && parsed.kind !== 'state') return
      if (parsed.kind === 'diff') {
        const agents = host.getAgentChanges?.(parsed.sessionId) ?? []
        if (agents.length > 0) yield { type: 'worker.agentChanges', payload: { payload: { agents } } }
        return
      }
      if (parsed.kind !== 'state') return
      const snapshot = host.getSessionSnapshot(parsed.sessionId)
      if (snapshot) yield { type: 'worker.state', payload: { payload: conn.delegated ? sessionDetailSnapshot(snapshot) : snapshot } }
    },
    project: (id, conn, evt) => (conn.delegated ? sessionDetailEvent(id, evt) : evt.payload),
    onSubscribe: (id, conn, first) => {
      const parsed = parseTopic(id)
      if (parsed?.family !== 'session') return
      rosterSubscribed(parsed.sessionId, conn)
      if (!first) return
      let kinds = attachedKinds.get(parsed.sessionId)
      if (!kinds) {
        kinds = new Set()
        attachedKinds.set(parsed.sessionId, kinds)
      }
      const wasEmpty = kinds.size === 0
      kinds.add(parsed.kind)
      if (wasEmpty) host.attachSessionPort(parsed.sessionId, port)
    },
    onUnsubscribe: (id, conn, last) => {
      const parsed = parseTopic(id)
      if (parsed?.family !== 'session') return
      rosterUnsubscribed(parsed.sessionId, conn)
      if (!last) return
      const kinds = attachedKinds.get(parsed.sessionId)
      kinds?.delete(parsed.kind)
      if (kinds && kinds.size === 0) {
        attachedKinds.delete(parsed.sessionId)
        host.detachSessionPort(parsed.sessionId, port)
      }
    },
  }

  const buildCliSessionIds = (): ReadonlySet<string> =>
    new Set(host.buildSessionInfoList().filter(isCliSessionRow).map(row => row.sessionId))
  // One published event is projected once per subscriber: build its CLI id set once.
  const cliIdsByEvent = new WeakMap<object, ReadonlySet<string>>()
  const cliSessionIdsFor = (payload: unknown) => (): ReadonlySet<string> => {
    if (!payload || typeof payload !== 'object') return buildCliSessionIds()
    let ids = cliIdsByEvent.get(payload)
    if (!ids) {
      ids = buildCliSessionIds()
      cliIdsByEvent.set(payload, ids)
    }
    return ids
  }

  // Anyone may subscribe to the list and the task events; what each connection
  // SEES of them is cut to its sessions (`sessionsEventFor` / `tasksEventFor`).
  const sessionsProvider: TopicProvider = {
    matches: id => id === topic.sessions(),
    authorize: () => true,
    async *snapshot(_id, conn) {
      const visible = rowsVisibleTo(conn, host.buildSessionInfoList(), 'sessionId')
      const sessions = seesCliSessions(conn) ? visible : withoutCliRows(visible)
      yield { type: 'session.list', payload: { payload: { sessions, complete: host.isSessionListComplete?.() } } }
      // The live state rides `session.summary`, which is published only when
      // it changes: a later subscriber gets the current one here.
      const summary = host.buildSessionSummary?.()
      const seen = summary && sessionsEventFor(conn, 'session.summary', { payload: summary }, buildCliSessionIds)
      if (seen) yield { type: 'session.summary', payload: seen }
    },
    project: (_id, conn, evt) => sessionsEventFor(conn, evt.type, evt.payload, cliSessionIdsFor(evt.payload)),
    onSubscribe: (_id, _conn, first) => {
      if (first) host.subscribeSessionList(port)
    },
    onUnsubscribe: (_id, _conn, last) => {
      if (last) host.unsubscribeSessionList(port)
    },
  }

  const tasksProvider: TopicProvider = {
    matches: id => id === topic.tasks(),
    authorize: () => true,
    // eslint-disable-next-line require-yield
    async *snapshot() {},
    project: (_id, conn, evt) => tasksEventFor(conn, evt.payload),
  }

  const diagTraceProvider: TopicProvider = {
    matches: id => id === topic.diagTrace(),
    // Diagnostic stream is a manager's troubleshooting surface, not a secret.
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'manager'),
    // eslint-disable-next-line require-yield
    async *snapshot() {},
    onSubscribe: (_id, _conn, first) => {
      if (first) host.dispatch(port, { type: 'trace.subscribe' })
    },
    onUnsubscribe: (_id, _conn, last) => {
      if (last) host.dispatch(port, { type: 'trace.unsubscribe' })
    },
  }

  broker.registerProvider(sessionTopicProvider)
  broker.registerProvider(sessionsProvider)
  broker.registerProvider(tasksProvider)
  broker.registerProvider(diagTraceProvider)

  // ---- capabilities --------------------------------------------------------------------

  const sessionActions: Record<string, ActionSpec> = {}
  for (const [act, scope] of Object.entries(WORKER_ACTION_SCOPES)) {
    sessionActions[act] = { scope, sessionOf: sessionIdOf, guard: hasSessionId }
  }
  sessionActions.open = {
    scope: SESSION_MANAGER_ACTION_SCOPES.open,
    sessionOf: sessionIdOf,
    guard: isSessionOpenPayload,
  }
  sessionActions.list = { scope: SESSION_MANAGER_ACTION_SCOPES.list }
  sessionActions.rename = { scope: SESSION_MANAGER_ACTION_SCOPES.rename, sessionOf: sessionIdOf, guard: hasSessionId }
  sessionActions.pin = {
    scope: SESSION_MANAGER_ACTION_SCOPES.pin,
    sessionOf: sessionIdOf,
    guard: p => hasSessionId(p) && typeof (p as { pinned?: unknown }).pinned === 'boolean',
  }
  sessionActions.detachLineage = {
    scope: SESSION_MANAGER_ACTION_SCOPES.detachLineage,
    sessionOf: sessionIdOf,
    guard: hasSessionId,
  }
  sessionActions.archive = {
    scope: SESSION_MANAGER_ACTION_SCOPES.archive,
    sessionOf: sessionIdOf,
    guard: p => hasSessionId(p) && typeof (p as { archived?: unknown }).archived === 'boolean',
  }
  sessionActions.fork = {
    scope: SESSION_MANAGER_ACTION_SCOPES.fork,
    sessionOf: forkSourceOf,
    guard: p => forkSourceOf(p) !== undefined,
  }
  sessionActions.delete = { scope: SESSION_MANAGER_ACTION_SCOPES.delete, sessionOf: sessionIdOf, guard: hasSessionId }
  sessionActions.getToolDetail = {
    scope: SESSION_MANAGER_ACTION_SCOPES.getToolDetail,
    sessionOf: sessionIdOf,
    guard: p => hasSessionId(p) && typeof (p as { toolCallId?: unknown }).toolCallId === 'string',
  }
  // Reading a session's persisted transcript is a REQUEST WITH A VALUE, like
  // `list` and `getToolDetail` — not a manager message fanned back over the
  // shared port. Without this entry the action fell through
  // `WORKER_ACTION_SCOPES` (there is no `worker.transcript`) and the client's
  // request was dropped unmapped, so the read-only tab waited out its 15s
  // timeout on EVERY load. It reads no runtime, so `observe`.
  sessionActions.transcript = {
    scope: SESSION_MANAGER_ACTION_SCOPES.transcript,
    sessionOf: sessionIdOf,
    guard: hasSessionId,
  }

  registry.registerCapability({
    cap: 'session',
    actions: sessionActions,
    handle: async (request: HandlerRequest) => {
      const act = request.route.act
      const payload = request.payload as Record<string, unknown>
      if (!seesCliSessions(request.conn)) {
        const named = act === 'fork' ? forkSourceOf(payload) : sessionIdOf(payload)
        const cliNamed = named !== undefined && host.buildSessionInfoList().some(row => row.sessionId === named && isCliSessionRow(row))
        if (cliNamed || (act === 'open' && isCliSessionRow(payload))) {
          throw wireError('forbidden_scope', `session.${act}: a CLI session needs scope 'full'`)
        }
      }
      switch (act) {
        case 'open': {
          let open = request.payload as SessionOpenPayload
          if (request.conn.scope.mode !== 'full') {
            const scope = request.conn.scope.sessions
            open = await sessionOpenBelowFull(open, () => host.knownProjectRoots(scope))
          }
          await host.openSession(port, open, request.conn.panelId)
          return undefined
        }
        case 'updateSessionMetadata': {
          // The persisted folder is what the next open of this session binds
          // (`SessionSummaryRepository.reconcilePersistedSessionBinding`), so
          // writing it is binding it: the same known-project rule as `open`.
          // Security: `environment` sets what the session's shells run with; only the
          // runtime writes it, so a client's is dropped at every scope.
          const { environment: _fromClient, ...metadata } =
            (payload.payload as { metadata?: Record<string, unknown> } | undefined)?.metadata ?? {}
          const inner = payload.payload as Record<string, unknown>
          if (request.conn.scope.mode !== 'full' && metadata.projectRoot !== undefined) {
            const known = await host.knownProjectRoots(request.conn.scope.sessions)
            const projectRoot = knownProjectRootOrRefuse(metadata.projectRoot, known, 'session.updateSessionMetadata')
            host.dispatch(
              port,
              managerMessage('worker.updateSessionMetadata', {
                ...payload,
                payload: { ...inner, metadata: { ...metadata, projectRoot } },
              }),
            )
            return undefined
          }
          host.dispatch(port, managerMessage('worker.updateSessionMetadata', { ...payload, payload: { ...inner, metadata } }))
          return undefined
        }
        case 'list': {
          const visible = rowsVisibleTo(request.conn, host.buildSessionInfoList(), 'sessionId')
          return { sessions: seesCliSessions(request.conn) ? visible : withoutCliRows(visible), complete: host.isSessionListComplete?.() }
        }
        case 'getToolDetail':
          return { detail: await host.loadToolDetail(payload.sessionId as string, payload.toolCallId as string) }
        case 'transcript':
          return await host.loadPersistedTranscript(payload.sessionId as string)
        case 'fork': {
          // A retargeted fork binds its copy to a folder: the same known-project
          // rule as `open`.
          const retarget = payload.retarget as { projectRoot?: unknown } | undefined
          if (request.conn.scope.mode !== 'full' && retarget?.projectRoot !== undefined) {
            const known = await host.knownProjectRoots(request.conn.scope.sessions)
            const projectRoot = knownProjectRootOrRefuse(retarget.projectRoot, known, 'session.fork')
            host.dispatch(port, managerMessage('session.fork', { ...payload, retarget: { ...retarget, projectRoot } }))
            return undefined
          }
          host.dispatch(port, managerMessage('session.fork', payload))
          return undefined
        }
        case 'rename':
        case 'pin':
        case 'detachLineage':
        case 'archive':
        case 'delete':
          host.dispatch(port, managerMessage(`session.${act}`, payload))
          return undefined
        default:
          host.dispatch(port, managerMessage(`worker.${act}`, payload))
          return undefined
      }
    },
  })

  registry.registerCapability({
    cap: 'task',
    actions: Object.fromEntries(
      Object.entries(TASK_ACTION_SCOPES).map(([act, scope]) => [
        act,
        { scope, sessionOf: sessionIdOf, guard: hasSessionId } satisfies ActionSpec,
      ]),
    ),
    handle: async request => {
      host.dispatch(port, managerMessage(`task.${request.route.act}`, request.payload))
      return undefined
    },
  })

  registry.registerCapability({
    cap: 'runtime',
    actions: {
      publishHostEnvironment: {
        scope: 'full',
        guard: p => !!p && typeof p === 'object' && !!(p as { environment?: unknown }).environment
          && typeof (p as { environment?: unknown }).environment === 'object',
      },
      // Read-only build identity. A REMOTE client calls this right after
      // welcome to detect version skew against the bundle it just downloaded,
      // and to take this runtime's update channel as its own
      // (`adoptRuntimeChannel`), so it must be reachable below `full`. It
      // reveals only the build stamp, the immutable entry URL and the channel —
      // no user data, nothing writable — so `observe`. (P-3: a new action's
      // scope is justified in a comment.)
      getBuildEntry: { scope: 'observe' },
      // Read-only: may the desktop page reload into a new build without
      // losing worker-memory state? Only the desktop's own page asks, and the
      // answer reveals the activity of EVERY session and every connected
      // client, so `full`. (P-3: a new action's scope is justified in a comment.)
      getRestartReadiness: { scope: 'full' },
      // Ends the runtime so a staged web build can take over, and only when
      // the readiness above holds for the caller. It stops every session's
      // runtime for every client, so `full`; the desktop's own page is the
      // one caller. (P-3: a new action's scope is justified in a comment.)
      retireForUpdate: { scope: 'full' },
    },
    handle: async request => {
      if (
        request.route.act === 'getRestartReadiness' ||
        request.route.act === 'retireForUpdate'
      ) {
        let work: RestartWorkInputs
        try {
          work = host.getRestartReadinessInputs()
        } catch {
          work = UNREADABLE_WORK_INPUTS
        }
        let connections: readonly ConnectionInfo[] | null
        try {
          connections = hub.connections ? hub.connections.list() : null
        } catch {
          connections = null
        }
        const readiness = computeRestartReadiness({ ...work, caller: request.conn, connections })
        if (request.route.act === 'getRestartReadiness') return readiness
        if (readiness.ready) {
          let timer: ReturnType<typeof setTimeout> | undefined
          await Promise.race([
            hub.flushBeforeRetire?.(),
            new Promise(resolve => {
              timer = setTimeout(resolve, RETIRE_FLUSH_WAIT_MS)
            }),
          ])
          clearTimeout(timer)
          host.retireRuntime()
        }
        return { retired: readiness.ready, reasons: readiness.reasons }
      }
      if (request.route.act === 'getBuildEntry') {
        const build = hub.bootBuild ?? null
        const workerHref =
          (globalThis as { location?: { href?: string } }).location?.href ?? ''
        return {
          build,
          entryUrl: buildEntryUrl(workerHref, build),
          // THIS realm's channel — the template files every session here runs.
          channel: currentTemplateChannel(),
        }
      }
      host.publishHostEnvironment((request.payload as { environment: HostEnvironment }).environment)
      return undefined
    },
  })

  registry.registerCapability({
    cap: 'diag',
    actions: { traceFlush: { scope: 'manager' } },
    handle: async () => host.flushTrace(),
  })

  return {
    port,
    dropSessionTopics: sessionId => {
      for (const kind of ['state', 'transcript', 'stream', 'diff'] as const) {
        broker.dropTopic(topic.session(sessionId, kind))
      }
      broker.dropTopic(turnTopic(sessionId))
      turnBoard.forget(sessionId)
      broker.dropTopic(hintTopic(sessionId))
      forgetComposerHint(sessionId)
      attachedKinds.delete(sessionId)
    },
    submit: (sessionId, payload) => {
      host.dispatch(port, { type: 'worker.submitMessage', sessionId, payload })
    },
  }
}

export type { ConnectionInfo }
