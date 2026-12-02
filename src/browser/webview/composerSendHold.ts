/**
 * A composer send made before the session can decide it. The text stays in
 * the composer and the send goes out when the session is ready. `cancel()`
 * drops it: the composer calls it on an edit and on a press of its Send
 * button. No clock is involved: the wait ends on readiness or on the person.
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
   * kept, it changes nothing: the kept one stays.
   */
  request(send: () => void): 'sent' | 'held'
  /** Drops a kept send; nothing happens when none is kept. */
  cancel(): void
  /**
   * Resolves when the session is ready: at once in a ready session. For a
   * message that did not come from the composer's send, which has no text
   * in the box to keep. In another session's thread it does not wait.
   */
  untilReady(): Promise<void>
  /**
   * Whether the thread shows another session than the one on screen. While
   * it does, a kept send is dropped and `untilReady` resolves without
   * readiness, waits already made included: the caller's own check refuses
   * the message.
   */
  setForeignThread(foreign: boolean): void
}

export function createComposerSendHold(options: { onCancel?: () => void } = {}): ComposerSendHold {
  let ready = false
  let foreign = false
  let kept: (() => void) | null = null
  const onReady = new Set<() => void>()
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
  const releaseWaiters = () => {
    for (const resolve of [...onReady]) resolve()
    onReady.clear()
  }
  return {
    setForeignThread(next) {
      foreign = next
      if (!foreign) return
      cancel()
      releaseWaiters()
    },
    setReady(next) {
      ready = next
      if (!ready) return
      releaseWaiters()
      if (!kept) return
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
      if (kept) return 'held'
      if (ready) {
        send()
        return 'sent'
      }
      kept = send
      changed()
      return 'held'
    },
    cancel,
    untilReady() {
      if (ready || foreign) return Promise.resolve()
      return new Promise<void>(resolve => {
        onReady.add(resolve)
      })
    },
  }
}
