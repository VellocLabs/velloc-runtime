/**
 * A mod slot's session lifecycle (F-25): `session.start` under its bound,
 * `session.end` under one short bound (for one module alone with reason
 * `unload`), the roster of attached clients (`session.attach` /
 * `session.detach`), `agent.report`, and the observe-only `session.state`,
 * `session.stop` and `task.stop`.
 */

import { ModTurnRaises } from './ModTurnRaises'
import { errorMessage } from './chainRules'
import { isRecord } from './modNounKit'
import { normalizeModLocale } from './modLocale'
import {
  MOD_SESSION_END_TIMEOUT_MS,
  MOD_SESSION_IDLE,
  MOD_SESSION_START_TIMEOUT_MS,
  sameModSessionState,
  type ModSessionEndInput,
  type ModSessionState,
  type ModSessionStopInput,
} from './modRuntimeContract'
import type { SessionEndReason } from '../engine/extensionSeam'
import type { ModRosterClient } from './modSlotRegistry'
import {
  agentReportInputProblem,
  isAgentReportResult,
  type AgentReportInput,
  type AgentReportSettlement,
} from './modAgents'
import type { PluginTaskStopEvent } from '../browser/worker/PluginTaskCoordinator'
import type { PausableDeadline } from '../browser/workerKernel/pausableDeadline'

export abstract class ModSessionLifecycle extends ModTurnRaises {
  protected abstract bound(ms: number, onExpire: () => void): PausableDeadline
  protected abstract unbound(bound: PausableDeadline): void
  /** `session.end` is running: its one short bound is not paused, so a
   *  question is refused rather than cut off. */
  protected ending = false
  /** Settles when the `session.end` in progress has finished. */
  protected endingDone: Promise<void> = Promise.resolve()
  /** The clients attached to the session (`session.attach`), by id, in the
   *  order they attached. */
  private readonly roster = new Map<string, ModRosterClient>()
  /** `session.start` has run: a client that attached before it is raised
   *  after it. */
  private rosterOpen = false
  /** The roster's events, one after another, so a detach never overtakes
   *  its attach. */
  private rosterChain: Promise<void> = Promise.resolve()
  /** `task.stop` raises, one at a time. */
  private agentChain: Promise<void> = Promise.resolve()
  /** The plugins whose `unload` hook is running: a question of theirs is
   *  refused, as one asked while the session ends is. */
  protected readonly unloading = new Set<string>()
  /** Settles once the first modules have loaded and heard `session.start`. */
  abstract readonly ready: Promise<void>
  /** `session.state`: what the session is doing now, whether that moved
   *  since the hooks last heard, the modules that loaded since and have
   *  heard nothing, and whether a raise is running. */
  private stateNow: ModSessionState = MOD_SESSION_IDLE
  private stateMoved = false
  private readonly stateUnheard = new Set<string>()
  private stateRaising = false

  /**
   * `session.start`: "fires once per process for each loaded plugin, before
   * the first prompt … The first is awaited." Observe-only: core echoes
   * `{ cwd }` and a hook's own value changes nothing. Bounded, so a module
   * that hangs there cannot hold the session's first prompt forever.
   *
   * `onlyKey`: after a restart, for that module's hooks alone.
   */
  protected async sessionStart(onlyKey?: string): Promise<void> {
    // The first start runs providers before the mods that call them; a later
    // one (a restart, an enable) waits for nothing.
    const controller = new AbortController()
    const timeoutMs = this.options.startTimeoutMs ?? MOD_SESSION_START_TIMEOUT_MS
    // Paused while the person is asked: a module asking at session.start is
    // waiting on them, not hanging.
    const bound = this.bound(timeoutMs, () => controller.abort())
    try {
      const layers = onlyKey === undefined ? this.startLayers() : undefined
      const cwd = this.options.session.cwd()
      const raise = (onlyGroup: string | readonly string[] | undefined): Promise<unknown> =>
        this.dispatcher.dispatch(
          'session.start',
          // Velloc draws on the `desktop` surface, and a person is at the prompt.
          { cwd, surface: 'desktop', isInteractive: true, locale: normalizeModLocale(this.options.locale) },
          e => ({ cwd: (e as { cwd?: unknown })?.cwd ?? cwd }),
          {
            signal: controller.signal,
            accepts: isRecord,
            ...(onlyGroup !== undefined ? { onlyGroup } : {}),
          },
        )
      if (layers === undefined) await raise(onlyKey)
      else for (const layer of layers) await raise(layer)
    } catch (error) {
      this.options.report(
        controller.signal.aborted
          ? `mods: session.start did not finish within ${timeoutMs}ms; the session goes on without waiting`
          : `mods: session.start failed: ${errorMessage(error)}`,
      )
    } finally {
      this.unbound(bound)
    }
  }

  /**
   * The seat keys `session.start` first runs in, layer after layer, each in
   * chain order; undefined runs every seat in one chain. Overridden where the
   * plugin nouns are known.
   */
  protected startLayers(): readonly (readonly string[])[] | undefined {
    return undefined
  }

