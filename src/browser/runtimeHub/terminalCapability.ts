/**
 * Security: `terminal` on the protocol (F-31): actions create / write / resize / restart / close / run;
 * topics `terminals` and `terminal-run/<runId>` (the whole object per `state` delta) and `terminal/<id>`
 * (size, title, state, scrollback, then output / resize / title / state deltas). This file only
 * translates. A terminal runs programs on the host as the person and shows whatever they print, so every
 * action and topic needs `manager` (the desktop, or a device the person paired as their own) and a port
 * that is not a delegated one. A shell is not confined to a session, so below `full` a pairing limited to
 * some sessions reaches no terminal. A coding-agent CLI's terminal and every terminal of a CLI session
 * (F-34) stay `full`: below it they are not listed, not streamed and not driven. Guards refuse unknown
 * fields, oversized writes, bad sizes, unknown shells, and a run's command of more than one line or with
 * a control character.
 */
import { parseTopic, topic, wireError, type TopicId } from '../runtimeProtocol'
import {
  isRunnableCommand,
  isTerminalSize,
  TERMINAL_ACTION_SCOPES,
  TERMINAL_ACTIONS,
  TERMINAL_CAPABILITY,
  TERMINAL_WRITE_MAX_BYTES,
  type TerminalAction,
  type TerminalClosePayload,
  type TerminalCreatePayload,
  type TerminalResizePayload,
  type TerminalRestartPayload,
  type TerminalRunPayload,
  type TerminalWritePayload,
  type TerminalsState,
} from '../../terminal/protocol'
import type { TerminalService, TerminalServiceEvent } from '../../terminal/TerminalService'
import { scopeAllows, type CapabilityRegistry } from './CapabilityRegistry'
import type { TopicBroker } from './TopicBroker'
import type { ActionSpec, ConnectionInfo, SnapshotPage, TopicProvider } from './types'

/** The `terminals` and `terminal-run/<runId>` topics' `state` delta type. */
export const TERMINALS_STATE_EVENT = 'state'

const NO_TERMINALS: TerminalsState = { available: false, shells: [], clis: [], terminals: [] }

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isString = (value: unknown): value is string => typeof value === 'string'
const onlyKeys = (payload: Dict, keys: readonly string[]): boolean =>
  Object.keys(payload).every(key => keys.includes(key))

const encoder = new TextEncoder()

/** `data` within the write cap, measured in UTF-8 bytes (the code-unit count is a cheap lower bound). */
function withinWriteCap(data: string): boolean {
  if (data.length > TERMINAL_WRITE_MAX_BYTES) return false
  return encoder.encode(data).length <= TERMINAL_WRITE_MAX_BYTES
}

function guardsFor(service: TerminalService | null): Record<TerminalAction, (payload: unknown) => boolean> {
  const knownShell = (shell: unknown): boolean =>
    shell === undefined ||
    (isString(shell) && (service?.list().shells.some(known => known.id === shell) ?? false))
  const cliStart = (cli: unknown): boolean =>
    cli === undefined ||
    (isDict(cli) &&
      onlyKeys(cli, ['id', 'start']) &&
      isString(cli.id) &&
      (cli.start === 'new' || cli.start === 'continue'))
  return {
    create: payload =>
      isDict(payload) &&
      onlyKeys(payload, ['sessionId', 'shell', 'cli', 'cols', 'rows']) &&
      isString(payload.sessionId) &&
      payload.sessionId.length > 0 &&
      knownShell(payload.shell) &&
      cliStart(payload.cli) &&
      !(payload.shell !== undefined && payload.cli !== undefined) &&
      isTerminalSize(payload.cols, payload.rows),
    write: payload =>
      isDict(payload) &&
      onlyKeys(payload, ['id', 'data']) &&
      isString(payload.id) &&
      isString(payload.data) &&
      withinWriteCap(payload.data),
    resize: payload =>
      isDict(payload) &&
      onlyKeys(payload, ['id', 'cols', 'rows']) &&
      isString(payload.id) &&
      isTerminalSize(payload.cols, payload.rows),
    restart: payload => isDict(payload) && onlyKeys(payload, ['id']) && isString(payload.id),
    close: payload => isDict(payload) && onlyKeys(payload, ['id']) && isString(payload.id),
    rescanClis: payload => isDict(payload) && onlyKeys(payload, []),
    run: payload =>
      isDict(payload) &&
      onlyKeys(payload, ['sessionId', 'command']) &&
      isString(payload.sessionId) &&
      payload.sessionId.length > 0 &&
      isRunnableCommand(payload.command),
  }
}

/** Which sessions are a coding-agent CLI's (F-34); absent, none is. */
export type TerminalCapabilityOptions = {
  service: TerminalService | null
  isCliSession?: (sessionId: string) => boolean
}

/**
 * Security: who may see and drive which terminal. `reaches` is the bar every topic and action has: the
 * scope, no delegated port, and below `full` a pairing for every session. `mayUse` adds the terminal's
 * own: its session is one of the connection's, and below `full` it is neither a CLI's terminal nor a
 * terminal of a CLI session.
 */
