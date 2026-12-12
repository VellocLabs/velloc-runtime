/**
 * Security: whether `git` started in a folder finds its repository only
 * through a `.git` entry (F-13). Git also takes a folder that holds `HEAD`
 * beside `objects`, `refs` or `commondir` as a repository and runs commands
 * its `config` names; such a folder can be written or checked out as plain
 * files, a `.git` entry cannot.
 *
 * Contract: walks from `dir` up to the first folder with a `.git` entry, or
 * to the file-system root. False when a folder on the way looks like a
 * repository itself, or when links cannot be resolved. A path whose `stat`
 * rejects counts as absent. Paths are host paths, either separator.
 */
import type { RuntimeFs } from '../utils/fs/runtimeFs'

type ProbeFs = Pick<RuntimeFs, 'stat' | 'realpath'>

const MAX_DEPTH = 128

export async function gitFindsOnlyDotGit(dir: string, fs: ProbeFs): Promise<boolean> {
  let at: string | undefined = dir
  if (fs.realpath) {
    try {
      at = await fs.realpath(dir, { resolveLinks: true })
    } catch {
      return false
    }
  }
  for (let depth = 0; at !== undefined && depth < MAX_DEPTH; depth++) {
    if (await looksLikeRepository(at, fs)) return false
    if ((await kindOf(childOf(at, '.git'), fs)) !== 'absent') return true
    at = parentOf(at)
  }
  return at === undefined
}

async function looksLikeRepository(dir: string, fs: ProbeFs): Promise<boolean> {
  if ((await kindOf(childOf(dir, 'HEAD'), fs)) !== 'file') return false
  for (const name of ['objects', 'refs', 'commondir']) {
    if ((await kindOf(childOf(dir, name), fs)) !== 'absent') return true
  }
  return false
}

async function kindOf(path: string, fs: ProbeFs): Promise<'file' | 'directory' | 'absent'> {
  try {
    const stat = await fs.stat(path)
    if (stat.isDirectory()) return 'directory'
    if (stat.isFile() || stat.isSymbolicLink()) return 'file'
    return 'absent'
  } catch {
    return 'absent'
  }
}

function childOf(dir: string, name: string): string {
  const separator = dir.includes('\\') ? '\\' : '/'
  return `${dir.replace(/[\\/]+$/, '')}${separator}${name}`
}

/** The parent folder, or undefined at a root. */
function parentOf(path: string): string | undefined {
  const trimmed = path.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (cut < 0) return undefined
  const parent = trimmed.slice(0, cut)
  if (parent === '') return '/'
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent
}