  /**
   * `session.end`, observe-only, under one short wall-clock bound for the whole
   * chain. On `clear` the modules, variables and timers stay. Never rejects.
   */
  async sessionEnd(reason: SessionEndReason): Promise<void> {
    if (this.disposed) return
    // "Fires when a client leaves the roster: … the session ended with it
    // attached." A `/clear` ends the conversation, not the session the
    // clients are attached to: they stay.
    const leaving = reason === 'clear' || !this.rosterOpen ? [] : [...this.roster.values()]
    if (reason !== 'clear') this.roster.clear()
    const detaching = leaving.length > 0 && this.dispatcher.hasHooksFor('session.detach')
    if (!this.dispatcher.hasHooksFor('session.end') && !detaching) return
    const controller = new AbortController()
    const timeoutMs = this.options.endTimeoutMs ?? MOD_SESSION_END_TIMEOUT_MS
    const startedAt = Date.now()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    this.ending = true
    let ended!: () => void
    this.endingDone = new Promise<void>(resolve => {
      ended = resolve
    })
    try {
      if (this.dispatcher.hasHooksFor('session.end')) {
        const sessionId = this.options.session.id()
        const e: ModSessionEndInput = { reason, sessionId, resume: { id: sessionId } }
        await this.dispatcher.dispatch(
          'session.end',
          e,
          () => ({ sessionId }),
          // The hooks share the bound: `next.budget` reads it, not the
          // ordinary 10 s (debt 5).
          { signal: controller.signal, accepts: isRecord, budgetMs: timeoutMs },
        )
      }
    } catch (error) {
      this.options.report(
        controller.signal.aborted
          ? `mods: session.end did not finish within ${timeoutMs}ms; the session ends without waiting`
          : `mods: session.end failed: ${errorMessage(error)}`,
      )
    }
    try {
      // "With reason `end` it runs inside `session.end`'s one short bound:
      // there `next.budget` reads that bound and `next.signal` aborts at it."
      for (const client of detaching ? leaving : []) {
        if (controller.signal.aborted) break
        await this.dispatcher.dispatch(
          'session.detach',
          { surface: client.surface, clientId: client.clientId, reason: 'end' },
          () => ({ clientId: client.clientId }),
          {
            signal: controller.signal,
            accepts: isRecord,
            budgetMs: Math.max(0, timeoutMs - (Date.now() - startedAt)),
          },
        )
      }
    } catch (error) {
      this.options.report(
        controller.signal.aborted
          ? `mods: session.detach did not finish within session.end's ${timeoutMs}ms`
          : `mods: session.detach failed: ${errorMessage(error)}`,
      )
    } finally {
      this.ending = false
      ended()
      clearTimeout(timer)
    }
  }

  /**
   * `session.end` with reason `unload`, for the hooks of one module (`key`)
   * alone: its plugin is being turned off or uninstalled and the session
   * goes on. Under the same short bound as any `session.end`; the module's
   * `$` answers until its hook returns or the bound passes. Never rejects.
   */
  protected async sessionUnload(key: string, plugin: string): Promise<void> {
    if (this.disposed) return
    const controller = new AbortController()
    const timeoutMs = this.options.endTimeoutMs ?? MOD_SESSION_END_TIMEOUT_MS
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    this.unloading.add(plugin)
    try {
      const sessionId = this.options.session.id()
      const e: ModSessionEndInput = { reason: 'unload', sessionId, resume: { id: sessionId } }
      await this.dispatcher.dispatch('session.end', e, () => ({ sessionId }), {
        signal: controller.signal,
        accepts: isRecord,
        budgetMs: timeoutMs,
        onlyGroup: key,
      })
    } catch (error) {
      this.options.report(
        controller.signal.aborted
          ? `${plugin}: its session.end hook did not finish within ${timeoutMs}ms of being turned off; it is unloaded without waiting`
          : `${plugin}: session.end failed: ${errorMessage(error)}`,
      )
    } finally {
      clearTimeout(timer)
      this.unloading.delete(plugin)
    }
  }

  // ── what the session is doing, and the person's Stop ──

  /**
   * The session is now `state`. `session.state` is raised only on a change,
   * one at a time, a burst folding to the latest (which may be the state
   * the hooks heard last). Observe: core echoes `{ status }`. Never throws.
   */
  sessionState(state: ModSessionState): void {
    if (this.disposed || sameModSessionState(state, this.stateNow)) return
    this.stateNow =
      state.status === 'waiting' ? { status: 'waiting', waitingFor: state.waitingFor } : { status: state.status }
    this.stateMoved = true
    void this.raiseStates()
  }

  /** A module (`key`) loaded and heard its `session.start`. A load starts
   *  idle: it hears the state only when the session is busy or waiting. */
  protected stateUnheardBy(key: string): void {
    if (this.disposed || this.stateNow.status === 'idle') return
    this.stateUnheard.add(key)
    void this.raiseStates()
  }

