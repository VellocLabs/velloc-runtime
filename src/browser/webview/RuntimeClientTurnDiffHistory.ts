import type { AgentWorkerInboundMessage } from '../worker/workerProtocol'
import type { BrowserRuntimeClientState } from './browserRuntimeClientState'

/** What the turn-diff history ask reads on its client. */
export interface TurnDiffHistoryHost {
  getState(): BrowserRuntimeClientState
  subscribe(listener: (state: BrowserRuntimeClientState) => void): () => void
  hasTransport(): boolean
  startOnce(): Promise<void>
  post(message: AgentWorkerInboundMessage): void | Promise<void>
}

/**
 * Asks the runtime for the session's turn-diff history (F-9). The manager
 * answers only for a session it has registered: an ask sent between
 * `worker.init` and the first snapshot is refused with an error that reaches
 * no session client, so the ask waits for the open. Asks made while one is
 * waiting join it.
 */
export class RuntimeClientTurnDiffHistory {
  private pending: Promise<void> | null = null

  constructor(private readonly host: TurnDiffHistoryHost) {}

  request(): Promise<void> {
    if (this.pending) return this.pending
    const ask = this.ask().finally(() => {
      if (this.pending === ask) this.pending = null
    })
    this.pending = ask
    return ask
  }

  private async ask(): Promise<void> {
    await this.host.startOnce()
    if (!(await this.whenOpened())) return
    await this.host.post({ type: 'worker.getTurnDiffHistory' })
  }

  /**
   * Resolves true once the session has a snapshot (`worker.uiReady` or
   * `worker.ready`), false when this start will not give it one: the client
   * became a read-only view or was disposed. An `error` status keeps waiting,
   * since a later open can still bring the snapshot.
   */
  private whenOpened(): Promise<boolean> {
    const settled = (state: BrowserRuntimeClientState): boolean | null => {
      if (state.snapshot) return true
      if (state.transcriptOnly || !this.host.hasTransport()) return false
      return null
    }
    const now = settled(this.host.getState())
    if (now !== null) return Promise.resolve(now)
    return new Promise(resolve => {
      let result: boolean | null = null
      const unsubscribe = this.host.subscribe(state => {
        if (result !== null) return
        result = settled(state)
        if (result === null) return
        resolve(result)
        queueMicrotask(() => unsubscribe())
      })
    })
  }
}
