/**
 * Contract: the realm's shell-sandbox state (F-44): the setting, the host's
 * backend description and each workspace root's readiness. Everything a
 * client sees is `getState()`, published on every change of state at once and
 * on progress at most once per `PROGRESS_PUBLISH_INTERVAL_MS`; every host call
 * is made here. One prepare or revoke runs per root at a time; a prepare or
 * revoke the person asks for while one runs waits for it, and only the latest
 * of those runs next, unless the one running already serves it. A host answer
 * of `workspace-busy` is retried here and never shown. A host that reports no
 * backend, or cannot be asked, counts as a backend that is not available.
 * A root whose preparation the person cancelled, or that they revoked, is
 * declined: nothing prepares it again but the person's own request. Declined
 * roots are saved through `writeDeclined` and read back on the first load, so
 * a root stays declined across a restart until a preparation the person asked
 * for makes it ready.
 */
import type {
  BridgeConfinementBackend,
  BridgeConfinementShape,
  BridgeWorkspacePrepareResult,
  BridgeWorkspaceProgress,
  BridgeWorkspaceReadiness,
} from '../browser/bridge/protocol/confinement'
import type { ConfinementBackend, EnforcedLevel } from '../permissions/confinementBackend'
import {
  DEFAULT_CONFINEMENT_CHOICE,
  backendForShape,
  confinementRequestFor,
  isConfinementOption,
  isConfinementShape,
  optionsTakenBy,
  sameOptions,
  type ConfinementChoice,
  type ConfinementRequest,
} from './confinementShape'
import type { ShellKind } from '../utils/shellWords'
import { normalizePathKey } from '../utils/paths'
import type {
  ShellSandboxBackendView,
  ShellSandboxState,
  WorkspaceReadiness,
} from './shellSandboxProtocol'

/** The host calls the service makes. */
export type ShellSandboxHost = {
  backend(): Promise<BridgeConfinementBackend>
  /** `request` is empty for a host that lists no shapes. */
  readiness(root: string, request?: ConfinementRequest): Promise<BridgeWorkspaceReadiness>
  prepare(
    root: string,
    onProgress: (progress: BridgeWorkspaceProgress) => void,
    request?: ConfinementRequest,
  ): Promise<BridgeWorkspacePrepareResult>
  revoke(root: string, onProgress: (progress: BridgeWorkspaceProgress) => void): Promise<BridgeWorkspacePrepareResult>
  cancelPrepare(root: string): Promise<unknown>
}

/** A root the person declined, by its normalized path, and how. */
export type DeclinedRoot = { root: string; by: 'revoke' | 'cancel' }

export type ShellSandboxDeps = {
  host: ShellSandboxHost
  /** The setting in the user settings file. A failed read rejects. */
  readEnabled(): Promise<boolean>
  writeEnabled(enabled: boolean): Promise<void>
  /** The shape and options in the user settings file. A failed read rejects. Default: the runtime's default. */
  readChoice?(): Promise<ConfinementChoice>
  writeChoice?(choice: ConfinementChoice): Promise<void>
  /**
   * The declined roots in the user's data. A failed read rejects; until a
   * read succeeds no root is prepared on open, and the read is tried again at
   * the next load, setting read and confined call.
   */
  readDeclined?(): Promise<DeclinedRoot[]>
  /** Replaces the declined roots in the user's data. */
  writeDeclined?(roots: DeclinedRoot[]): Promise<void>
  /** Default: a timer. */
  delay?: (ms: number) => Promise<void>
}

/**
 * Where a root stands for the sandbox. `pending`: known and not yet prepared,
 * with a preparation still owed. `declined`: cancelled or revoked by the
 * person. `unknown`: no session's run-time was built for it.
 */
export type WorkspaceStanding = 'ready' | 'preparing' | 'pending' | 'failed' | 'declined' | 'unknown'

/** Why a workspace is not ready for a confined call. */
export type WorkspaceNotReady = { ready: false; reason: string }
export type WorkspaceWait = { ready: true } | WorkspaceNotReady

type Operation = 'prepare' | 'revoke'

