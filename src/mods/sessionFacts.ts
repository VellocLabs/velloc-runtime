/**
 * `$.session.info`, `.machine`, `.redact`, `.waitUntil`, `$.process.hookEnv`
 * and the usage's `promptCache` (F-25): the session's facts as plain values.
 * Pure: every host read is a parameter.
 */

import { redactCredentialText } from '../mcp/serverFailures'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// ---------------------------------------------------------------------------
// info

export type SessionPlatform = 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown'

/** What `$.session.info()` answers on Velloc: `SessionInfo`. */
export type SessionInfo = {
  transcriptPath: string
  scratchpadDir?: string
  platform: SessionPlatform
  isHosted: false
  isWorkspaceRemote: false
  dataRules: readonly string[]
}

/** The host platform as the host names it (`win32`, `darwin`, `linux`). */
export function sessionPlatformOf(hostPlatform: string | undefined): SessionPlatform {
  if (hostPlatform === 'win32') return 'windows'
  if (hostPlatform === 'darwin') return 'macos'
  if (hostPlatform === 'linux') return 'linux'
  return 'unknown'
}

/**
 * The session's facts. Velloc runs every session on the person's own machine
 * (`isHosted`, `isWorkspaceRemote` false) and applies no organization data
 * rule (`dataRules` settled empty).
 */
export function sessionInfoOf(input: {
  transcriptPath: string | null
  scratchpadDir: string | null
  hostPlatform: string | undefined
}): SessionInfo {
  return {
    transcriptPath: input.transcriptPath ?? '',
    ...(input.scratchpadDir ? { scratchpadDir: input.scratchpadDir } : {}),
    platform: sessionPlatformOf(input.hostPlatform),
    isHosted: false,
    isWorkspaceRemote: false,
    dataRules: [],
  }
}

export function isSessionInfo(value: unknown): boolean {
  return isRecord(value) && typeof value.transcriptPath === 'string'
}

// ---------------------------------------------------------------------------
// machine

/** What `$.session.machine()` answers: `SessionMachine`. */
export type SessionMachine = {
  sysname: string
  release: string
  machine: string
  packageManagers: string[]
  runtimes: string[]
}

export const PACKAGE_MANAGERS = ['npm', 'yarn', 'pnpm'] as const
export const RUNTIMES = ['bun', 'deno', 'node'] as const

/** `uname -s` in its own words for the host platform; null when unknown. */
export function sysnameOf(hostPlatform: string | undefined): string | null {
  if (hostPlatform === 'win32') return 'Windows_NT'
  if (hostPlatform === 'darwin') return 'Darwin'
  if (hostPlatform === 'linux') return 'Linux'
  return null
}

/** The kernel release out of the host's OS version line
 *  (`Windows 11 Pro 10.0.26300` → `10.0.26300`); null when it holds none. */
export function releaseOf(osVersion: string | undefined): string | null {
  const found = osVersion?.match(/\d+\.\d+(?:\.\d+)*/g)
  return found && found.length > 0 ? found[found.length - 1]! : null
}

/** The hardware in `uname -m`'s words, from the runtime's user agent; null
 *  when it names none. */
export function hardwareOf(userAgent: string | undefined): string | null {
  if (!userAgent) return null
  if (/\b(?:arm64|aarch64)\b/i.test(userAgent)) return 'arm64'
  if (/\b(?:x86_64|x64|win64|wow64|amd64)\b/i.test(userAgent)) return 'x86_64'
  return null
}

/**
 * Which of `names` a directory listing of each `PATH` entry holds, in the
 * order given: on Windows as `<name>.exe`, `.cmd` or `.bat`, case ignored;
 * elsewhere the bare name. `list` answers a directory's entry names, or null
 * for one it cannot read.
 */
export async function toolsOnPath(
  names: readonly string[],
  env: { path: string; windows: boolean },
  list: (dir: string) => Promise<readonly string[] | null>,
): Promise<string[]> {
  const dirs = [
    ...new Set(
      env.path
        .split(env.windows ? ';' : ':')
        .map(dir => dir.trim().replace(/^"(.*)"$/, '$1'))
        .filter(dir => dir.length > 0),
    ),
  ]
  const seen = new Set<string>()
  const listings = await Promise.all(dirs.map(dir => list(dir)))
  for (const entries of listings) {
    if (!entries) continue
    for (const entry of entries) seen.add(env.windows ? entry.toLowerCase() : entry)
  }
  const spellings = (name: string): string[] => (env.windows ? ['.exe', '.cmd', '.bat'].map(ext => `${name}${ext}`) : [name])
  return names.filter(name => spellings(name).some(spelling => seen.has(spelling)))
}

