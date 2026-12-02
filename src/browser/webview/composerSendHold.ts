/**
 * A composer send made before the session can decide it. The text stays in
 * the composer and the send goes out when the session is ready. A second
 * send, or `cancel()` (the composer calls it on an edit), drops it. No clock
 * is involved: the wait ends on readiness or on the person.
 */
export type ComposerSendHold = {
  /** Readiness as of the latest snapshot. Turning ready runs a kept send. */
  setReady(ready: boolean): void
  isReady(): boolean
  /** A send is kept and has not gone out. */
  isWaiting(): boolean
  subscribe(listener: () => void): () => void
  /**
   * Runs `send` now when ready, else keeps it. Asked again while a send is
   * kept, it drops the kept one and keeps nothing.
   */
  request(send: () => void): 'sent' | 'held' | 'cancelled'
  /** Drops a kept send; nothing happens when none is kept. */
  cancel(): void
}

export function createComposerSendHold(options: { onCancel?: () => void } = {}): ComposerSendHold {
  let ready = false
  let kept: (() => void) | null = null
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const listener of [...listeners]) listener()
  }
  const cancel = () => {
    if (!kept) return
    kept = null
    options.onCancel?.()
    changed()
  }
  return {
    setReady(next) {
      ready = next
      if (!ready || !kept) return
      const send = kept
      kept = null
      changed()
      send()
    },
    isReady: () => ready,
    isWaiting: () => kept !== null,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    request(send) {
      if (kept) {
        cancel()
        return 'cancelled'
      }
      if (ready) {
        send()
        return 'sent'
      }
      kept = send
      changed()
      return 'held'
    },
    cancel,
  }
}