const BUSY_REASON = 'workspace-busy'
const CANCELLED_REASON = 'cancelled'
const DECLINED_REASON = 'declined'
const BUSY_RETRY_MS = 500
const CANCELLED_HERE: BridgeWorkspacePrepareResult = {
  ready: false,
  reason: CANCELLED_REASON,
  systemError: 0,
  changed: false,
  objectsDone: 0,
  objectsFailed: 0,
  failedObjects: [],
}
/** A root the host keeps answering busy for this long has failed. */
const BUSY_RETRY_LIMIT = 240
/** The shortest time between two publications that only move progress counts. */
export const PROGRESS_PUBLISH_INTERVAL_MS = 250

type Workspace = {
  root: string
  state: WorkspaceReadiness['state']
  progress?: { done: number; failed: number }
  error?: { reason: string; systemError?: number }
  revoked: boolean
  /** The person cancelled its preparation. */
  cancelled: boolean
  /** A session's run-time was built for this root. */
  opened: boolean
  /** The prepare or revoke now running on this root. */
  running: Promise<void> | null
  operation: Operation | null
  /** The request (`requestKey`) the prepare now running prepares for. */
  operationFor?: string
  /** A cancel was sent for the prepare now running. */
  cancelling: boolean
  /** The person's latest request made while `running`, to run once it ends. */
  next: Operation | null
  /** The state a running revoke shows while a prepare waits behind it. */
  stateUnderQueued?: WorkspaceReadiness['state']
  /** The sessions with a run-time built for this root, each with how many it has. */
  sessions: Map<string, number>
  /** One entry per shell call waiting for this root, by session. */
  waiting: string[]
  /** The request (`requestKey`) the root was last made ready for. */
  readyFor?: string
  /** The folder was prepared before, in another shape or before another tool moved its entries. */
  preparedBefore: boolean
}

const READINESS_SEEN_PREPARED: ReadonlySet<string> = new Set(['workspace-shape-mismatch', 'acl-reordered'])

const requestKey = (request: ConfinementRequest): string =>
  `${request.shape ?? ''}|${[...(request.options ?? [])].sort().join(',')}`

const ENFORCED_LEVELS: readonly string[] = ['read-only', 'workspace-write']
const SHELL_IDS: readonly string[] = ['bash', 'powershell']

/**
 * The host's description as the policy reads it. Security: it crosses the
 * host boundary, so every field is checked; an unknown level or shell id is
 * dropped, and a description that is not one is no backend.
 */
export function backendFromHost(value: unknown): ConfinementBackend | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const strings = (entry: unknown): string[] =>
    Array.isArray(entry) ? entry.filter((item): item is string => typeof item === 'string') : []
  const confines = (raw.confines ?? {}) as Record<string, unknown>
  if (typeof raw.id !== 'string' || typeof raw.available !== 'boolean') return undefined
  return {
    id: raw.id,
    available: raw.available,
    ...(typeof raw.unavailableReason === 'string' && raw.unavailableReason
      ? { unavailableReason: raw.unavailableReason }
      : {}),
    levels: strings(raw.levels).filter(level => ENFORCED_LEVELS.includes(level)) as EnforcedLevel[],
    unsupportedShells: strings(raw.unsupportedShells).filter(shell => SHELL_IDS.includes(shell)) as ShellKind[],
    enforcement: raw.enforcement === 'full' ? 'full' : 'partial',
    gaps: strings(raw.gaps),
    confines: {
      writes: confines.writes === true,
      reads: confines.reads === true,
      network: confines.network === true,
    },
    preparation: raw.preparation === 'instant' ? 'instant' : 'persistent',
    denialSignatures: strings(raw.denialSignatures),
    modelNotes: strings(raw.modelNotes),
    denialHints: [],
    tempVariables: strings(raw.tempVariables),
    ...shapeFields(raw, strings),
  }
}

/** The shape fields of a host description: known ids only, and none from a host that lists no shapes. */
function shapeFields(
  raw: Record<string, unknown>,
  strings: (entry: unknown) => string[],
): Pick<ConfinementBackend, 'shapes' | 'defaultShape' | 'options' | 'gapsByShape' | 'modelNotesByShape'> {
  if (!Array.isArray(raw.shapes)) return {}
  const shapes = strings(raw.shapes).filter(isConfinementShape)
  const byShape = (entry: unknown): Partial<Record<BridgeConfinementShape, string[]>> => {
    const out: Partial<Record<BridgeConfinementShape, string[]>> = {}
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return out
    for (const [shape, list] of Object.entries(entry as Record<string, unknown>)) {
      if (isConfinementShape(shape) && Array.isArray(list)) out[shape] = strings(list)
    }
    return out
  }
  return {
    shapes,
    ...(isConfinementShape(raw.defaultShape) ? { defaultShape: raw.defaultShape } : {}),
    options: strings(raw.options).filter(isConfinementOption),
    gapsByShape: byShape(raw.gapsByShape),
    modelNotesByShape: byShape(raw.modelNotesByShape),
  }
}