function accessRules(isCliSession: (sessionId: string) => boolean) {
  const reaches = (conn: ConnectionInfo): boolean =>
    scopeAllows(conn.scope.mode, 'manager') &&
    !conn.delegated &&
    (conn.scope.mode === 'full' || conn.scope.sessions === 'all')
  const inSessions = (conn: ConnectionInfo, sessionId: string): boolean =>
    conn.scope.sessions === 'all' || conn.scope.sessions.includes(sessionId)
  const desktopOnly = (owner: { sessionId: string; cli: boolean }): boolean => owner.cli || isCliSession(owner.sessionId)
  const mayUse = (conn: ConnectionInfo, owner: { sessionId: string; cli: boolean }): boolean =>
    reaches(conn) && inSessions(conn, owner.sessionId) && (conn.scope.mode === 'full' || !desktopOnly(owner))
  /** The `terminals` state as `conn` may see it: its own sessions' rows, and below `full` no CLI. */
  const listFor = (conn: ConnectionInfo, state: TerminalsState): TerminalsState => {
    const full = conn.scope.mode === 'full'
    if (full && conn.scope.sessions === 'all') return state
    return {
      ...state,
      clis: full ? state.clis : [],
      terminals: state.terminals.filter(row => mayUse(conn, { sessionId: row.sessionId, cli: row.cli !== undefined })),
    }
  }
  return { reaches, mayUse, desktopOnly, listFor }
}

type AccessRules = ReturnType<typeof accessRules>

const isTerminalsState = (value: unknown): value is TerminalsState =>
  isDict(value) && Array.isArray(value.terminals) && Array.isArray(value.clis)

/** `terminals`: the list as the connection may see it, as the snapshot and again in every `state` delta. */
export function terminalsTopicProvider(service: TerminalService | null, rules: AccessRules = accessRules(() => false)): TopicProvider {
  return {
    matches: id => id === topic.terminals(),
    authorize: (_id, conn) => rules.reaches(conn),
    async *snapshot(_id, conn): AsyncIterable<SnapshotPage> {
      yield { type: TERMINALS_STATE_EVENT, payload: rules.listFor(conn, service?.list() ?? NO_TERMINALS) }
    },
    project: (_id, conn, evt) => (isTerminalsState(evt.payload) ? rules.listFor(conn, evt.payload) : evt.payload),
  }
}

/**
 * `terminal/<id>`: the terminal's size, title, state and scrollback as the
 * snapshot — what a late subscriber, or one whose `since` fell out of the
 * replay ring, gets — then its deltas. An id the service does not hold is
 * `not_found`, which is why `matches` asks the service.
 */
export function terminalTopicProvider(service: TerminalService | null, rules: AccessRules = accessRules(() => false)): TopicProvider {
  const terminalIdOf = (id: TopicId): string | null => {
    const parsed = parseTopic(id)
    return parsed?.family === 'terminal' ? parsed.terminalId : null
  }
  return {
    matches: id => {
      const terminalId = terminalIdOf(id)
      return terminalId !== null && (service?.has(terminalId) ?? false)
    },
    authorize: (id, conn) => {
      const terminalId = terminalIdOf(id)
      const owner = terminalId === null ? undefined : service?.ownerOf(terminalId)
      return owner !== undefined && rules.mayUse(conn, owner)
    },
    async *snapshot(id): AsyncIterable<SnapshotPage> {
      const terminalId = terminalIdOf(id)
      const snapshot = terminalId === null ? undefined : await service?.snapshot(terminalId)
      if (snapshot) yield { payload: snapshot }
    },
  }
}

/** `terminal-run/<runId>`: the run's whole state as the snapshot and in every `state` delta. */
export function terminalRunTopicProvider(service: TerminalService | null, rules: AccessRules = accessRules(() => false)): TopicProvider {
  const runIdOf = (id: TopicId): string | null => {
    const parsed = parseTopic(id)
    return parsed?.family === 'terminalRun' ? parsed.runId : null
  }
  return {
    matches: id => {
      const runId = runIdOf(id)
      return runId !== null && (service?.hasRun(runId) ?? false)
    },
    authorize: (id, conn) => {
      const runId = runIdOf(id)
      const sessionId = runId === null ? undefined : service?.runSession(runId)
      return sessionId !== undefined && rules.mayUse(conn, { sessionId, cli: false })
    },
    async *snapshot(id): AsyncIterable<SnapshotPage> {
      const runId = runIdOf(id)
      const state = runId === null ? undefined : service?.runState(runId)
      if (state) yield { type: TERMINALS_STATE_EVENT, payload: state }
    },
  }
}

/**
 * Register the capability and its topics on one runtime's registry and
 * broker; the service's events become topic deltas. Without a service the
 * list says unavailable and every action answers `host_unavailable`.
 */
