/** The Stop frame of an `AgentRuntimeWorker`. */

import type { AgentRuntimeWorker } from './AgentRuntimeWorker'

/** `worker.interrupt`. */
export async function onInterrupt(
  this: AgentRuntimeWorker,
): Promise<void> {
  this.stopsAsked += 1
  // Wait for init in case Stop is clicked during the createBrowserRuntime
  // window. Without this, a fast Stop hits an empty `this.runtime` and
  // silently no-ops (isBusy is false), then a moments-later
  // submitMessage races against a half-initialized engine.
  await this.waitForInit()
  // Re-entrant interrupts are a no-op. The first one already aborted
  // the controller; hitting the route again would just re-fire the
  // actor-stop request and do nothing else.
  if (!this.turns.beginStopping()) {
    // Nothing runs, but turns may wait for the record: Stop ends those too.
    if (this.recordUnreadable) this.turns.clearForInterrupt()
    this.emit({
      type: 'worker.state',
      payload: this.getSnapshot(),
    })
    return
  }
  // Drop the saved "next message": auto-running it after Stop would
  // resurrect the conversation the user just halted.
  this.turns.clearForInterrupt()
  this.scopePermissions.resolveAllAsAbort()
  // Fire-and-forget: cancel the hosted browser actor task for this
  // session so `browser_*` Mojo traffic unwinds alongside the
  // abort. Without this, the actor keeps running until the Stop
  // hook at natural turn-end (which doesn't fire on abort — see
  // engine/turnLoop.ts abort-path early return).
  this.scheduleActorStopForInterrupt()
  this.runtime?.engine.cancelTurn()
  this.emit({
    type: 'worker.state',
    payload: this.getSnapshot(),
  })
  return
}