/** The description of a host that has none. */
export const NO_BACKEND: ConfinementBackend = {
  id: 'none',
  available: false,
  unavailableReason: 'no-backend-for-platform',
  levels: [],
  unsupportedShells: [],
  enforcement: 'partial',
  gaps: [],
  confines: { writes: false, reads: false, network: false },
  preparation: 'instant',
  denialSignatures: [],
  modelNotes: [],
  denialHints: [],
  tempVariables: [],
}

function backendView(backend: ConfinementBackend): ShellSandboxBackendView {
  return {
    id: backend.id,
    available: backend.available,
    ...(backend.unavailableReason ? { unavailableReason: backend.unavailableReason } : {}),
    levels: [...backend.levels],
    unsupportedShells: [...backend.unsupportedShells],
    enforcement: backend.enforcement,
    gaps: [...backend.gaps],
    confines: { ...backend.confines },
    preparation: backend.preparation,
    ...(backend.shapes ? { shapes: [...backend.shapes] } : {}),
    ...(backend.options ? { options: [...backend.options] } : {}),
  }
}

/** One key per folder: a path from `/` keeps its case, which tells folders apart on Linux. */
function rootKey(root: string): string {
  const key = normalizePathKey(root).replace(/\/+$/, '')
  return root.startsWith('/') ? key : key.toLowerCase()
}

export class ShellSandboxService {
  private enabled = false
  private choice: ConfinementChoice = DEFAULT_CONFINEMENT_CHOICE
  private backend: ConfinementBackend | undefined
  private readonly workspaces = new Map<string, Workspace>()
  private readonly listeners = new Set<(state: ShellSandboxState) => void>()
  private loading: Promise<void> | null = null
  /** A load was asked for while one was in flight; it runs next. */
  private loadAgain = false
  /** A progress publication held back by the interval; cleared by any publication. */
  private progressTimer: ReturnType<typeof setTimeout> | null = null
  private lastPublishedAt = Number.NEGATIVE_INFINITY
  /** The declined roots as saved, by root key; held only once the saved list was read. */
  private readonly declined = new Map<string, DeclinedRoot['by']>()
  private declinedRead = false
  /** The last write of the declined roots failed; the next publication writes them again. */
  private declinedUnsaved = false
  private savingDeclined: Promise<void> = Promise.resolve()

  constructor(private readonly deps: ShellSandboxDeps) {}

  /** Reads the setting and asks the host for its backend. Never rejects. */
  load(): Promise<void> {
    if (this.loading) {
      // The load in flight may have asked a host port that is gone since.
      this.loadAgain = true
      return this.loading
    }
    const settle = async (): Promise<void> => {
      do {
        this.loadAgain = false
        await this.loadNow()
      } while (this.loadAgain)
    }
    this.loading = settle().finally(() => {
      this.loading = null
    })
    return this.loading
  }

  /** Settles once the load in flight, if any, has. */
  whenLoaded(): Promise<void> {
    return this.loading ?? Promise.resolve()
  }

  private async loadNow(): Promise<void> {
    const [enabled, choice, backend] = await Promise.all([
      this.deps.readEnabled().catch(() => this.enabled),
      this.readChoice(),
      this.deps.host
        .backend()
        .then(backendFromHost)
        .catch(() => undefined),
      this.readDeclinedNow(),
    ])
    this.enabled = enabled
    this.choice = choice
    this.backend = backend ?? NO_BACKEND
    this.publish()
    if (this.enabled) this.prepareOpenWorkspaces()
  }

  private readChoice(): Promise<ConfinementChoice> {
    return this.deps.readChoice ? this.deps.readChoice().catch(() => this.choice) : Promise.resolve(this.choice)
  }

