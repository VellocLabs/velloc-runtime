/**
 * Retries of settings-configured MCP servers whose connect failed (F-10).
 *
 * Contract: `failed(name, retry)` arms the next retry of `name` after the
 * next delay in `delays`; once every delay is used, the server stays failed
 * until something else connects it. `connected(name)` resets the count.
 * `cancel(name)` drops a pending retry; `close()` drops them all and makes
 * every later call a no-op. `retry` is called at most once per arm.
 */
export const NATIVE_CONNECT_RETRY_DELAYS_MS: readonly number[] = [2_000, 8_000, 30_000]

export class NativeConnectRetries {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly used = new Map<string, number>()
  private closed = false

  constructor(private readonly delays: readonly number[] = NATIVE_CONNECT_RETRY_DELAYS_MS) {}

  failed(name: string, retry: () => void): void {
    if (this.closed) return
    this.cancel(name)
    const used = this.used.get(name) ?? 0
    const delay = this.delays[used]
    if (delay === undefined) return
    this.used.set(name, used + 1)
    this.timers.set(
      name,
      setTimeout(() => {
        this.timers.delete(name)
        if (!this.closed) retry()
      }, delay),
    )
  }

  connected(name: string): void {
    this.cancel(name)
    this.used.delete(name)
  }

  cancel(name: string): void {
    const timer = this.timers.get(name)
    if (timer !== undefined) clearTimeout(timer)
    this.timers.delete(name)
  }

  /** True while a retry of `name` is armed. */
  pending(name: string): boolean {
    return this.timers.has(name)
  }

  close(): void {
    this.closed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.used.clear()
  }
}
