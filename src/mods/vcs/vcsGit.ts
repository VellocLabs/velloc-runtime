/**
 * What the engine answers for Git beneath the `vcs.*` hooks (F-25): `detect`
 * from the repository's own files, no process run; the rest from `git`. Every
 * command is an argument list, runs no program the repository's settings name
 * for a diff or a watch, and takes no optional lock.
 */

import { dirnameRuntimePath, joinRuntimePath, resolveRuntimePath } from '../../utils/runtimePaths'
import type { ModProcessRunResult } from '../modProcess'
import { findRepo, originUrlAt, type FoundRepo, type RepoFs } from '../sessionRepo'
import {
  isWithin,
  remoteWithoutCredentials,
  shownLabel,
  type VcsChange,
  type VcsDiffFile,
  type VcsDiffInput,
  type VcsDiffResult,
  type VcsListedCopy,
  type VcsStatusResult,
  type VcsWorkingCopy,
} from './vcsTypes'

/** Runs `git <args>` in `cwd` and answers how it ended. */
export type GitRunner = (args: readonly string[], cwd: string) => Promise<ModProcessRunResult>

export type VcsFs = Omit<RepoFs, 'stat'> & {
  /** `size` where the host gives one. */
  stat(path: string): Promise<{ isDirectory(): boolean; isFile(): boolean; size?: number }>
  realpath?(path: string, options?: { resolveLinks?: boolean }): Promise<string>
  readdir(path: string): Promise<ReadonlyArray<{ name: string; isSymbolicLink(): boolean }>>
}

export const VCS_DIFF_FILE_LIMIT = 500
export const VCS_PATCH_LINE_LIMIT = 400
/** An untracked file past this is listed with no patch and no count. */
const UNTRACKED_READ_LIMIT = 1_048_576
/** The tree of a commit with no files: what a repository with no commit is compared with. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** The options every command starts with. */
export const GIT_OPTIONS = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-c', 'core.safecrlf=false'] as const

const SHA = /^[0-9a-f]{7,64}$/i

async function readLine(fs: RepoFs, path: string): Promise<string | null> {
  try {
    return (await fs.readFile(path, { encoding: 'utf-8' })).trim()
  } catch {
    return null
  }
}

async function commitOf(fs: RepoFs, gitDir: string, ref: string): Promise<string | null> {
  const loose = await readLine(fs, joinRuntimePath(gitDir, ref))
  if (loose !== null && SHA.test(loose)) return loose
  const packed = await readLine(fs, joinRuntimePath(gitDir, 'packed-refs'))
  const line = packed?.split(/\r?\n/).find(row => row.endsWith(` ${ref}`))
  const sha = line?.split(' ')[0]
  return sha !== undefined && SHA.test(sha) ? sha : null
}

/** The mainline `origin` names, or null. */
export async function defaultBranchOf(fs: RepoFs, repo: FoundRepo): Promise<string | null> {
  const head = await readLine(fs, joinRuntimePath(repo.gitDir, 'refs/remotes/origin/HEAD'))
  return /^ref: refs\/remotes\/origin\/(\S+)$/.exec(head ?? '')?.[1] ?? null
}

/** The mainline `origin` itself names, asked over the network; null where the
 *  repository has no `origin`. Rejects where `origin` does not say. */
export async function askDefaultBranch(git: GitRunner, fs: RepoFs, repo: FoundRepo): Promise<string | null> {
  if ((await originUrlAt(fs, repo.gitDir)) === null) return null
  const said = await git(['ls-remote', '--symref', '--', 'origin', 'HEAD'], repo.workTree)
  if (said.exitCode !== 0) throw new Error(gitProblem(said))
  const mainline = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(said.stdout)?.[1]
  if (mainline === undefined) throw new Error('origin names no default branch')
  return mainline
}