  /** The shape and options a call, a prepare and a readiness ask for now; empty for a host that lists no shapes. */
  confinementRequest(): ConfinementRequest {
    return confinementRequestFor(this.backend, this.choice)
  }

  /** The configured shape and options. */
  confinementChoice(): ConfinementChoice {
    return this.choice
  }

  /** The setting, as last read. */
  isEnabled(): boolean {
    return this.enabled
  }

  /** The host's backend as calls in the chosen shape meet it; undefined until the first answer. */
  backendDescription(): ConfinementBackend | undefined {
    return this.backend && backendForShape(this.backend, this.confinementRequest().shape)
  }

  /** Reads the setting again, and the saved declined roots while they are unread; a failed read keeps the value held. */
  async refreshSetting(): Promise<boolean> {
    const before = this.enabled
    const beforeKey = requestKey(this.confinementRequest())
    const owed = this.declinedOwed()
    const [enabled, choice] = await Promise.all([
      this.deps.readEnabled().catch(() => before),
      this.readChoice(),
      this.readDeclinedNow(),
    ])
    this.enabled = enabled
    this.choice = choice
    if (this.enabled !== before || requestKey(this.confinementRequest()) !== beforeKey || (owed && !this.declinedOwed())) {
      this.publish()
      if (this.enabled) this.prepareOpenWorkspaces()
    }
    return this.enabled
  }

  /**
   * Writes the shape and options. Each opened project that is not ready for
   * them is prepared for them once, without asking: a project the person
   * declined stays declined.
   */
  async setConfinement(choice: ConfinementChoice): Promise<void> {
    if (!this.deps.writeChoice) throw new Error('shellSandbox: the shape cannot be saved')
    await this.deps.writeChoice(choice)
    this.choice = { shape: choice.shape, options: [...choice.options] }
    this.publish()
    if (this.enabled) this.prepareOpenWorkspaces(true)
  }

  /** Writes the setting. With a backend that is not available it changes nothing else. */
  async setEnabled(enabled: boolean): Promise<void> {
    await this.deps.writeEnabled(enabled)
    this.enabled = enabled
    this.publish()
    if (enabled) this.prepareOpenWorkspaces()
  }

  /**
   * A session's run-time was built for the project at `root`. With the
   * setting on its preparation starts in the background, unless the person
   * declined it. `sessionId` names the session in the published state.
   */
  projectOpened(root: string, sessionId?: string): void {
    if (!root) return
    const workspace = this.track(root)
    const news = !workspace.opened || (sessionId !== undefined && !workspace.sessions.has(sessionId))
    workspace.opened = true
    if (sessionId) workspace.sessions.set(sessionId, (workspace.sessions.get(sessionId) ?? 0) + 1)
    if (this.owesPreparation(workspace)) this.start(workspace, 'prepare', true)
    else if (news) this.publish()
  }

  /** A run-time built for `root` in `sessionId` has ended. The session stays named for the root while another of its run-times holds it. */
  sessionLeft(root: string, sessionId: string): void {
    const workspace = this.workspaces.get(rootKey(root))
    const held = workspace?.sessions.get(sessionId)
    if (!workspace || held === undefined) return
    if (held > 1) {
      workspace.sessions.set(sessionId, held - 1)
      return
    }
    workspace.sessions.delete(sessionId)
    this.publish()
  }

  /**
   * Settles when no operation runs on `root`, or after `ms`: long enough for
   * a preparation that is refused outright to have said so.
   */
  async settledSoon(root: string, ms: number): Promise<void> {
    const workspace = this.workspaces.get(rootKey(root))
    let running = workspace?.running
    if (!workspace || !running) return
    let late = false
    const timer = (this.deps.delay ?? wait)(ms).then(() => {
      late = true
    })
    // A request that waited behind the operation runs next; the wait covers it.
    while (running && !late) {
      await Promise.race([running, timer])
      running = workspace.running
    }
  }

  /** Where `root` stands; `unknown` for a root no session was built for. */
  standing(root: string): WorkspaceStanding {
    const workspace = this.workspaces.get(rootKey(root))
    if (!workspace?.opened) return 'unknown'
    if (workspace.revoked || workspace.cancelled) return 'declined'
    if (workspace.state === 'unprepared') return 'pending'
    return workspace.state
  }