export function isSessionMachine(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.sysname === 'string' &&
    typeof value.release === 'string' &&
    typeof value.machine === 'string' &&
    Array.isArray(value.packageManagers) &&
    Array.isArray(value.runtimes)
  )
}

// ---------------------------------------------------------------------------
// redact

/** The longest text `$.session.redact` takes, in UTF-16 units. */
export const REDACT_MAX_CHARS = 100_000

/** The event's `e` from `$.session.redact(text)`; a wrong argument is a TypeError.
 *  `enforceLength` is false for a hook's rewrite: it is validated on entry. */
export function sessionRedactArgsOf(value: unknown, enforceLength = true): { text: string } {
  if (typeof value !== 'string') throw new TypeError('$.session.redact(text): text must be a string')
  if (enforceLength && value.length > REDACT_MAX_CHARS) {
    throw new RangeError(`$.session.redact: text is ${value.length} characters; at most ${REDACT_MAX_CHARS}`)
  }
  return { text: value }
}

/** Core of `session.redact`: the masking Velloc's own error lines get.
 *  Best effort, credentials only. */
export function redactText(text: string): string {
  return redactCredentialText(text)
}

// ---------------------------------------------------------------------------
// waitUntil

/** The event's `e` from `$.session.waitUntil`, less the work (which stays in
 *  the plugin's worker). */
export function sessionWaitUntilArgsOf(value: unknown): { label?: string } {
  if (value === undefined) return {}
  if (!isRecord(value)) throw new TypeError('$.session.waitUntil(work, options): options must be { label? }')
  const { label } = value
  if (label !== undefined && typeof label !== 'string') throw new TypeError('$.session.waitUntil: label must be a string')
  return label !== undefined ? { label } : {}
}

// ---------------------------------------------------------------------------
// hookEnv

/** The variables `$.process.hookEnv()` answers, by name. */
export const HOOK_ENV = {
  sessionId: 'VELLOC_SESSION_ID',
  projectDir: 'VELLOC_PROJECT_DIR',
  pluginName: 'VELLOC_PLUGIN_NAME',
  pluginRoot: 'VELLOC_PLUGIN_ROOT',
} as const

/** The variables that name the session and the calling plugin; a value the
 *  session lacks is left out. */
export function hookEnvOf(input: {
  sessionId: string
  projectDir: string | undefined
  plugin: string
  pluginRoot: string | undefined
}): Record<string, string> {
  const env: Record<string, string> = { [HOOK_ENV.sessionId]: input.sessionId }
  if (input.projectDir) env[HOOK_ENV.projectDir] = input.projectDir
  env[HOOK_ENV.pluginName] = input.plugin
  if (input.pluginRoot) env[HOOK_ENV.pluginRoot] = input.pluginRoot
  return env
}

export function isHookEnv(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every(entry => typeof entry === 'string')
}

// ---------------------------------------------------------------------------
// promptCache

/** `SessionPromptCache` in the declaration. */
export type SessionPromptCache = {
  isWarm: boolean
  expiresAt?: number
  ttl: '5m' | '1h'
  lastMissCauses?: string[]
  recacheTokens?: number
}

const TTL_MS: Readonly<Record<'5m' | '1h', number>> = { '5m': 5 * 60_000, '1h': 60 * 60_000 }

/** The last main-thread response's figures the cache state is read from. */
export type CacheReading = {
  /** When the response arrived, in ms. */
  at: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** The prompt's whole size: what the next request caches again when cold. */
  promptTokens: number
}

/**
 * The prompt cache after `reading`, for a session whose wire format's cache
 * entries live `ttl` (`ProviderDriver.promptCacheTtl`); undefined where the
 * format's cache is not known, or before the first response.
 * `lastMissCauses` is never given: Velloc does not examine a miss.
 */
export function promptCacheOf(ttl: '5m' | '1h' | undefined, reading: CacheReading | undefined, now: number): SessionPromptCache | undefined {
  if (!ttl || !reading) return undefined
  const cached = reading.cacheReadTokens + reading.cacheWriteTokens > 0
  const expiresAt = cached ? reading.at + TTL_MS[ttl] : undefined
  return {
    isWarm: expiresAt !== undefined && now < expiresAt,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ttl,
    ...(reading.promptTokens > 0 ? { recacheTokens: reading.promptTokens } : {}),
  }
}
