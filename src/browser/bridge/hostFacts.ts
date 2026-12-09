/**
 * The facts about the machine and the client that the host hands over in the
 * bootstrap manifest (`hostEnvironment`): fixed for the life of the client
 * process, so a consumer reads them here and asks the matching route only when
 * a fact is absent (a client that does not send it). (P-2)
 *
 * Contract: one record per realm. The page sets it from the manifest; the
 * worker sets it from the `bridge.setPort` that installs its host port. A
 * later record replaces only the facts it names, so a port from a client that
 * sends none never erases what is known.
 */
export type HostFacts = {
  /** The user's home directory: the `fs.userHome` answer. */
  home?: string
  /** The runtime's working directory, absolute: the `fs.cwd` answer. */
  cwd?: string
  /** The system temporary directory, absolute: a session's scratchpad hangs under it. */
  tempDir?: string
  /** The machine-wide managed settings folder, absolute; named only when it is admin-only (F-13). */
  managedSettingsDir?: string
  /** The `fs.systemInfo` answer. */
  platform?: string
  osVersion?: string
  shell?: string
  powershell?: string
  /** The `exec.listShells` answer. */
  shells?: { bash: boolean; powershell: boolean }
  appVersion?: string
  hostName?: string
  /** The CSS font-family list Chrome's WebUI pages use for the UI locale. */
  fontFamily?: string
  /** The UI locale's language subtag, the `lang` of Chrome's WebUI pages. */
  uiLanguage?: string
}

import { isAbsoluteRuntimePath } from '../../utils/runtimePaths'

const STRING_FACTS = [
  'home',
  'cwd',
  'tempDir',
  'managedSettingsDir',
  'platform',
  'osVersion',
  'shell',
  'powershell',
  'appVersion',
  'hostName',
  'fontFamily',
  'uiLanguage',
] as const

/**
 * Security: the record crosses a trust boundary twice (host to page, page to
 * worker), so every field is checked by type and anything else is dropped.
 * `undefined` when nothing usable is left.
 */
export function normalizeHostFacts(value: unknown): HostFacts | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const facts: HostFacts = {}
  for (const key of STRING_FACTS) {
    const entry = record[key]
    if (typeof entry !== 'string' || entry.length === 0) continue
    // A relative cwd would be spawned as-is by stdio MCP servers and reported
    // by fs.cwd; the host always sends an absolute one.
    if ((key === 'cwd' || key === 'tempDir' || key === 'managedSettingsDir') && !isAbsoluteRuntimePath(entry)) continue
    // Security: the managed folder is on this machine; a network path is no
    // folder an administrator here locked (F-13).
    if (key === 'managedSettingsDir' && /^[\\/]{2}/.test(entry)) continue
    // Security: the font list lands in a CSS custom property; nothing that could end the declaration.
    if (key === 'fontFamily' && (entry.length > 512 || /[;{}<>\\]/.test(entry))) continue
    // Security: the language lands in `<html lang>`; a bare language subtag only.
    if (key === 'uiLanguage' && !/^[A-Za-z]{2,8}$/.test(entry)) continue
    facts[key] = entry
  }
  const shells = record.shells
  if (shells && typeof shells === 'object' && !Array.isArray(shells)) {
    const { bash, powershell } = shells as Record<string, unknown>
    if (typeof bash === 'boolean' && typeof powershell === 'boolean') {
      facts.shells = { bash, powershell }
    }
  }
  return Object.keys(facts).length > 0 ? facts : undefined
}

let known: HostFacts = {}

/** Record what the host handed over. Facts the record does not name are kept. */
export function rememberHostFacts(facts: HostFacts | undefined): void {
  if (!facts) return
  known = { ...known, ...facts }
}

/** What this realm has been handed so far; empty before the first record. */
export function hostFacts(): Readonly<HostFacts> {
  return known
}

/** Test seam: forget everything, as in a fresh realm. */
export function forgetHostFactsForTesting(): void {
  known = {}
}