  private owesPreparation(workspace: Workspace, retryFailed = false): boolean {
    if (!this.enabled || !this.backend?.available || this.declinedOwed()) return false
    if (workspace.revoked || workspace.cancelled || workspace.running) return false
    if (workspace.state === 'failed') return retryFailed
    return !this.readyNow(workspace)
  }

  /** Ready for the shape and options asked for now. */
  private readyNow(workspace: Workspace): boolean {
    return workspace.state === 'ready' && workspace.readyFor === requestKey(this.confinementRequest())
  }

  /**
   * Resolves when `root` is ready for a confined call, preparing it if it is
   * not. A failed preparation is not tried again here, and a declined root
   * is not prepared. `signal` ends the wait, not the preparation. `sessionId` names the waiting session in the
   * published state for as long as the wait lasts.
   */
  async whenReady(root: string, signal?: AbortSignal, sessionId?: string): Promise<WorkspaceWait> {
    if (!this.backend?.available) return { ready: false, reason: this.backend?.unavailableReason || 'unavailable' }
    if (this.declinedOwed()) await this.readDeclinedNow()
    const workspace = this.track(root)
    // A running revoke leaves the state as it was until it ends: wait for it.
    if (this.readyNow(workspace) && !workspace.running) return { ready: true }
    if (!workspace.running) {
      if (workspace.state === 'failed') return notReady(workspace)
      if (workspace.revoked || workspace.cancelled) return { ready: false, reason: DECLINED_REASON }
      this.start(workspace, 'prepare', true)
    }
    if (sessionId) {
      workspace.waiting.push(sessionId)
      this.publish()
    }
    let stopped = false
    try {
      // A preparation for a shape changed meanwhile is followed by one for the new shape.
      while (workspace.running && !stopped) stopped = await raceAbort(workspace.running, signal)
    } finally {
      const at = sessionId ? workspace.waiting.indexOf(sessionId) : -1
      if (at >= 0) {
        workspace.waiting.splice(at, 1)
        this.publish()
      }
    }
    if (stopped) return { ready: false, reason: 'stopped' }
    // The operation awaited above has moved the state on: a revoke it carried out leaves the
    // root declined, and one that failed leaves its cause there.
    if (this.readyNow(workspace)) return { ready: true }
    if (workspace.state === 'failed') return notReady(workspace)
    if (workspace.revoked || workspace.cancelled) return { ready: false, reason: DECLINED_REASON }
    return notReady(workspace)
  }

  /**
   * The host refused a confined call on `root` because the root is not
   * prepared for the call's shape (another shape, or entries another tool
   * moved). Prepares it for the shape asked for now and waits as `whenReady`
   * does; a declined root is not prepared.
   */
  async reprepare(root: string, signal?: AbortSignal, sessionId?: string): Promise<WorkspaceWait> {
    const workspace = this.track(root)
    if (!workspace.running && workspace.state === 'ready') {
      workspace.state = 'unprepared'
      workspace.readyFor = undefined
      workspace.preparedBefore = true
    }
    return this.whenReady(root, signal, sessionId)
  }

  /** Whether `root` is one the service was shown: an opened project or a waiting call's. */
  knows(root: string): boolean {
    return this.workspaces.has(rootKey(root))
  }

  /** The person asks for a preparation: a failed or revoked root is tried again. */
  prepare(root: string): void {
    const workspace = this.track(root)
    workspace.revoked = false
    workspace.cancelled = false
    if (workspace.running) this.queue(workspace, 'prepare')
    else this.start(workspace, 'prepare', false)
  }

  /** Takes back what preparation added; the root is not prepared again on open. */
  revoke(root: string): void {
    const workspace = this.track(root)
    workspace.revoked = true
    if (workspace.running) this.queue(workspace, 'revoke')
    else this.start(workspace, 'revoke', false)
  }

  /**
   * The person cancels the preparation of `root`: the one running, and one
   * waiting behind a revoke, which then does not run.
   */
  async cancelPrepare(root: string): Promise<void> {
    const workspace = this.workspaces.get(rootKey(root))
    if (!workspace?.running) return
    if (workspace.next === 'prepare') {
      workspace.next = null
      workspace.cancelled = true
      // The revoke running is still carried out.
      if (workspace.operation === 'revoke') workspace.revoked = true
      this.dropQueuedPrepare(workspace)
      this.publish()
    }
    if (workspace.operation !== 'prepare') return
    workspace.cancelling = true
    await this.deps.host.cancelPrepare(workspace.root)
  }

