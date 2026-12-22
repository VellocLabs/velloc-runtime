/** Contract: a live sub-agent run waiting between turns on its background shells, and the shells released when a run ends. (F-2) */
import type { SubAgentRunState } from './taskTypes'
import type { SubAgentHost } from './subAgentHost'

export class SubAgentShellWaits {
  /** Runs between turns, woken by a shell result or the last shell ending,
   *  by native id. */
  private readonly shellWaits = new Map<string, () => void>()

  constructor(
    private readonly host: SubAgentHost,
    private readonly agentTask: (id: string) => SubAgentRunState | undefined,
  ) {}

  /**
   * Contract: hold a run between turns until a shell result is queued for it
   * or its last running shell ends; false when the run was aborted meanwhile.
   * No timeout: a shell that never ends keeps the run waiting until it is
   * stopped. `awaitingShells` shows the running count meanwhile. (F-2)
   */
  async awaitShellResult(
    sessionId: string,
    state: SubAgentRunState,
    signal: AbortSignal,
  ): Promise<boolean> {
    const ready = (): boolean =>
      (this.host.hasTaskNotifications?.(sessionId) ?? false) || this.runningShells(sessionId) === 0
    if (ready()) return !signal.aborted
    state.awaitingShells = this.runningShells(sessionId)
    this.host.scheduleSummary()
    const releasePolling = this.host.holdShellPolling?.(sessionId)
    await new Promise<void>(resolve => {
      const done = (): void => {
        if (this.shellWaits.get(sessionId) === done) this.shellWaits.delete(sessionId)
        signal.removeEventListener('abort', done)
        releasePolling?.()
        resolve()
      }
      const check = (): void => {
        if (signal.aborted || ready()) done()
      }
      this.shellWaits.set(sessionId, check)
      signal.addEventListener('abort', done, { once: true })
      check()
    })
    delete state.awaitingShells
    this.host.scheduleSummary()
    return !signal.aborted
  }

  /** The count of running background shells `sessionId` owns changed; called
   *  after the ended shell's result, if any, was queued. */
  runningShellsChanged(sessionId: string, running: number): void {
    const state = this.agentTask(sessionId)
    if (!state || state.awaitingShells === undefined) return
    state.awaitingShells = running
    this.host.scheduleSummary()
    this.shellWaits.get(sessionId)?.()
  }

  /** A task result was queued for `sessionId`: wake it if it is between turns. */
  taskResultQueued(sessionId: string): void {
    this.shellWaits.get(sessionId)?.()
  }

  runningShells(sessionId: string): number {
    return this.host.runningShellCount?.(sessionId) ?? 0
  }

  /**
   * Contract: a run that ends kills its running shells (each kept as a
   * `stopped` record) and, unless its parent is going away with it, hands any
   * result still queued for it to the parent, so nothing is lost with the
   * session.
   */
  releaseShells(sessionId: string, spawnerSessionId: string, handOver: boolean): void {
    if (this.runningShells(sessionId) > 0) this.host.stopOwnedShells?.(sessionId)
    if (handOver) this.host.handOverTaskResults?.(sessionId, spawnerSessionId)
  }
}
