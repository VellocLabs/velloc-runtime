/**
 * A seat whose worker is lost or stops answering (F-25): its hooks leave the
 * chain, the seat stays, and its module is loaded again one generation on,
 * backed off, given up after too many restarts in a minute.
 */

import { ModPersonWaits } from './ModPersonWaits'
import { errorMessage } from './chainRules'
import type { HeldChildren } from './modChildren'
import type { Loaded, Seat } from './modSeat'
import {
  MOD_RESPAWN_BACKOFF_MS,
  MOD_RESPAWN_LIMIT,
  MOD_RESPAWN_WINDOW_MS,
  MOD_UNRESPONSIVE_TIMEOUTS,
} from './modRuntimeContract'

export abstract class ModSeatRecovery extends ModPersonWaits {
  protected abstract readonly children: HeldChildren
  protected abstract loadSeat(seat: Seat, options?: { fold?: boolean }): Promise<boolean>

  protected seatOfLink(linkId: string): Seat | undefined {
    // A link's id is `<key>#<generation>/<hook>` (ModInstance).
    return this.seats.find(seat => linkId.startsWith(`${seat.key}#${seat.generation}/`))
  }

  /**
   * A hook ran out of time. One is the hook's business (it is skipped). Three
   * in a row, with none answering in between, is a worker that is not
   * answering at all — a module stuck in a synchronous loop blocks every hook
   * it has, each costing its caller a full budget. The only remedy is to
   * terminate it.
   */
  /** Whether `linkId` is a hook of a generation whose worker was lost. */
  protected ofLostWorker(linkId: string): boolean {
    return this.seats.some(seat => {
      if (seat.lostGeneration === undefined || !linkId.startsWith(`${seat.key}#`)) return false
      const generation = /^(\d+)\//.exec(linkId.slice(seat.key.length + 1))?.[1]
      return generation !== undefined && Number(generation) <= seat.lostGeneration
    })
  }

  protected hookTimedOut(linkId: string): void {
    const seat = this.seatOfLink(linkId)
    if (seat) this.seatTimedOut(seat)
  }

  protected seatTimedOut(seat: Seat): void {
    if (!seat.loaded) return
    seat.timeouts += 1
    if (seat.timeouts < MOD_UNRESPONSIVE_TIMEOUTS) return
    this.lost(
      seat,
      seat.loaded,
      `it stopped answering (${MOD_UNRESPONSIVE_TIMEOUTS} hooks in a row ran out of time)`,
    )
  }

  /** A seat's worker is gone, or as good as: take its hooks out of the chain
   *  (so the next dispatch does not wait on it), keep the seat, and restart. */
  protected lost(seat: Seat, loaded: Loaded, reason: string): void {
    if (this.disposed || seat.loaded !== loaded) return
    seat.loaded = undefined
    seat.lostGeneration = seat.generation
    loaded.instance.dispose({ keepSeat: true })
    loaded.worker.close()
    this.bookings?.dropSeat(seat.key)
    this.children.closeSeat(seat.key)
    // "A removed one's commands disappear"; the restart's `session.start`
    // registers them again. Its status line and notices go the same way.
    this.commands.unregisterSeat(seat.key)
    this.forgetTools(seat.ref.plugin)
    // Its nouns stay on the table while the restart is pending: a call of
    // one says the provider is not loaded, and the restart's step provides
    // them again (or `loadSeat` drops them).
    this.ui.clearPlugin(seat.ref.plugin)
    this.pluginGone(seat.ref.plugin)
    this.restartLater(seat, reason)
  }

  /** Schedule the seat's next load — or give the seat up, when it has been
   *  restarted too often. */
  protected restartLater(seat: Seat, reason: string): void {
    const now = Date.now()
    seat.restarts = seat.restarts.filter(at => now - at < MOD_RESPAWN_WINDOW_MS)
    if (seat.restarts.length >= MOD_RESPAWN_LIMIT) {
      this.dispatcher.unregister(seat.key)
      this.note(seat, {
        state: 'dead',
        reason: `${reason}; restarted ${MOD_RESPAWN_LIMIT} times within a minute, so it stays off until the session is reloaded`,
      })
      this.options.report(
        `${seat.ref.plugin}: the hooks module stopped — ${reason}. It was restarted ` +
          `${MOD_RESPAWN_LIMIT} times within a minute and stays off until the session is reloaded`,
      )
      return
    }
    const backoff = this.options.respawnBackoffMs ?? MOD_RESPAWN_BACKOFF_MS
    const delay = backoff[Math.min(seat.restarts.length, backoff.length - 1)] ?? 0
    this.note(seat, { state: 'crashed', reason })
    this.options.report(
      `${seat.ref.plugin}: the hooks module stopped — ${reason}; restarting it in ${delay}ms`,
    )
    seat.timer = setTimeout(() => {
      seat.timer = undefined
      void this.respawn(seat)
    }, delay)
  }

  /** Load the seat's module again, one generation on, and raise its
   *  `session.start` — "a later one runs its hooks alone". */
  private async respawn(seat: Seat): Promise<void> {
    if (this.disposed || !this.seats.includes(seat) || seat.loaded) return
    seat.restarts.push(Date.now())
    seat.generation += 1
    try {
      if (!(await this.loadSeat(seat))) return
      this.options.report(
        `${seat.ref.plugin}: the hooks module was restarted (generation ${seat.generation})`,
      )
      await this.sessionStart(seat.key)
      this.stateUnheardBy(seat.key)
    } catch (error) {
      this.options.report(`${seat.ref.plugin}: restart failed: ${errorMessage(error)}`)
    }
  }
}