  /**
   * A request made while an operation runs on the root. It replaces any
   * request waiting, and none waits when the operation running serves it. A
   * revoke stops a running preparation first.
   */
  private queue(workspace: Workspace, request: Operation): void {
    if (request === 'revoke') this.dropQueuedPrepare(workspace)
    const served =
      workspace.operation === request &&
      !workspace.cancelling &&
      (request === 'revoke' || workspace.operationFor === requestKey(this.confinementRequest()))
    workspace.next = served ? null : request
    if (request === 'revoke' && workspace.operation === 'prepare' && !workspace.cancelling) {
      workspace.cancelling = true
      void this.deps.host.cancelPrepare(workspace.root).catch(() => {})
    }
    if (workspace.next === 'prepare' && workspace.operation === 'revoke' && !workspace.stateUnderQueued) {
      workspace.stateUnderQueued = workspace.state
      workspace.state = 'preparing'
    }
    this.publish()
  }

  /** Gives a running revoke back the state it showed before a prepare was queued behind it. */
  private dropQueuedPrepare(workspace: Workspace): void {
    if (!workspace.stateUnderQueued) return
    workspace.state = workspace.stateUnderQueued
    workspace.stateUnderQueued = undefined
  }

  getState(): ShellSandboxState {
    const backend = this.backendDescription()
    const request = this.confinementRequest()
    return {
      enabled: this.enabled,
      backend: backend ? backendView(backend) : null,
      confinement: {
        shape: this.choice.shape,
        ...(request.shape ? { effectiveShape: request.shape } : {}),
        options: [...this.choice.options],
      },
      workspaces: [...this.workspaces.values()].map(workspace => {
        // A prepare waiting behind a revoke has no counts and no folder state of its own yet.
        const queued = workspace.stateUnderQueued !== undefined
        return {
          root: workspace.root,
          state: workspace.state,
          ...(workspace.state === 'preparing' && workspace.preparedBefore && !queued ? { preparedBefore: true as const } : {}),
          ...(workspace.progress && !queued ? { progress: { ...workspace.progress } } : {}),
          ...(workspace.error ? { error: { ...workspace.error } } : {}),
          ...(workspace.revoked ? { revoked: true as const } : {}),
          ...(workspace.sessions.size > 0 ? { sessions: [...workspace.sessions.keys()] } : {}),
          ...(workspace.waiting.length > 0 ? { waitingSessions: [...new Set(workspace.waiting)] } : {}),
        }
      }),
    }
  }

  onStateChange(listener: (state: ShellSandboxState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.cancelProgressTimer()
    }
  }

  private track(root: string): Workspace {
    const key = rootKey(root)
    let workspace = this.workspaces.get(key)
    if (!workspace) {
      workspace = {
        root,
        state: 'unprepared',
        revoked: false,
        cancelled: false,
        opened: false,
        running: null,
        operation: null,
        cancelling: false,
        next: null,
        sessions: new Map(),
        waiting: [],
        preparedBefore: false,
      }
      this.workspaces.set(key, workspace)
      this.restoreDeclined(workspace)
    }
    return workspace
  }

  /** The saved declined roots are wired in and not read yet: nothing is prepared without being asked. */
  private declinedOwed(): boolean {
    return Boolean(this.deps.readDeclined) && !this.declinedRead
  }

  /** Reads the saved declined roots once; a failed read leaves them owed. */
  private async readDeclinedNow(): Promise<void> {
    const read = this.deps.readDeclined
    if (!read || this.declinedRead) return
    const saved = await read().catch(() => undefined)
    if (saved && !this.declinedRead) this.takeDeclined(saved)
  }

  /** Takes the saved declined roots; a root already known is declined only while nothing has happened to it. */
  private takeDeclined(saved: DeclinedRoot[]): void {
    for (const entry of saved) {
      const key = rootKey(entry.root)
      if (!key || this.declined.has(key)) continue
      this.declined.set(key, entry.by)
      const workspace = this.workspaces.get(key)
      if (workspace) this.restoreDeclined(workspace)
    }
    this.declinedRead = true
  }

