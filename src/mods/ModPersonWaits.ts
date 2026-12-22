/**
 * The slot's waits on the person (F-25): a `$.ui.ask` dialog, a permission
 * prompt, an open waiting for its pane to close. Every wall-clock bound of
 * the slot stops while one is open; `$` calls in flight count as busy.
 */

import { PausableDeadline } from '../browser/workerKernel/pausableDeadline'
import { ModPluginNouns } from './ModPluginNouns'
import type { ModUiAskArgs } from './modUi'
import type { DispatchContext } from './modTypes'
import { askArgsOfArrived, askCoreAnswered, askCoreDismissed, askOutcomeOf, askToolEventOf } from './modAsk'
import type { ModPaneClosed, ModPaneOpenArgs, ModPaneOpenResult } from './modPanes'

export abstract class ModPersonWaits extends ModPluginNouns {
  /** The slot's wall-clock bounds now running (`session.start`'s): each is
   *  paused while the person is being asked anything (`waitOnPerson`). */
  private readonly bounds = new Set<PausableDeadline>()
  /** How many waits on the person are open: a `$.ui.ask` dialog, a
   *  permission prompt of a plugin's `$.tool.call`, an open waiting for its
   *  pane to close. */
  private personWaits = 0
  /** Of those, the ones asking the person something: no pane is seated
   *  full while any is open. */
  private personAsking = 0
  /** How many `$` calls of the slot's workers are in flight (a stream until
   *  its result settles): a mod doing something is not idle. */
  private callsInFlight = 0

  /**
   * `$.ui.ask`: a `tool.call` of AskUserQuestion through every hook but the caller's.
   * Rejects `DismissedError`, an Error for a deny or no answer, `AbortError`, or
   * `NotSupportedError` where no page draws the session or while it ends.
   */
  async askPerson(
    plugin: string,
    args: ModUiAskArgs,
    raise: { context: DispatchContext; signal?: AbortSignal },
  ): Promise<string> {
    const refuse = (name: string, message: string): Error => {
      const error = new Error(`${plugin}: $.ui.ask: ${message}`)
      error.name = name
      return error
    }
    if (!this.ui.canAsk()) throw refuse('NotSupportedError', 'no one to ask — this session is drawn on no page')
    if (this.ending) throw refuse('NotSupportedError', 'the session is ending — no one is asked')
    if (this.unloading.has(plugin)) throw refuse('NotSupportedError', 'the plugin is being turned off — no one is asked')
    if (raise.signal?.aborted) throw refuse('AbortError', 'the call was abandoned')
    const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`
    let failed: unknown
    const settled = await this.toolCall(
      askToolEventOf(args, `modask_${id}`),
      async (arrived, signal) => {
        const asked = askArgsOfArrived(arrived, args)
        try {
          return askCoreAnswered(asked, await this.ui.openAsk(plugin, asked, signal))
        } catch (error) {
          if (error instanceof Error && error.name === 'DismissedError') return askCoreDismissed(asked)
          failed = error
          throw error
        }
      },
      raise.signal,
      raise.context,
    )
    if (!settled.settled) {
      if (raise.signal?.aborted) throw refuse('AbortError', 'the call was abandoned')
      if (failed instanceof Error) throw failed
      throw refuse('Error', 'no answer (the tool.call chain failed)')
    }
    const outcome = askOutcomeOf(settled.result, args.question)
    if ('answer' in outcome) return outcome.answer
    throw refuse(
      outcome.noAnswer === 'the dialog was dismissed' ? 'DismissedError' : 'Error',
      `no answer (${outcome.noAnswer})`,
    )
  }

  /**
   * The person is being waited on — a `$.ui.ask` dialog is open, or a
   * permission prompt of a plugin's `$.tool.call` — so every wall-clock bound
   * of the slot stops until the returned function is called (once; a second
   * call does nothing). A hook's own budget needs none of this: it stops
   * whenever a `$` call or `next` is in flight (`ModDispatcher`).
   */
  waitOnPerson(): () => void {
    this.personAsking += 1
    if (this.personAsking === 1) this.panes.setAsking(true)
    const paused = this.pauseBounds()
    let done = false
    return () => {
      if (done) return
      done = true
      this.personAsking -= 1
      if (this.personAsking === 0) this.panes.setAsking(false)
      paused()
    }
  }

  /** Every wall-clock bound of the slot stops until the returned function
   *  is called (once): an ask, or an open waiting for its pane to close. */
  private pauseBounds(): () => void {
    this.personWaits += 1
    for (const bound of this.bounds) bound.pause()
    let done = false
    return () => {
      if (done) return
      done = true
      this.personWaits -= 1
      for (const bound of [...this.bounds]) bound.resume()
    }
  }

  /**
   * Core of `ui.open`. Asked (the person's command, prompt or press behind
   * it) it is placed at once and may take the whole window. With `wait` it
   * resolves when the pane closes, the slot's clock stopped meanwhile; the
   * call's `signal` aborting closes it as `unload`. Where no surface places
   * it, a waited open answers at once and leaves no new pane behind.
   */
  protected openPane(
    plugin: string,
    args: ModPaneOpenArgs,
    signal?: AbortSignal,
  ): ModPaneOpenResult | Promise<ModPaneOpenResult | ModPaneClosed> {
    const existed = this.panes.get(plugin, args.id) !== undefined
    const opened = this.panes.open(plugin, args, this.personInputs + this.personAsks > 0)
    if (args.wait !== true) return opened
    if (!opened.isPlaced) {
      if (!existed) this.closePaneNow(plugin, args.id, 'unload')
      return opened
    }
    if (signal?.aborted) {
      this.closePaneNow(plugin, args.id, 'unload')
      return Promise.resolve({ isPlaced: true, origin: { kind: 'unload' } })
    }
    const closed = this.panes.waitClose(plugin, args.id)
    const resume = this.pauseBounds()
    const abort = (): void => {
      this.closePaneNow(plugin, args.id, 'unload')
    }
    signal?.addEventListener('abort', abort, { once: true })
    return closed.finally(() => {
      signal?.removeEventListener('abort', abort)
      resume()
    })
  }

  /** Count `pending` as a `$` call in flight until it settles. */
  protected inFlight<T>(pending: Promise<T>): Promise<T> {
    this.callsInFlight += 1
    const settled = () => {
      this.callsInFlight -= 1
    }
    pending.then(settled, settled)
    return pending
  }

  /**
   * Some mod is doing something now: a `$` call is in flight, or the person
   * is being asked. The idle unload (`modIdleUnload.ts`) waits for neither —
   * it never cuts a mod off mid-call.
   */
  isBusy(): boolean {
    return !this.disposed && (this.callsInFlight > 0 || this.personWaits > 0)
  }

  /** Run `work` (a permission prompt, say) as a wait on the person. */
  async whileAskingPerson<T>(work: () => Promise<T>): Promise<T> {
    const done = this.waitOnPerson()
    try {
      return await work()
    } finally {
      done()
    }
  }

  /** A wall-clock bound of `ms` that stops while the person is waited on. */
  protected bound(ms: number, onExpire: () => void): PausableDeadline {
    const bound = new PausableDeadline(onExpire)
    // Begun inside a wait: held until every open wait ends.
    for (let i = 0; i < this.personWaits; i += 1) bound.pause()
    this.bounds.add(bound)
    bound.start(ms)
    return bound
  }

  protected unbound(bound: PausableDeadline): void {
    bound.stop()
    this.bounds.delete(bound)
  }
}