/** The Git working copy `folder` is in, or null. */
export async function detectGit(fs: RepoFs, folder: string): Promise<VcsWorkingCopy | null> {
  const repo = await findRepo(fs, folder)
  if (!repo) return null
  const [head, defaultBranch, remote] = await Promise.all([
    readLine(fs, joinRuntimePath(repo.ownGitDir, 'HEAD')),
    defaultBranchOf(fs, repo),
    originUrlAt(fs, repo.gitDir),
  ])
  const ref = /^ref: (refs\/\S+)$/.exec(head ?? '')?.[1]
  return {
    vcs: 'git',
    root: repo.workTree,
    // A linked worktree with no main tree: a bare repository's.
    mainRoot: repo.ownGitDir !== repo.gitDir && repo.root === repo.workTree ? null : repo.root,
    revision: ref !== undefined ? await commitOf(fs, repo.gitDir, ref) : head !== null && SHA.test(head) ? head : null,
    branch: ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null,
    defaultBranch,
    remote: remoteWithoutCredentials(remote),
  }
}

/** Git's words for a command that failed, on one line. */
export function gitProblem(ran: ModProcessRunResult): string {
  const said = (ran.stderr.trim() || ran.stdout.trim()).split(/\r?\n/).filter(Boolean)
  return said.at(-1) ?? `git exited with ${ran.exitCode}`
}

/** `git status`'s arguments: the whole copy, each path from its top. */
export const GIT_STATUS_ARGS = ['status', '--porcelain=v1', '-z', '--untracked-files=all'] as const

function stateOf(code: string): VcsChange['state'] {
  if (code === '??') return 'untracked'
  if (code.includes('U') || code === 'AA' || code === 'DD') return 'conflict'
  if (code.includes('D')) return 'deleted'
  if (/[ARC]/.test(code)) return 'added'
  return 'modified'
}

/** The rows of `git status --porcelain=v1 -z`; a rename is two changes. */
export function parseStatus(text: string): VcsChange[] {
  const parts = text.split('\0')
  const changes: VcsChange[] = []
  for (let i = 0; i < parts.length; i += 1) {
    const row = parts[i]!
    if (row.length < 4) continue
    const code = row.slice(0, 2)
    changes.push({ path: row.slice(3), state: stateOf(code) })
    if (!/[RC]/.test(code)) continue
    i += 1
    if (code.includes('R') && parts[i]) changes.push({ path: parts[i]!, state: 'deleted' })
  }
  return changes
}

/**
 * What the Git copy at `path` holds. `since`: where it began, else the commits
 * no remote-tracking branch holds are counted. `{ unknown }` wherever Git does
 * not answer, so no caller takes a copy it could not read for a clean one.
 */
export async function gitStatus(git: GitRunner, path: string, since?: string): Promise<VcsStatusResult> {
  const status = await git(GIT_STATUS_ARGS, path)
  if (status.exitCode !== 0) return { unknown: gitProblem(status) }
  if (status.isStdoutTruncated) return { unknown: 'too much has changed to list' }
  const changes = parseStatus(status.stdout)
  const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], path)
  const revision = head.exitCode === 0 ? head.stdout.trim() : ''
  if (!SHA.test(revision)) {
    return since === undefined ? { changes, unpublished: 0 } : { unknown: 'the copy has no commit checked out' }
  }
  if (since !== undefined && !SHA.test(since)) return { unknown: `"${since}" is no Git commit` }
  const range = since !== undefined ? [`${since}..HEAD`] : ['HEAD', '--not', '--remotes']
  const count = await git(['rev-list', '--count', ...range], path)
  const unpublished = Number(count.stdout.trim())
  if (count.exitCode !== 0 || !Number.isSafeInteger(unpublished)) return { unknown: gitProblem(count) }
  return { changes, unpublished, revision }
}

export const GIT_LIST_ARGS = ['worktree', 'list', '--porcelain'] as const

/** The rows of `git worktree list --porcelain`, those whose folder is gone or
 *  whose path cannot be shown left out. */