  private restoreDeclined(workspace: Workspace): void {
    const by = this.declined.get(rootKey(workspace.root))
    if (!by || workspace.running || workspace.state !== 'unprepared' || workspace.revoked || workspace.cancelled) return
    if (by === 'revoke') workspace.revoked = true
    else workspace.cancelled = true
  }

  /**
   * Brings the saved declined roots in line with the workspaces: a declined
   * root is added, and one leaves only once it is ready. Nothing is written
   * before the saved list was read.
   */
  private recordDeclined(): void {
    if (!this.declinedRead || !this.deps.writeDeclined) return
    let changed = this.declinedUnsaved
    for (const [key, workspace] of this.workspaces) {
      const by = workspace.revoked ? 'revoke' : workspace.cancelled ? 'cancel' : undefined
      if (by) {
        if (this.declined.get(key) === by) continue
        this.declined.set(key, by)
        changed = true
      } else if (workspace.state === 'ready' && this.declined.delete(key)) {
        changed = true
      }
    }
    if (changed) this.saveDeclined()
  }

  /** Writes the declined roots as they are when the write before it has ended. */
  private saveDeclined(): void {
    const write = this.deps.writeDeclined
    if (!write) return
    this.declinedUnsaved = false
    this.savingDeclined = this.savingDeclined
      .then(() => write([...this.declined].map(([root, by]) => ({ root, by }))))
      .catch(error => {
        this.declinedUnsaved = true
        console.warn('[shellSandbox] the declined projects were not saved:', error instanceof Error ? error.message : error)
      })
  }

  private prepareOpenWorkspaces(retryFailed = false): void {
    for (const workspace of [...this.workspaces.values()]) {
      if (workspace.opened && this.owesPreparation(workspace, retryFailed)) this.start(workspace, 'prepare', true)
    }
  }

  private start(workspace: Workspace, operation: Operation, probeFirst: boolean): void {
    workspace.state = operation === 'prepare' ? 'preparing' : workspace.state
    workspace.error = undefined
    workspace.progress = undefined
    workspace.operation = operation
    workspace.operationFor = requestKey(this.confinementRequest())
    workspace.cancelling = false
    workspace.stateUnderQueued = undefined
    const run = this.run(workspace, operation, probeFirst).finally(() => {
      if (workspace.running === run) {
        workspace.running = null
        workspace.operation = null
      }
      workspace.progress = undefined
      const next = workspace.next
      workspace.next = null
      if (next === 'revoke' || (next === 'prepare' && !this.readyNow(workspace))) {
        if (next === 'prepare') {
          workspace.revoked = false
          workspace.cancelled = false
        }
        this.start(workspace, next, false)
        return
      }
      // The shape or options changed while it ran: prepare once more for the new ones.
      if (operation === 'prepare' && workspace.state === 'ready' && workspace.opened && this.owesPreparation(workspace)) {
        this.start(workspace, 'prepare', true)
        return
      }
      this.publish()
    })
    workspace.running = run
    this.publish()
  }

