/**
 * Security: the protected names and suspicious path shapes a write asks about
 * in every mode, held once for the file-write pipeline and the standalone
 * path-safety ask (F-13). Pure strings: no fs, no link resolution.
 */

import { RUNTIME_DIR_NAME } from '../branding/runtimeDir'

export type SensitivePathVerdict = 'sensitive-path' | 'suspicious-path'

const RUNTIME_DIR = RUNTIME_DIR_NAME.toLowerCase()

/** Directory segments protected wherever they appear in a path. */
export const SENSITIVE_DIR_SEGMENTS: ReadonlySet<string> = new Set([
  '.git',
  '.vscode',
  '.idea',
  '.claude',
  RUNTIME_DIR,
  '.husky',
  '.cargo',
  '.devcontainer',
  '.yarn',
  '.mvn',
])

/** Two consecutive segments protected together (`.config/git`). */
export const SENSITIVE_DIR_PAIRS: readonly (readonly [string, string])[] = [
  ['.config', 'git'],
]

/** File names protected wherever they sit, lower-case. */
export const SENSITIVE_FILE_NAMES: ReadonlySet<string> = new Set([
  // Shell start-up and logout scripts.
  '.profile', '.bashrc', '.bash_profile', '.bash_login', '.bash_logout',
  '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.zlogout',
  '.cshrc', '.tcshrc', '.kshrc', '.inputrc',
  'microsoft.powershell_profile.ps1',
  // Git.
  '.gitconfig', '.gitmodules', '.git-credentials',
  // Directory environments.
  '.envrc',
  // Package managers.
  '.npmrc', '.yarnrc', '.yarnrc.yml', 'bunfig.toml', '.pypirc', 'pip.conf',
  '.gemrc', '.condarc',
  // Credentials.
  '.netrc', '.pgpass', 'authorized_keys',
  // The client's own: this computer's key, and the sealed account tokens with the key that seals them.
  'device_key.json', 'local state',
  // Tools that read options or run commands when they start.
  '.curlrc', '.wgetrc', '.vimrc', '.exrc', '.tmux.conf', '.irbrc', '.pryrc',
  '.ripgreprc',
  // Agent configuration.
  '.mcp.json', '.claude.json',
])

/** Settings files protected under the runtime directory. */
const RUNTIME_SETTINGS_FILES: ReadonlySet<string> = new Set([
  'settings.json',
  'settings.local.json',
])

const DEVICE_SUFFIX = /\.(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i

function segmentsOf(path: string): string[] {
  return path.split(/[/\\]+/).filter(s => s.length > 0)
}

/** Whether the host reads Windows path syntax (alternate data streams). */
export function hostIsWindowsLike(): boolean {
  const ua =
    typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
      ? navigator.userAgent
      : ''
  return /Windows|Win32|Win64|WOW64|WSL/i.test(ua)
}

/** A network path: two leading separators (`\\server\share`, `//server/share`). */
export function isNetworkPath(path: string): boolean {
  return /^[\\/]{2}/.test(path)
}

/** A network path spelled with backslashes, so both spellings of a share compare as one. */
function backslashUnc(path: string): string {
  return path.replace(/\//g, '\\')
}

/**
 * Whether `path` is a network path lying under none of `roots`, by `under`
 * (path, root). Contract: a network path is compared in its backslash
 * spelling, and so is a network root.
 */
export function isNetworkPathOutside(
  path: string,
  roots: readonly string[],
  under: (path: string, root: string) => boolean,
): boolean {
  if (!isNetworkPath(path)) return false
  const unc = backslashUnc(path)
  return !roots.some(root => under(unc, isNetworkPath(root) ? backslashUnc(root) : root))
}

/**
 * Path shapes that can name a file other than the one they seem to: an
 * alternate data stream (Windows hosts only), an 8.3 short name, a device or
 * long-path prefix, trailing dots or spaces, a device-name extension, a
 * segment of three or more dots.
 */
export function hasSuspiciousShape(path: string, windowsHost: boolean): boolean {
  if (windowsHost && path.indexOf(':', 2) !== -1) return true
  if (/~\d/.test(path)) return true
  if (/^(\\\\[?.]\\|\/\/[?.]\/)/.test(path)) return true
  if (/[.\s]$/.test(path)) return true
  if (DEVICE_SUFFIX.test(path)) return true
  if (segmentsOf(path).some(s => /^\.{3,}$/.test(s))) return true
  return false
}

export type SensitivePathOptions = {
  windowsHost: boolean
  /**
   * Whether the runtime-directory child `next` (lower-case) of `resolvedPath`
   * is agent working state and so not protected. Each caller has its own
   * carve-out.
   */
  isOpenRuntimeChild: (next: string, resolvedPath: string) => boolean
}

/**
 * The safety verdict for one write target: `suspicious-path` when the path as
 * named or its absolute form has a suspicious shape, `sensitive-path` when the
 * absolute form names a protected directory, file or runtime settings file,
 * else null. Network paths are judged by the caller (`isNetworkPath`).
 */
export function sensitivePathVerdict(
  namedPath: string,
  resolvedPath: string,
  opts: SensitivePathOptions,
): SensitivePathVerdict | null {
  if (hasSuspiciousShape(namedPath, opts.windowsHost) || hasSuspiciousShape(resolvedPath, opts.windowsHost)) {
    return 'suspicious-path'
  }
  const segs = segmentsOf(resolvedPath).map(s => s.toLowerCase())
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]
    if (SENSITIVE_DIR_PAIRS.some(([a, b]) => seg === a && segs[i + 1] === b)) return 'sensitive-path'
    if (!SENSITIVE_DIR_SEGMENTS.has(seg)) continue
    if (seg === RUNTIME_DIR && opts.isOpenRuntimeChild(segs[i + 1] ?? '', resolvedPath)) continue
    return 'sensitive-path'
  }
  const leaf = segs[segs.length - 1] ?? ''
  if (SENSITIVE_FILE_NAMES.has(leaf)) return 'sensitive-path'
  if (RUNTIME_SETTINGS_FILES.has(leaf) && segs.includes(RUNTIME_DIR)) return 'sensitive-path'
  return null
}
