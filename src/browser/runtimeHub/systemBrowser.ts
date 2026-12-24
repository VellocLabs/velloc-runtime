/**
 * The operating system's default web browser, reached from the runtime (F-24):
 * its display name, and opening a URL in it rather than in Velloc's own
 * windows. Opening is the host's `ui.openExternal`: the browser process
 * launches it, so a browser it starts is no child of the shell service (whose
 * children die with their job). The name is read through Windows PowerShell,
 * a tool id the shell service allows, in the user's home folder (it refuses a
 * spawn without a valid cwd); elsewhere it is null.
 * Also the installed browsers that can show a page in an app window (a window
 * with no tab strip or address bar) and opening a URL in one: the host's
 * `ui.listAppBrowsers` / `ui.openAppWindow`, again launched by the browser
 * process.
 * Security: the read script is a constant. Only http/https URLs are opened,
 * and callers pass only URLs they built. A browser is named by id; the host
 * resolves its executable.
 */
import type { NativeStreamChild, NativeStreamHandlers } from '../bridge/nativePrimitives'
import { isAppWindowBrowser, type AppWindowBrowser } from '../bridge/protocol/appWindow'

type ChildSpec = { file: string; args: string[]; cwd: string }

export type ArgvSpawner = (
  spec: ChildSpec,
  handlers: NativeStreamHandlers,
) => Promise<NativeStreamChild>

/** Hands an http/https URL to the host's `ui.openExternal`; rejects with the host's error. */
export type ExternalOpener = (url: string) => Promise<void>

/** The host's app-window actions (`ui.listAppBrowsers`, `ui.openAppWindow`, `ui.focusAppWindow`). */
export type AppWindowHost = {
  list(): Promise<AppWindowBrowser[]>
  open(browser: AppWindowBrowser, url: string): Promise<void>
  /** Whether the host can bring an app window to the front. */
  canFocus(): boolean
  /** False too on a host without the action. */
  focus(browser: AppWindowBrowser, url: string, skip: number): Promise<boolean>
}

/**
 * Why an open failed, never carrying the URL: `bad_url`, `bad_browser`,
 * `no_host` (no host, or one without the action), `refused:<host error code>`.
 */
export type OpenResult = { opened: true } | { opened: false; reason: string }

export type SystemBrowser = {
  /** The default browser's product name, or null when it cannot be told. */
  name(): Promise<string | null>
  /** Opens `url` (http or https) in the default browser. */
  open(url: string): Promise<OpenResult>
  /** The installed browsers that can open an app window; empty when the host cannot tell. */
  appBrowsers(): Promise<AppWindowBrowser[]>
  /** Whether `focusApp` can ever find a window on this host. */
  canFocusApp(): boolean
  /** Brings an app window `browser` has open at `url`'s address to the front, the topmost after `skip` others; false when there is none. */
  focusApp(browser: AppWindowBrowser, url: string, skip: number): Promise<boolean>
  /** Opens `url` (http or https) in an app window of `browser`. */
  openApp(browser: AppWindowBrowser, url: string): Promise<OpenResult>
}

const POWERSHELL = 'powershell'
const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']

/** Prints the ProgId of the https association. */
const READ_PROG_ID =
  "(Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice' -Name ProgId -ErrorAction Stop).ProgId"

/** ProgId prefixes of common browsers, longest match first by listing order. */
const BROWSER_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['ChromeHTML', 'Google Chrome'],
  ['ChromeBHTML', 'Google Chrome Beta'],
  ['ChromeDHTML', 'Google Chrome Dev'],
  ['MSEdgeHTM', 'Microsoft Edge'],
  ['FirefoxURL', 'Firefox'],
  ['BraveHTML', 'Brave'],
  ['OperaStable', 'Opera'],
  ['OperaGXStable', 'Opera GX'],
  ['VivaldiHTM', 'Vivaldi'],
  ['ArcHTML', 'Arc'],
]

/** The browser a `UserChoice` ProgId names, or null for an unknown one. */
export function browserNameOfProgId(progId: string): string | null {
  const exact = BROWSER_NAMES.find(([prefix]) => progId === prefix)
  if (exact) return exact[1]
  const prefixed = BROWSER_NAMES.find(([prefix]) => progId.startsWith(prefix))
  return prefixed ? prefixed[1] : null
}