export function registerTerminalCapability(
  registry: CapabilityRegistry,
  broker: TopicBroker,
  options: TerminalCapabilityOptions,
): { dispose(): void } {
  const { service } = options
  const rules = accessRules(options.isCliSession ?? (() => false))
  broker.registerProvider(terminalsTopicProvider(service, rules))
  broker.registerProvider(terminalTopicProvider(service, rules))
  broker.registerProvider(terminalRunTopicProvider(service, rules))

  const guards = guardsFor(service)
  // The session an action is about: the one its payload names, or the one its terminal belongs to.
  const namedSession = (payload: unknown): string | undefined =>
    isDict(payload) && isString(payload.sessionId) ? payload.sessionId : undefined
  const terminalSession = (payload: unknown): string | undefined =>
    isDict(payload) && isString(payload.id) ? service?.ownerOf(payload.id)?.sessionId : undefined
  const sessionOf: Partial<Record<TerminalAction, (payload: unknown) => string | undefined>> = {
    create: namedSession,
    run: namedSession,
    write: terminalSession,
    resize: terminalSession,
    restart: terminalSession,
    close: terminalSession,
  }
  const actions = Object.fromEntries(
    TERMINAL_ACTIONS.map(action => [
      action,
      {
        scope: TERMINAL_ACTION_SCOPES[action],
        guard: guards[action],
        ...(sessionOf[action] ? { sessionOf: sessionOf[action] } : {}),
      } satisfies ActionSpec,
    ]),
  )

  /**
   * Security: below `full`, an action from a pairing limited to some sessions, or about a CLI's terminal
   * or a CLI session, is refused before it runs.
   */
  const refuseBelowFull = (act: TerminalAction, payload: unknown, conn: ConnectionInfo): void => {
    if (conn.scope.mode === 'full') return
    if (conn.scope.sessions !== 'all') {
      throw wireError('forbidden_scope', `terminal.${act}: a pairing limited to some sessions has no terminal`)
    }
    if (!isDict(payload)) return
    const owner =
      act === 'create' || act === 'run'
        ? isString(payload.sessionId)
          ? { sessionId: payload.sessionId, cli: payload.cli !== undefined }
          : undefined
        : isString(payload.id)
          ? service?.ownerOf(payload.id)
          : undefined
    if (owner && rules.desktopOnly(owner)) {
      throw wireError('forbidden_scope', `terminal.${act}: a coding-agent CLI's terminal needs scope 'full'`)
    }
  }

  registry.registerCapability({
    cap: TERMINAL_CAPABILITY,
    actions,
    handle: async request => {
      if (!service) throw wireError('host_unavailable', 'terminal: this runtime has no terminal service')
      const payload = request.payload
      refuseBelowFull(request.route.act as TerminalAction, payload, request.conn)
      switch (request.route.act as TerminalAction) {
        case 'create':
          return { id: await service.create(payload as TerminalCreatePayload) }
        case 'write': {
          const { id, data } = payload as TerminalWritePayload
          await service.write(id, data)
          return undefined
        }
        case 'resize': {
          const { id, cols, rows } = payload as TerminalResizePayload
          await service.resize(id, cols, rows)
          return undefined
        }
        case 'restart':
          await service.restart((payload as TerminalRestartPayload).id)
          return undefined
        case 'close':
          service.close((payload as TerminalClosePayload).id)
          return undefined
        case 'rescanClis':
          await service.rescanClis()
          return undefined
        case 'run':
          return await service.run(payload as TerminalRunPayload)
        default:
          throw wireError('unknown_route', `terminal has no action '${request.route.act}'`)
      }
    },
  })

  const onEvent = (event: TerminalServiceEvent): void => {
    switch (event.kind) {
      case 'list':
        broker.publish(topic.terminals(), service?.list() ?? NO_TERMINALS, { type: TERMINALS_STATE_EVENT })
        return
      case 'output':
        broker.publish(topic.terminal(event.id), { data: event.data }, { type: 'output' })
        return
      case 'resize':
        broker.publish(topic.terminal(event.id), { cols: event.cols, rows: event.rows }, { type: 'resize' })
        return
      case 'title':
        broker.publish(topic.terminal(event.id), { title: event.title }, { type: 'title' })
        return
      case 'state':
        broker.publish(topic.terminal(event.id), { state: event.state }, { type: 'state' })
        return
      case 'closed':
        broker.dropTopic(topic.terminal(event.id))
        return
      case 'cliBusy':
        // The session list carries it, as the row's `running`.
        return
      case 'run': {
        const state = service?.runState(event.runId)
        if (state) broker.publish(topic.terminalRun(event.runId), state, { type: TERMINALS_STATE_EVENT })
        return
      }
      case 'runGone':
        broker.dropTopic(topic.terminalRun(event.runId))
        return
    }
  }
  const unsubscribe = service?.subscribe(onEvent) ?? (() => {})
  return { dispose: () => unsubscribe() }
}