  private async run(workspace: Workspace, operation: Operation, probeFirst: boolean): Promise<void> {
    const { host } = this.deps
    const request = this.confinementRequest()
    const ready = (): void => {
      workspace.state = 'ready'
      workspace.readyFor = requestKey(request)
      workspace.preparedBefore = true
      // A revoke asked for while it ran still runs, and keeps the root declined.
      if (workspace.next !== 'revoke') {
        workspace.revoked = false
        workspace.cancelled = false
      }
    }
    try {
      // An instant backend is asked too: it may refuse the folder, such as a whole home folder.
      if (operation === 'prepare' && probeFirst) {
        const readiness = await host.readiness(workspace.root, request.shape ? { shape: request.shape } : {})
        if (readinessServes(readiness, request)) {
          ready()
          return
        }
        if (seenPrepared(readiness)) {
          workspace.preparedBefore = true
          this.publish()
        }
      }
      const onProgress = (progress: BridgeWorkspaceProgress): void => {
        workspace.progress = { done: progress.done, failed: progress.failed }
        this.publishProgress()
      }
      const call = (): Promise<BridgeWorkspacePrepareResult> =>
        operation === 'prepare'
          ? host.prepare(workspace.root, onProgress, request.shape ? request : {})
          : host.revoke(workspace.root, onProgress)
      // A cancel sent before the host had a prepare to stop ends the preparation here.
      const next = (): Promise<BridgeWorkspacePrepareResult> =>
        operation === 'prepare' && workspace.cancelling ? Promise.resolve(CANCELLED_HERE) : call()
      let result = await next()
      for (let tries = 0; !result.ready && result.reason === BUSY_REASON && tries < BUSY_RETRY_LIMIT; tries++) {
        await (this.deps.delay ?? wait)(BUSY_RETRY_MS)
        result = await next()
      }
      // The last counts reach clients before the state that ends the operation.
      this.flushProgress()
      if (operation === 'revoke') {
        // `ready` on a revoke's answer says the revoke was carried out.
        if (result.ready) {
          workspace.state = 'unprepared'
          workspace.readyFor = undefined
          workspace.preparedBefore = false
        } else {
          workspace.state = 'failed'
          workspace.error = failure(result)
        }
        return
      }
      if (result.ready) {
        ready()
      } else if (result.reason === CANCELLED_REASON) {
        workspace.state = 'unprepared'
        workspace.cancelled = true
      } else {
        workspace.state = 'failed'
        workspace.error = failure(result)
      }
    } catch (error) {
      this.flushProgress()
      if (operation === 'prepare' && this.backend?.preparation === 'instant') {
        // Nothing was prepared, so nothing is broken: the next command asks again.
        workspace.state = 'unprepared'
      } else {
        workspace.state = 'failed'
        workspace.error = { reason: 'host-error' }
      }
      console.warn('[shellSandbox] workspace operation failed:', error instanceof Error ? error.message : error)
    }
  }

  /** Publishes a progress-only change now, or once the interval since the last publication is over. */
  private publishProgress(): void {
    if (this.progressTimer || this.listeners.size === 0) return
    // Clamped, so a wall clock set back never holds the counts longer than the interval.
    const wait = Math.min(PROGRESS_PUBLISH_INTERVAL_MS, this.lastPublishedAt + PROGRESS_PUBLISH_INTERVAL_MS - Date.now())
    if (wait <= 0) {
      this.publish()
      return
    }
    this.progressTimer = setTimeout(() => {
      this.progressTimer = null
      this.publish()
    }, wait)
  }

  /** Publishes a held-back progress change at once. */
  private flushProgress(): void {
    if (this.progressTimer) this.publish()
  }

  private cancelProgressTimer(): void {
    if (!this.progressTimer) return
    clearTimeout(this.progressTimer)
    this.progressTimer = null
  }

  private publish(): void {
    this.recordDeclined()
    this.cancelProgressTimer()
    this.lastPublishedAt = Date.now()
    const state = this.getState()
    for (const listener of [...this.listeners]) {
      try {
        listener(state)
      } catch (error) {
        console.warn('[shellSandbox] a state listener failed:', error)
      }
    }
  }
}

function failure(result: BridgeWorkspacePrepareResult): { reason: string; systemError?: number } {
  return {
    reason: result.reason || 'failed',
    ...(result.systemError ? { systemError: result.systemError } : {}),
  }
}

/** Whether a readiness answer says the root is ready for `request`, options in force included. */
function readinessServes(readiness: BridgeWorkspaceReadiness, request: ConfinementRequest): boolean {
  if (!readiness.prepared) return false
  if (!request.shape || !readiness.options) return true
  return sameOptions(optionsTakenBy(request.shape, readiness.options), request.options ?? [])
}

/** Whether a readiness answer shows the root was prepared before, in some shape. */
function seenPrepared(readiness: BridgeWorkspaceReadiness): boolean {
  return (readiness.preparedShapes?.length ?? 0) > 0 || READINESS_SEEN_PREPARED.has(readiness.reason ?? '')
}

function notReady(workspace: Workspace): WorkspaceNotReady {
  return { ready: false, reason: workspace.error?.reason ?? workspace.state }
}

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** Whether `signal` fired before `work` settled. */
function raceAbort(work: Promise<void>, signal: AbortSignal | undefined): Promise<boolean> {
  if (!signal) return work.then(() => false)
  if (signal.aborted) return Promise.resolve(true)
  return new Promise(resolve => {
    const stop = (): void => resolve(true)
    signal.addEventListener('abort', stop, { once: true })
    void work.then(() => {
      signal.removeEventListener('abort', stop)
      resolve(false)
    })
  })
}
