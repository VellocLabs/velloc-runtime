/**
 * Codex plugin format adapter (F-14).
 *
 * Contract: turns a Codex-format manifest, MCP servers file or hooks file
 * into the shape the plugin loader reads for its own format, and lists the
 * Codex parts Velloc loads without as notices. Pure, except
 * `locatePluginManifest`, which reads the plugin folder. The Codex wire
 * names are confined to this file.
 */

import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { joinRuntimePath } from '../utils/runtimePaths'
import { getPluginManifestPath } from './pluginPaths'

/** Which manifest a plugin folder carries. */
export type PluginManifestLayout = 'velloc' | 'portable' | 'codex-overlay'

export type PluginManifestLocation = { path: string; layout: PluginManifestLayout }

/** A Codex part Velloc loads without. */
export type CodexFormatNotice = { component: string; detail: string }

type Adapted = { value: unknown; notices: CodexFormatNotice[] }

const PORTABLE_MANIFEST_FILE = 'plugin.json'
const OVERLAY_MANIFEST_DIR = '.codex-plugin'
const PORTABLE_SCHEMA_MARK = 'agent-plugins'
/** The key of Codex's own block under a manifest's or server's `extensions`. */
export const CODEX_EXTENSION_KEY = 'com.openai'
/** The env var a Codex-format plugin's hooks read for the plugin folder. */
export const CODEX_PLUGIN_ROOT_ENV = 'PLUGIN_ROOT'

/** Manifest keys that mean the same in both formats. */
const SHARED_MANIFEST_KEYS = [
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'skills',
] as const

/** Events a Codex plugin may name that Velloc never fires. */
const UNFIRED_EVENTS: ReadonlySet<string> = new Set([
  'PreModelRequest',
  'PostModelRequest',
  'Interrupt',
])

/** Codex tool names a matcher may use, as the Velloc tools they stand for. */
const TOOL_NAMES: Readonly<Record<string, string[]>> = {
  apply_patch: ['Edit', 'Write', 'SuperEdit'],
  spawn_agent: ['Agent'],
}

/** Seconds a Codex command hook may run when it names no `timeout`. */
const DEFAULT_TIMEOUT_SECONDS = 600
const EVENT_DEFAULT_TIMEOUT_SECONDS: Readonly<Record<string, number>> = { SessionEnd: 1 }

/** Root MCP servers file of the portable format, read after `.mcp.json`. */
export const PORTABLE_MCP_FILE = 'mcp.json'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

async function fileExists(fs: RuntimeFs, path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch {
    return false
  }
}

async function readJson(fs: RuntimeFs, path: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(path, { encoding: 'utf-8' }))
  } catch {
    return undefined
  }
}

/** A root `plugin.json` counts as a manifest only when it says it is a portable one. */
export function isPortableManifest(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (typeof value.$schema === 'string' && value.$schema.includes(PORTABLE_SCHEMA_MARK)) return true
  return isRecord(value.extensions)
}

/**
 * The manifest a plugin folder carries: Velloc's own first, then a portable
 * root `plugin.json`, then `.codex-plugin/plugin.json`. Null: none.
 */
export async function locatePluginManifest(
  fs: RuntimeFs,
  pluginDir: string,
): Promise<PluginManifestLocation | null> {
  const own = getPluginManifestPath(pluginDir)
  if (await fileExists(fs, own)) return { path: own, layout: 'velloc' }
  const portable = joinRuntimePath(pluginDir, PORTABLE_MANIFEST_FILE)
  if (isPortableManifest(await readJson(fs, portable))) return { path: portable, layout: 'portable' }
  const overlay = joinRuntimePath(pluginDir, OVERLAY_MANIFEST_DIR, PORTABLE_MANIFEST_FILE)
  if (await fileExists(fs, overlay)) return { path: overlay, layout: 'codex-overlay' }
  return null
}

function codexFields(manifest: Record<string, unknown>, layout: PluginManifestLayout): Record<string, unknown> {
  const extensions = manifest.extensions
  if (isRecord(extensions) && isRecord(extensions[CODEX_EXTENSION_KEY])) return extensions[CODEX_EXTENSION_KEY]
  return layout === 'codex-overlay' ? manifest : {}
}