export function parseWorktrees(text: string): VcsListedCopy[] {
  return text.split(/\r?\n\r?\n/).flatMap(block => {
    const lines = block.split(/\r?\n/)
    const path = lines.find(line => line.startsWith('worktree '))?.slice('worktree '.length)
    if (!path || lines.some(line => line === 'bare' || line.startsWith('prunable'))) return []
    if (/[<>\p{C}]/u.test(path)) return []
    const branch = shownLabel(lines.find(line => line.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length))
    return [{ path, vcs: 'git', ...(branch !== undefined ? { branch } : {}) }]
  })
}

/** The rows of `git diff --numstat -z`: a rename spells both its names. */
export function parseNumstat(text: string): VcsDiffFile[] {
  const parts = text.split('\0')
  const files: VcsDiffFile[] = []
  for (let i = 0; i < parts.length; i += 1) {
    const row = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i]!)
    if (!row) continue
    const isBinary = row[1] === '-'
    const isRename = row[3] === ''
    const renamedFrom = isRename ? (parts[i + 1] ?? '') : null
    const path = isRename ? (parts[i + 2] ?? '') : row[3]!
    if (isRename) i += 2
    if (path === '') continue
    files.push({
      path,
      renamedFrom,
      added: isBinary ? 0 : Number(row[1]),
      removed: isBinary ? 0 : Number(row[2]),
      isBinary,
      isUntracked: false,
    })
  }
  return files
}

/** The patches of a `git diff`, by the two names on each file's first line:
 *  from the first `@@`, cut at the line limit. A file whose kind changed has
 *  two sections, joined; one with no hunks is left out. */
export function patchesOf(text: string): Map<string, string> {
  const patches = new Map<string, string>()
  for (const section of text.split(/^diff --git /m).slice(1)) {
    const at = section.search(/^@@/m)
    if (at < 0) continue
    const names = section.slice(0, section.indexOf('\n'))
    const lines = [...(patches.get(names)?.split('\n') ?? []), ...section.slice(at).replace(/\n$/, '').split('\n')]
    patches.set(names, lines.slice(0, VCS_PATCH_LINE_LIMIT).join('\n'))
  }
  return patches
}

function isKept(file: Pick<VcsDiffFile, 'path' | 'renamedFrom'>, paths: readonly string[] | undefined): boolean {
  if (paths === undefined) return true
  const names = [file.path, ...(file.renamedFrom !== null ? [file.renamedFrom] : [])]
  return paths.some(raw => {
    const kept = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    return kept === '' || kept === '.' || names.some(name => name === kept || name.startsWith(`${kept}/`))
  })
}

async function untrackedFile(fs: VcsFs, root: string, path: string, isStatOnly: boolean, isLink: (full: string) => Promise<boolean>): Promise<VcsDiffFile> {
  const file: VcsDiffFile = { path, renamedFrom: null, added: 0, removed: 0, isBinary: false, isUntracked: true }
  const full = joinRuntimePath(root, path)
  try {
    // Security: a link is listed and not read; it may lead out of the repository.
    if (await isLink(full)) return file
    const size = (await fs.stat(full)).size
    if (size === undefined || size > UNTRACKED_READ_LIMIT) return file
    const text = await fs.readFile(full, { encoding: 'utf-8' })
    if (text.includes('\0')) return { ...file, isBinary: true }
    if (text === '') return file
    const lines = text.replace(/\n$/, '').split('\n')
    if (isStatOnly) return { ...file, added: lines.length }
    const patch = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map(line => `+${line}`)]
    return { ...file, added: lines.length, patch: patch.slice(0, VCS_PATCH_LINE_LIMIT).join('\n') }
  } catch {
    return file
  }
}

const ESCAPES: Readonly<Record<string, string>> = {
  '"': '\\"', '\\': '\\\\', '\x07': '\\a', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\v': '\\v', '\f': '\\f', '\r': '\\r',
}

