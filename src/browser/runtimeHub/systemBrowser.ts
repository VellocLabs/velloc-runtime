/**
 * The operating system's default web browser, reached from the runtime (F-24):
 * its display name, and opening a URL in it rather than in Velloc's own
 * windows. Windows only; elsewhere both answer "not available".
 * Security: every call is an argv spawn (no shell), so a URL is one argument
 * and never parsed as a command. Callers pass only URLs they built.
 */
import type { NativeStreamChild, NativeStreamHandlers } from '../bridge/nativePrimitives'

export type ArgvSpawner = (
  spec: { file: string; args: string[] },
  handlers: NativeStreamHandlers,
) => Promise<NativeStreamChild>

export type SystemBrowser = {
  /** The default browser's product name, or null when it cannot be told. */
  name(): Promise<string | null>
  /** Opens `url` (http or https) in the default browser; false when it could not start. */
  open(url: string): Promise<boolean>
}

const USER_CHOICE_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice'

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

/** The ProgId value in `reg query … /v ProgId` output, or null. */
export function progIdOfRegOutput(output: string): string | null {
  const match = /^\s*ProgId\s+REG_SZ\s+(\S.*?)\s*$/m.exec(output)
  return match ? match[1]! : null
}

/** Runs one argv child to its exit; its stdout text and exit code. A child
 *  still running at the timeout is killed and its stream released. */
async function runToExit(
  spawn: ArgvSpawner,
  spec: { file: string; args: string[] },
  timeoutMs = 5_000,
): Promise<{ code: number | null; stdout: string }> {
  const decoder = new TextDecoder()
  let stdout = ''
  let child: NativeStreamChild | null = null
  let timedOut = false
  return new Promise(resolve => {
    let done = false
    const finish = (code: number | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, stdout: stdout + decoder.decode() })
    }
    const stop = (running: NativeStreamChild) => {
      void running.kill().catch(() => false).finally(() => running.detach())
    }
    const timer = setTimeout(() => {
      timedOut = true
      if (child) stop(child)
      finish(null)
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
      () => finish(null),
    )
  })
}

/** `spawner` answers null while no host is attached. */
export function createSystemBrowser(spawner: () => ArgvSpawner | null): SystemBrowser {
  return {
    async name() {
      const spawn = spawner()
      if (!spawn) return null
      const { code, stdout } = await runToExit(spawn, {
        file: 'reg.exe',
        args: ['query', USER_CHOICE_KEY, '/v', 'ProgId'],
      })
      if (code !== 0) return null
      const progId = progIdOfRegOutput(stdout)
      return progId ? browserNameOfProgId(progId) : null
    },
    async open(url) {
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        return false
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
      const spawn = spawner()
      if (!spawn) return false
      const { code } = await runToExit(spawn, {
        file: 'rundll32.exe',
        args: ['url.dll,FileProtocolHandler', parsed.href],
      })
      return code === 0
    },
  }
}