  private async raiseStates(): Promise<void> {
    if (this.stateRaising) return
    this.stateRaising = true
    try {
      await this.ready
      while (!this.disposed && (this.stateMoved || this.stateUnheard.size > 0)) {
        // A change reaches every module, the ones that just loaded included.
        const only = this.stateMoved ? undefined : [...this.stateUnheard]
        this.stateMoved = false
        this.stateUnheard.clear()
        const e = this.stateNow
        if (only !== undefined && e.status === 'idle') continue
        if (!this.dispatcher.hasHooksFor('session.state')) continue
        try {
          await this.dispatcher.dispatch('session.state', e, () => ({ status: e.status }), {
            accepts: isRecord,
            ...(only !== undefined ? { onlyGroup: only } : {}),
          })
        } catch (error) {
          this.options.report(`mods: session.state failed: ${errorMessage(error)}`)
        }
      }
    } finally {
      this.stateRaising = false
    }
  }

  /**
   * The person stopped the turn (or pressed Stop with none running).
   * `session.stop` is raised before the caller aborts anything, and nothing
   * waits on it. Observe: core echoes `{ isTurnRunning }`. Never throws.
   */
  sessionStop(stop: { isTurnRunning: boolean }): void {
    if (this.disposed || !this.dispatcher.hasHooksFor('session.stop')) return
    const e: ModSessionStopInput = { isTurnRunning: stop.isTurnRunning, source: 'user', via: 'client' }
    void this.dispatcher
      .dispatch('session.stop', e, () => ({ isTurnRunning: e.isTurnRunning }), { accepts: isRecord })
      .catch(error => this.options.report(`mods: session.stop failed: ${errorMessage(error)}`))
  }

  // ── the session's roster of attached clients ──

  /**
   * A client joined the session's roster (the hub: its first subscription
   * to the session's topics). `session.attach`: "fires when a remote client
   * joins the session's roster of attached surfaces … Observe; `next(e)`
   * resolves to `{ clientId }`." Raised once `session.start` has run.
   */
  clientAttached(client: ModRosterClient): void {
    if (this.disposed || this.roster.has(client.clientId)) return
    this.roster.set(client.clientId, client)
    if (this.rosterOpen) this.raiseRoster('session.attach', client)
  }

  /** A client left (its last subscription went): `session.detach` with
   *  reason `detach`. A client that left before `session.start` ran was
   *  never raised, and raises nothing. */
  clientDetached(clientId: string): void {
    const client = this.roster.get(clientId)
    if (this.disposed || !client) return
    this.roster.delete(clientId)
    if (this.rosterOpen) this.raiseRoster('session.detach', client)
  }

  protected openRoster(): void {
    if (this.rosterOpen || this.disposed) return
    this.rosterOpen = true
    for (const client of this.roster.values()) this.raiseRoster('session.attach', client)
  }

  hasAgentReportHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('agent.report')
  }

  /**
   * `agent.report`: one run's report, before its parent reads it. What the
   * outermost hook returns is delivered as `{ text }`; `{ consumed: reason }`
   * takes the report. Core answers the text it was handed and delivers
   * nothing. A chain that fails delivers the report as made. Never rejects.
   */
  async agentReport(input: AgentReportInput): Promise<AgentReportSettlement> {
    if (!this.hasAgentReportHooks()) return { text: input.text }
    try {
      const result = (await this.dispatcher.dispatch(
        'agent.report',
        input,
        (e: unknown) => {
          const problem = agentReportInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          return { text: (e as AgentReportInput).text, review: 'off' }
        },
        { accepts: isAgentReportResult },
      )) as { text?: string; consumed?: string }
      if (typeof result.consumed === 'string') {
        this.options.report(`mods: agent.report (${input.agentId}) consumed by a hook: ${result.consumed}`)
        return { consumed: result.consumed }
      }
      return { text: typeof result.text === 'string' ? result.text : input.text }
    } catch (error) {
      this.options.report(
        `mods: agent.report (${input.agentId}) failed: ${errorMessage(error)}; the report is delivered as made`,
      )
      return { text: input.text }
    }
  }

  /** `task.stop`: observe-only, raised once per stop asked of a plugin
   *  task; the owning plugin ends its work and finishes the task. Never
   *  rejects. */
  taskStop(e: PluginTaskStopEvent): void {
    this.agentChain = this.agentChain.then(async () => {
      if (this.disposed || !this.dispatcher.hasHooksFor('task.stop')) return
      try {
        await this.dispatcher.dispatch('task.stop', e, () => ({ taskId: e.taskId }), { accepts: isRecord })
      } catch (error) {
        this.options.report(`mods: task.stop failed: ${errorMessage(error)}`)
      }
    })
  }

  private raiseRoster(event: 'session.attach' | 'session.detach', client: ModRosterClient): void {
    const e =
      event === 'session.attach'
        ? { surface: client.surface, clientId: client.clientId }
        : { surface: client.surface, clientId: client.clientId, reason: 'detach' as const }
    this.rosterChain = this.rosterChain.then(async () => {
      if (this.disposed || !this.dispatcher.hasHooksFor(event)) return
      try {
        // Observe: core echoes the id; a hook's own value changes nothing.
        await this.dispatcher.dispatch(event, e, () => ({ clientId: client.clientId }), {
          accepts: isRecord,
        })
      } catch (error) {
        this.options.report(`mods: ${event} failed: ${errorMessage(error)}`)
      }
    })
  }
}
