/**
 * The boot welcome's feed from the guest (P-6): the panel host's runtime port,
 * its only way to `shell/<panelId>`, and the build time its footer shows. Both
 * ride the SharedWorker and land when it starts, so they are sent before any
 * boot step that waits on the runtime; sent after one, the panel's first
 * snapshot can already say the welcome is dismissed.
 */
import { setupPanelHostBootstrap, type PanelHostBootstrapHandle } from './panelHostBootstrap'

export type WindowChromeOptions = {
  hostWindow: WindowProxy
  hostOrigin: string
  sharedWorkerPort: MessagePort
  homeDir: string
  /** `''` when unknown: nothing is published. */
  buildTime: string
  publishBuildInfo(buildTime: string): void
  trace(message: string, details?: unknown): void
  /** Listener target for the panel's attach messages; `globalThis` by default. */
  target?: EventTarget
}

/** Publishes the build time and starts forwarding the panel host's port. Never throws. */
export function startWindowChrome(options: WindowChromeOptions): PanelHostBootstrapHandle | null {
  if (options.buildTime) {
    try {
      options.publishBuildInfo(options.buildTime)
    } catch (e) {
      options.trace('build time publish failed', {
        message: e instanceof Error ? e.message : String(e),
      })
    }
  }
  try {
    const handle = setupPanelHostBootstrap({
      hostWindow: options.hostWindow,
      hostOrigin: options.hostOrigin,
      sharedWorkerPort: options.sharedWorkerPort,
      homeDir: options.homeDir,
      ...(options.target ? { target: options.target } : {}),
    })
    options.trace('webUi bridge bootstrap installed', {
      hostOrigin: options.hostOrigin,
      homeDirKnown: options.homeDir.length > 0,
    })
    return handle
  } catch (e) {
    options.trace('webUi bridge bootstrap install failed', {
      message: e instanceof Error ? e.message : String(e),
    })
    return null
  }
}

/** The window chrome first, then `settleTheme`, which may wait on the runtime. */
export async function startWindowChromeThenSettleTheme(
  options: WindowChromeOptions,
  settleTheme: () => Promise<unknown>,
): Promise<void> {
  startWindowChrome(options)
  await settleTheme()
}
