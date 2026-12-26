/**
 * The update notice of an Ubuntu client (F-30). The system's updater installs
 * new versions; this service says when apt has one (`notice`), and when one is
 * installed and the running client is still the old one (`ready`).
 *
 * Contract: one check at a time, and a check never throws. The phase is
 * `idle`, `notice` or `ready`; a failed request for the index keeps what the last
 * one said. There is no `notice` while the package's apt source is missing or off.
 */
import type { AppUpdateState } from './appUpdateProtocol'
import {
  APT_INDEX_URLS,
  APT_SOURCE_FILE,
  INSTALLED_PACKAGE_FILE,
  isNewer,
  newestInIndex,
  parseInstalledPackage,
  sourceEnabled,
  type InstalledPackage,
} from './aptPackage'

export type UpdateNoticeHost = {
  currentVersion(): Promise<string>
  fetchText(url: string, maxBytes: number): Promise<{ status: number; text: string }>
  /** The file's text, or null when there is none. */
  readText(path: string): Promise<string | null>
  relaunch(): Promise<void>
}

export type UpdateNoticeServiceOptions = {
  host: UpdateNoticeHost
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  firstCheckDelayMs?: number
  /** Between two looks at the installed package. */
  checkIntervalMs?: number
  /** Between two requests for the index. */
  indexIntervalMs?: number
  report?: (line: string) => void
}

const INDEX_MAX_BYTES = 64 * 1024

export class UpdateNoticeService {
  private state: AppUpdateState = { available: true, phase: 'idle' }
  /** What the channel's index offered when it was last read. */
  private offered: InstalledPackage | null = null
  private asked: { channel: string; at: number } | null = null
  private readonly listeners = new Set<(state: AppUpdateState) => void>()
  private running: Promise<void> | null = null
  private timer: unknown = null
  private disposed = false

  constructor(private readonly options: UpdateNoticeServiceOptions) {}

  getState(): AppUpdateState {
    return { ...this.state }
  }

  onStateChange(listener: (state: AppUpdateState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Schedule the first check and every later one. */
  start(): void {
    this.schedule(this.options.firstCheckDelayMs ?? 5 * 60_000)
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== null) (this.options.clearTimer ?? defaultClearTimer)(this.timer)
    this.timer = null
    this.listeners.clear()
  }

  /** Run one check now, or join the one in flight. */
  check(): Promise<void> {
    this.running ??= this.runCheck()
      .catch(error => this.report(`check failed: ${messageOf(error)}`))
      .finally(() => {
        this.running = null
      })
    return this.running
  }

  /** Restart into the installed version. Rejects unless the phase is `ready`. */
  async relaunch(): Promise<void> {
    if (this.state.phase !== 'ready') throw new Error('no installed update is waiting for a restart')
    await this.options.host.relaunch()
  }

  private schedule(ms: number): void {
    if (this.disposed) return
    this.timer = (this.options.setTimer ?? setTimeout)(() => {
      this.timer = null
      void this.check().finally(() => this.schedule(this.options.checkIntervalMs ?? 2 * 60_000))
    }, ms)
  }

  private async runCheck(): Promise<void> {
    const { host } = this.options
    const line = await host.readText(INSTALLED_PACKAGE_FILE)
    // An older package, or one that is being replaced right now.
    if (line === null) return
    const installed = parseInstalledPackage(line)
    if (!installed) throw new Error(`${INSTALLED_PACKAGE_FILE} is not understood`)
    const current = await host.currentVersion()
    if (isNewer(installed.version, current)) {
      this.show('ready', current, installed.version)
      return
    }
    if (!sourceEnabled(await host.readText(APT_SOURCE_FILE))) {
      this.show('idle', current)
      return
    }
    try {
      await this.readIndex(installed)
    } finally {
      const { offered } = this
      if (offered?.channel === installed.channel && isNewer(offered.version, current)) {
        this.show('notice', current, offered.version)
      } else {
        this.show('idle', current)
      }
    }
  }

  private async readIndex({ channel }: InstalledPackage): Promise<void> {
    const at = (this.options.now ?? Date.now)()
    const due = this.asked?.channel !== channel
      || at - this.asked.at >= (this.options.indexIntervalMs ?? 6 * 60 * 60_000)
    if (!due) return
    this.asked = { channel, at }
    const response = await this.options.host.fetchText(APT_INDEX_URLS[channel], INDEX_MAX_BYTES)
    // The channel has no index.
    if (response.status === 404) return
    if (response.status !== 200) throw new Error(`the apt index answered ${response.status}`)
    const version = newestInIndex(response.text)
    if (!version) throw new Error('the apt index names no version')
    this.offered = { channel, version }
  }

  /** Publishes a state that differs from the present one. */
  private show(phase: 'idle' | 'notice' | 'ready', current: string, target?: string): void {
    const { state } = this
    if (state.phase === phase && state.current === current && state.target === target) return
    this.publish({ available: true, phase, current, ...(target ? { target } : {}) })
  }

  private publish(next: AppUpdateState): void {
    if (this.disposed) return
    this.state = next
    for (const listener of [...this.listeners]) {
      try {
        listener(this.getState())
      } catch (error) {
        this.report(`a state listener failed: ${messageOf(error)}`)
      }
    }
  }

  private report(line: string): void {
    ;(this.options.report ?? (text => console.warn(`[app-update] ${text}`)))(line)
  }
}

function defaultClearTimer(handle: unknown): void {
  clearTimeout(handle as ReturnType<typeof setTimeout>)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
