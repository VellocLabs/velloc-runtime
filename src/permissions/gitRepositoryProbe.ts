/**
 * Security: whether `git` started in a folder finds its repository only
 * through a `.git` entry (F-13). Git also takes a folder that holds `HEAD`
 * beside `objects`, `refs` or `commondir` as a repository and runs commands
 * its `config` names; such a folder can be written or checked out as plain
 * files, a `.git` entry cannot.
 *
 * Contract: walks from `dir` up to the first folder whose `.git` entry git
 * stops at, or to the file-system root. Git skips an empty `.git` folder and
 * a `.git` file that names no git directory, continuing upward; the walk does
 * too. False when a folder on the way looks like a repository itself, or
 * when links cannot be resolved. A path whose `stat` reports it missing counts
 * as absent, except the `.git` entry itself: one whose `stat` fails any other
 * way stops the walk there and is asked again by a later probe. Paths are
 * host paths, either separator. A memo served to several probes answers each
 * folder once; a rejection is dropped rather than remembered.
 */
import { isFsNotFoundError } from '../utils/fsTransportFailure'
import type { RuntimeFs } from '../utils/fs/runtimeFs'

/** Reading the `.git` entry itself needs `readdir` / `readFileBytes`; a host without
 * them keeps an entry it cannot judge, so the probe stops there as it always did. */
type ProbeFs = Pick<RuntimeFs, 'stat' | 'realpath'> &
  Partial<Pick<RuntimeFs, 'readdir' | 'readFileBytes'>>

type Kind = 'file' | 'directory' | 'absent' | 'unknown'

/** What a probe asked, and its answer, at most once per request for the life of the memo. */
export type ProbeMemo = {
  /** What each folder holds: a file, a directory, or nothing. */
  kinds: Map<string, Promise<Kind>>
  /** Whether git stops at the `.git` entry at each path. */
  dotGit: Map<string, Promise<boolean>>
}

export function newProbeMemo(): ProbeMemo {
  return { kinds: new Map(), dotGit: new Map() }
}

const MAX_DEPTH = 128
const GITDIR_PREFIX = new TextEncoder().encode('gitdir: ')

export async function gitFindsOnlyDotGit(
  dir: string,
  fs: ProbeFs,
  memo: ProbeMemo = newProbeMemo(),
): Promise<boolean> {
  let at: string | undefined = dir
  if (fs.realpath) {
    try {
      at = await fs.realpath(dir, { resolveLinks: true })
    } catch {
      return false
    }
  }
  for (let depth = 0; at !== undefined && depth < MAX_DEPTH; depth++) {
    if (await looksLikeRepository(at, fs, memo)) return false
    if (await dotGitStops(childOf(at, '.git'), fs, memo)) return true
    at = parentOf(at)
  }
  return at === undefined
}

/** Whether git stops at this entry: a folder holding a repository, or a file
 * naming one. Git skips an empty folder and a file that names no git dir. */
function dotGitStops(path: string, fs: ProbeFs, memo: ProbeMemo): Promise<boolean> {
  let pending = memo.dotGit.get(path)
  if (!pending) {
    // An entry the probe cannot judge stops the walk; it is not remembered, so a
    // later probe asks again.
    pending = readDotGitVerdict(path, fs, memo).catch(() => {
      memo.dotGit.delete(path)
      return true
    })
    memo.dotGit.set(path, pending)
  }
  return pending
}

async function readDotGitVerdict(path: string, fs: ProbeFs, memo: ProbeMemo): Promise<boolean> {
  const kind = await kindOf(path, fs, memo)
  // A stat that failed stops the walk rather than pass over the entry.
  if (kind === 'unknown') throw new Error('unreadable .git entry')
  if (kind === 'absent') return false
  if (kind === 'file') return await namesGitDir(path, fs)
  return !(await isEmptyFolder(path, fs))
}

async function namesGitDir(path: string, fs: ProbeFs): Promise<boolean> {
  if (!fs.readFileBytes) return true
  const bytes = await fs.readFileBytes(path, GITDIR_PREFIX.length)
  if (bytes.length < GITDIR_PREFIX.length) return false
  return GITDIR_PREFIX.every((byte, index) => bytes[index] === byte)
}

async function isEmptyFolder(path: string, fs: ProbeFs): Promise<boolean> {
  if (!fs.readdir) return false
  return (await fs.readdir(path)).length === 0
}

async function looksLikeRepository(dir: string, fs: ProbeFs, memo: ProbeMemo): Promise<boolean> {
  if ((await kindOf(childOf(dir, 'HEAD'), fs, memo)) !== 'file') return false
  for (const name of ['objects', 'refs', 'commondir']) {
    const kind = await kindOf(childOf(dir, name), fs, memo)
    if (kind === 'file' || kind === 'directory') return true
  }
  return false
}

function kindOf(path: string, fs: ProbeFs, memo: ProbeMemo): Promise<Kind> {
  let pending = memo.kinds.get(path)
  if (!pending) {
    // A rejected stat is dropped from the memo, so a later ask is made again.
    pending = statKind(path, fs).catch((error: unknown): Kind => {
      memo.kinds.delete(path)
      return isFsNotFoundError(error) ? 'absent' : 'unknown'
    })
    memo.kinds.set(path, pending)
  }
  return pending
}

async function statKind(path: string, fs: ProbeFs): Promise<'file' | 'directory' | 'absent'> {
  const stat = await fs.stat(path)
  if (stat.isDirectory()) return 'directory'
  if (stat.isFile() || stat.isSymbolicLink()) return 'file'
  return 'absent'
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