function dedupe(notices: CodexFormatNotice[]): CodexFormatNotice[] {
  const seen = new Set<string>()
  return notices.filter(notice => {
    const key = `${notice.component}\n${notice.detail}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** A manifest `hooks` value: paths stay paths; inline tables merge into one. */
function adaptHooksField(value: unknown, windows: boolean): Adapted {
  if (typeof value === 'string') return { value, notices: [] }
  const entries = Array.isArray(value) ? value : [value]
  if (entries.every(entry => typeof entry === 'string')) return { value: entries, notices: [] }
  const merged: Record<string, unknown[]> = {}
  const notices: CodexFormatNotice[] = []
  for (const entry of entries) {
    const adapted = fromCodexHooks(entry, windows)
    notices.push(...adapted.notices)
    const table = isRecord(adapted.value) && isRecord(adapted.value.hooks) ? adapted.value.hooks : adapted.value
    if (!isRecord(table)) continue
    for (const [event, groups] of Object.entries(table)) {
      if (Array.isArray(groups)) merged[event] = [...(merged[event] ?? []), ...groups]
    }
  }
  return { value: merged, notices }
}

/** A Codex manifest as the loader's own descriptor shape. */
export function fromCodexManifest(raw: unknown, layout: PluginManifestLayout, windows = true): Adapted {
  if (!isRecord(raw) || layout === 'velloc') return { value: raw, notices: [] }
  const descriptor: Record<string, unknown> = {}
  const notices: CodexFormatNotice[] = []
  for (const key of SHARED_MANIFEST_KEYS) {
    if (raw[key] !== undefined) descriptor[key] = raw[key]
  }
  if (typeof raw.mcpServers === 'string' || Array.isArray(raw.mcpServers)) {
    descriptor.mcpServers = raw.mcpServers
  } else if (isRecord(raw.mcpServers)) {
    const adapted = fromCodexMcp(raw.mcpServers)
    descriptor.mcpServers = adapted.value
    notices.push(...adapted.notices)
  }
  const fields = codexFields(raw, layout)
  if (fields.hooks !== undefined) {
    const adapted = adaptHooksField(fields.hooks, windows)
    descriptor.hooks = adapted.value
    notices.push(...adapted.notices)
  }
  if (fields.apps !== undefined) {
    notices.push({ component: 'apps', detail: 'app connectors' })
  }
  return { value: descriptor, notices: dedupe(notices) }
}

/** A matcher with Codex tool names replaced by Velloc's, in list or regex form. */
export function adaptMatcher(matcher: string): string {
  if (/^[A-Za-z0-9_|]+$/.test(matcher)) {
    return matcher
      .split('|')
      .flatMap(part => TOOL_NAMES[part.trim()] ?? [part])
      .join('|')
  }
  return matcher.replace(/\b(apply_patch|spawn_agent)\b/g, name => `(?:${TOOL_NAMES[name]!.join('|')})`)
}

function adaptHandler(handler: unknown, event: string, notices: CodexFormatNotice[], windows: boolean): unknown[] {
  if (!isRecord(handler)) return [handler]
  switch (handler.type) {
    case 'command': {
      const { commandWindows, ...rest } = handler
      const timeout = typeof rest.timeout === 'number' ? rest.timeout : EVENT_DEFAULT_TIMEOUT_SECONDS[event] ?? DEFAULT_TIMEOUT_SECONDS
      // A Windows command line (backslash paths) is run by PowerShell, never bash.
      const command = windows && typeof commandWindows === 'string' ? { command: commandWindows, shell: 'powershell' } : {}
      return [{ ...rest, ...command, timeout }]
    }
    case 'prompt':
    case 'agent':
      return []
    case 'mcp_tool':
      notices.push({ component: 'hooks', detail: 'mcp_tool handlers' })
      return []
    default:
      return [handler]
  }
}

/** Whether a plugin folder is on a Windows host: only a POSIX path starts with a slash. */
export function isOnWindowsHost(path: string): boolean {
  return !path.startsWith('/')
}

/**
 * A Codex hooks file (`{ hooks: { <event>: [...] } }` or the bare table) in
 * the loader's own shape, keeping the wrapper it came with. `commandWindows`
 * counts on a Windows host only.
 */
export function fromCodexHooks(raw: unknown, windows = true): Adapted {
  const wrapped = isRecord(raw) && isRecord(raw.hooks)
  const table = wrapped ? (raw as { hooks: Record<string, unknown> }).hooks : raw
  if (!isRecord(table)) return { value: raw, notices: [] }
  const notices: CodexFormatNotice[] = []
  const out: Record<string, unknown> = {}
  for (const [event, groups] of Object.entries(table)) {
    if (UNFIRED_EVENTS.has(event)) {
      notices.push({ component: 'hooks', detail: `event ${event}` })
      continue
    }
    out[event] = Array.isArray(groups)
      ? groups.map(group =>
          isRecord(group) && Array.isArray(group.hooks)
            ? {
                ...group,
                ...(typeof group.matcher === 'string' ? { matcher: adaptMatcher(group.matcher) } : {}),
                hooks: group.hooks.flatMap(handler => adaptHandler(handler, event, notices, windows)),
              }
            : group,
        )
      : groups
  }
  return { value: wrapped ? { ...(raw as Record<string, unknown>), hooks: out } : out, notices: dedupe(notices) }
}

/**
 * A Codex MCP servers file (`{ mcpServers: {...} }` or the bare map) in the
 * loader's own shape. OAuth needs nothing here: it is discovered on connect.
 */
export function fromCodexMcp(raw: unknown): Adapted {
  const wrapped = isRecord(raw) && isRecord(raw.mcpServers)
  const servers = wrapped ? (raw as { mcpServers: Record<string, unknown> }).mcpServers : raw
  if (!isRecord(servers)) return { value: raw, notices: [] }
  const notices: CodexFormatNotice[] = []
  const out: Record<string, unknown> = {}
  for (const [name, entry] of Object.entries(servers)) {
    if (!isRecord(entry)) {
      out[name] = entry
      continue
    }
    const { extensions, ...server } = entry
    if (server.type === 'streamable-http') server.type = 'http'
    const codex = isRecord(extensions) && isRecord(extensions[CODEX_EXTENSION_KEY]) ? extensions[CODEX_EXTENSION_KEY] : undefined
    const auth = codex && isRecord(codex.auth) ? codex.auth : undefined
    if (auth?.type === 'api_key') {
      notices.push({ component: 'mcp', detail: `api_key authentication on server "${name}"` })
    }
    out[name] = server
  }
  return { value: wrapped ? { ...(raw as Record<string, unknown>), mcpServers: out } : out, notices }
}