/** A name as a `diff --git` line spells it: in quotes where it must be. */
function spelled(name: string): string {
  // eslint-disable-next-line no-control-regex
  const escaped = name.replace(/["\\\x00-\x1f\x7f]/g, char => ESCAPES[char] ?? `\\${char.charCodeAt(0).toString(8).padStart(3, '0')}`)
  return escaped === name ? name : `"${escaped}"`
}

/** Whether a path is itself a link, each folder read once. */
export function linksIn(fs: Pick<VcsFs, 'readdir'>): (full: string) => Promise<boolean> {
  const folders = new Map<string, Promise<ReadonlySet<string>>>()
  return async full => {
    const folder = dirnameRuntimePath(full)
    let links = folders.get(folder)
    if (!links) {
      links = fs.readdir(folder).then(entries => new Set(entries.filter(entry => entry.isSymbolicLink()).map(entry => entry.name)))
      folders.set(folder, links)
    }
    return (await links).has(full.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)!)
  }
}

/** What changed in the Git copy `repo`: the files on disk against `e.base`. */
export async function gitDiff(
  git: GitRunner,
  fs: VcsFs,
  repo: FoundRepo,
  e: VcsDiffInput,
): Promise<VcsDiffResult> {
  const root = repo.workTree
  const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], root)
  const isBorn = head.exitCode === 0
  let against = isBorn ? 'HEAD' : EMPTY_TREE
  let base = isBorn ? `HEAD (${head.stdout.trim().slice(0, 7)})` : 'nothing committed'
  if (e.base === 'default') {
    const mainline = await defaultBranchOf(fs, repo)
    if (mainline === null) return { unknown: 'the repository names no default branch' }
    const fork = await git(['merge-base', 'HEAD', `refs/remotes/origin/${mainline}`], root)
    if (fork.exitCode !== 0) return { unknown: `no commit is shared with origin/${mainline}` }
    against = fork.stdout.trim()
    base = `origin/${mainline} (${against.slice(0, 7)})`
  }
  const compared = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short', '--ignore-submodules=dirty', '-M']
  const [stat, untracked] = await Promise.all([
    git([...compared, '--numstat', '-z', against, '--'], root),
    git(['ls-files', '--others', '--exclude-standard', '-z'], root),
  ])
  if (stat.exitCode !== 0) return { unknown: gitProblem(stat) }
  if (untracked.exitCode !== 0) return { unknown: gitProblem(untracked) }
  if (stat.isStdoutTruncated || untracked.isStdoutTruncated) return { unknown: 'too much has changed to list' }
  const tracked = parseNumstat(stat.stdout)
  const kept = tracked.filter(file => isKept(file, e.paths))
  const others = untracked.stdout.split('\0').filter(path => path !== '' && isKept({ path, renamedFrom: null }, e.paths))
  if (kept.length + others.length > VCS_DIFF_FILE_LIMIT) {
    return { unknown: `more than ${VCS_DIFF_FILE_LIMIT} files changed` }
  }
  let patches = new Map<string, string>()
  if (e.isStatOnly !== true && kept.some(file => !file.isBinary)) {
    const full = await git([...compared, '--src-prefix=a/', '--dst-prefix=b/', '-U3', against, '--'], root)
    if (full.exitCode === 0 && !full.isStdoutTruncated) patches = patchesOf(full.stdout)
  }
  const files = kept.map(file => {
    const patch = patches.get(`${spelled(`a/${file.renamedFrom ?? file.path}`)} ${spelled(`b/${file.path}`)}`)
    return patch !== undefined ? { ...file, patch } : file
  })
  const isLink = linksIn(fs)
  return { base, files: [...files, ...(await Promise.all(others.map(path => untrackedFile(fs, root, path, e.isStatOnly === true, isLink))))] }
}

/** Two folders are in one repository. */
export function isSameRepo(a: FoundRepo | null, b: FoundRepo | null): boolean {
  if (!a || !b) return false
  const [left, right] = [resolveRuntimePath(a.gitDir, '.'), resolveRuntimePath(b.gitDir, '.')]
  return isWithin(left, right) && isWithin(right, left)
}
