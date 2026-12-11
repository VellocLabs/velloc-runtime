/**
 * The operating system's default web browser, reached from the runtime (F-24):
 * its display name, and opening a URL in it rather than in Velloc's own
 * windows. Windows only; elsewhere both answer "not available".
 * Both run Windows PowerShell, a tool id the host's shell service allows, in
 * the user's home folder (the service refuses a spawn without a valid cwd).
 * Security: the scripts are constants; the URL reaches the child only as the
 * `VELLOC_OPEN_URL` environment variable, never in the command text, so it is
 * never parsed as code. Callers pass only URLs they built.
 */
import type { NativeStreamChild, NativeStreamHandlers } from '../bridge/nativePrimitives'

type ChildSpec = { file: string; args: string[]; cwd: string; env?: Record<string, string> }

export type ArgvSpawner = (
  spec: ChildSpec,
  handlers: NativeStreamHandlers,
) => Promise<NativeStreamChild>

/**
 * Why an open failed, never carrying the URL or the child's output:
 * `bad_url`, `no_host`, `refused:<host error code>` (the spawn was not
 * started), `exit:<code>`, `timeout`.
 */
export type OpenResult = { opened: true } | { opened: false; reason: string }

export type SystemBrowser = {
  /** The default browser's product name, or null when it cannot be told. */
  name(): Promise<string | null>
  /** Opens `url` (http or https) in the default browser. */
  open(url: string): Promise<OpenResult>
}

const POWERSHELL = 'powershell'
const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']
const OPEN_URL_VAR = 'VELLOC_OPEN_URL'

/** Prints the ProgId of the https association. */
const READ_PROG_ID =
  "(Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice' -Name ProgId -ErrorAction Stop).ProgId"
/** Hands the URL in the environment to the shell's URL handler. */
const OPEN_URL = `Start-Process -FilePath $env:${OPEN_URL_VAR} -ErrorAction Stop`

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

/** `spawner` answers null while no host is attached, `homeDir` while the user's home is unknown. */
export function createSystemBrowser(
  spawner: () => ArgvSpawner | null,
  homeDir: () => string | null,
): SystemBrowser {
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
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        return { opened: false, reason: 'bad_url' }
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { opened: false, reason: 'bad_url' }
      const spawn = spawner()
      const cwd = homeDir()
      if (!spawn || !cwd) return { opened: false, reason: 'no_host' }
      const { code, failure } = await runToExit(spawn, {
        file: POWERSHELL,
        cwd,
        args: [...POWERSHELL_ARGS, OPEN_URL],
        env: { [OPEN_URL_VAR]: parsed.href },
      })
      if (code === 0) return { opened: true }
      return { opened: false, reason: failure ?? `exit:${code ?? 'none'}` }
    },
  }
}