/** The ProgId the read script printed, or null when it printed nothing. */
export function progIdOfOutput(output: string): string | null {
  const line = output.split(/\r?\n/).map(part => part.trim()).find(part => part.length > 0)
  return line ?? null
}

type ChildOutcome = { code: number | null; stdout: string; failure?: string }

/** The host's code for a refused spawn, or the error's name. */
function refusalOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string' && code) return code
  return error instanceof Error ? error.name : 'unknown'
}

/** Runs one argv child to its exit; its stdout text and exit code. A child
 *  still running at the timeout is killed and its stream released. */
async function runToExit(
  spawn: ArgvSpawner,
  spec: ChildSpec,
  timeoutMs = 10_000,
): Promise<ChildOutcome> {
  const decoder = new TextDecoder()
  let stdout = ''
  let child: NativeStreamChild | null = null
  let timedOut = false
  return new Promise(resolve => {
    let done = false
    const finish = (code: number | null, failure?: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, stdout: stdout + decoder.decode(), ...(failure ? { failure } : {}) })
    }
    const stop = (running: NativeStreamChild) => {
      void running.kill().catch(() => false).finally(() => running.detach())
    }
    const timer = setTimeout(() => {
      timedOut = true
      if (child) stop(child)
      finish(null, 'timeout')
    }, timeoutMs)
    spawn(spec, {
      onOutput: (stream, data) => {
        if (stream === 'stdout') stdout += decoder.decode(data, { stream: true })
      },
      onExit: exit => finish(typeof exit.exitCode === 'number' ? exit.exitCode : null),
    }).then(
      started => {
        child = started
        if (timedOut) stop(started)
      },
      error => finish(null, `refused:${refusalOf(error)}`),
    )
  })
}

/** `url` as an http/https URL's text, or null for anything else. */
function webUrlOf(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
}

/** Each source answers null while it is unavailable: no host attached, the
 *  user's home unknown, or a host without `ui.openExternal` / `ui.appWindow`. */
export function createSystemBrowser(sources: {
  spawner: () => ArgvSpawner | null
  homeDir: () => string | null
  opener: () => ExternalOpener | null
  appWindows?: () => AppWindowHost | null
}): SystemBrowser {
  const { spawner, homeDir, opener } = sources
  const appWindows = () => sources.appWindows?.() ?? null
  return {
    async name() {
      const spawn = spawner()
      const cwd = homeDir()
      if (!spawn || !cwd) return null
      const { code, stdout } = await runToExit(spawn, {
        file: POWERSHELL,
        cwd,
        args: [...POWERSHELL_ARGS, READ_PROG_ID],
      })
      if (code !== 0) return null
      const progId = progIdOfOutput(stdout)
      return progId ? browserNameOfProgId(progId) : null
    },
    async open(url) {
      const href = webUrlOf(url)
      if (href === null) return { opened: false, reason: 'bad_url' }
      const open = opener()
      if (!open) return { opened: false, reason: 'no_host' }
      try {
        await open(href)
        return { opened: true }
      } catch (error) {
        return { opened: false, reason: `refused:${refusalOf(error)}` }
      }
    },
    async appBrowsers() {
      const host = appWindows()
      if (!host) return []
      try {
        return (await host.list()).filter(isAppWindowBrowser)
      } catch {
        return []
      }
    },
    canFocusApp: () => appWindows()?.canFocus() === true,
    async focusApp(browser, url, skip) {
      const href = webUrlOf(url)
      const host = appWindows()
      if (href === null || !host) return false
      try {
        return await host.focus(browser, href, skip)
      } catch {
        return false
      }
    },
    async openApp(browser, url) {
      if (!isAppWindowBrowser(browser)) return { opened: false, reason: 'bad_browser' }
      const href = webUrlOf(url)
      if (href === null) return { opened: false, reason: 'bad_url' }
      const host = appWindows()
      if (!host) return { opened: false, reason: 'no_host' }
      try {
        await host.open(browser, href)
        return { opened: true }
      } catch (error) {
        return { opened: false, reason: `refused:${refusalOf(error)}` }
      }
    },
  }
}
