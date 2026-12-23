/**
 * The update notice of a Linux client (F-30): check the channel's Linux
 * manifest and say when a newer version is out. It downloads and installs
 * nothing; the person gets the package from the download page.
 *
 * Contract: one check at a time, and a check never throws. The phase is
 * `idle` or `notice`; a check that fails changes nothing.
 */
import type { AppUpdateState } from './appUpdateProtocol'
import { parseUpdateManifest, shouldInstall } from './updateManifest'

export type UpdateNoticeHost = {
  currentVersion(): Promise<string>
  fetchText(url: string, maxBytes: number): Promise<{ status: number; text: string }>
  /** Opens a web page in the person's default browser. */
  openPage(url: string): Promise<void>
}

export type UpdateNoticeServiceOptions = {
  host: UpdateNoticeHost
  manifestUrl: string
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  firstCheckDelayMs?: number
  checkIntervalMs?: number
  report?: (line: string) => void
}

const MANIFEST_MAX_BYTES = 64 * 1024
const DOWNLOAD_PAGE_ORIGIN = 'https://velloc.app'

export class UpdateNoticeService {
  private state: AppUpdateState = { available: true, phase: 'idle' }
  private page: string | null = null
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

  /** Nothing is ever installed, so there is nothing to restart into. */
  async relaunch(): Promise<void> {
    throw new Error('no installed update is waiting for a restart')
  }

  /** Open the download page. Rejects unless the phase is `notice`. */
  async openDownload(): Promise<void> {
    if (this.page === null) throw new Error('no newer version is known')
    await this.options.host.openPage(this.page)
  }

  private schedule(ms: number): void {
    if (this.disposed) return
    this.timer = (this.options.setTimer ?? setTimeout)(() => {
      this.timer = null
      void this.check().finally(() => this.schedule(this.options.checkIntervalMs ?? 6 * 60 * 60_000))
    }, ms)
  }

  private async runCheck(): Promise<void> {
    const { host, manifestUrl } = this.options
    const current = await host.currentVersion()
    const response = await host.fetchText(manifestUrl, MANIFEST_MAX_BYTES)
    // The channel has no Linux release.
    if (response.status === 404) return
    if (response.status !== 200) throw new Error(`manifest request answered ${response.status}`)
    const manifest = parseUpdateManifest(JSON.parse(response.text))
    if ('error' in manifest) throw new Error(manifest.error)
    // Security: the page opens in the person's browser, so it is only ever ours.
    if (new URL(manifest.url).origin !== DOWNLOAD_PAGE_ORIGIN) {
      throw new Error('the download page is not on velloc.app')
    }
    const newer = shouldInstall(current, manifest)
    this.page = newer ? manifest.url : null
    this.publish({
      available: true,
      phase: newer ? 'notice' : 'idle',
      current,
      ...(newer ? { target: manifest.version } : {}),
      checkedAt: (this.options.now ?? Date.now)(),
    })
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
