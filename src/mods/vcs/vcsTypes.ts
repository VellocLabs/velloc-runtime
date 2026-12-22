/**
 * The shapes of the `vcs.*` events and of `$.vcs` (F-25): what each is asked,
 * what a hook may answer, and the checks both pass. Pure.
 */

import { isAbsoluteRuntimePath, relativeRuntimePath, resolveRuntimePath } from '../../utils/runtimePaths'
import { isRecord } from '../modNounKit'

export type VcsWorkingCopy = {
  /** The system, a short lowercase slug; `git` is the engine's. */
  vcs: string
  /** The copy's root, absolute: the folder asked about or one above it. */
  root: string
  /** The repository's main copy; null where it is not known. */
  mainRoot: string | null
  revision: string | null
  branch: string | null
  defaultBranch: string | null
  remote: string | null
}

export type VcsDetectInput = { path: string }
export type VcsDetectResult = VcsWorkingCopy | null

export type VcsDiffInput = {
  path: string
  vcs: string
  /** `head`: what is checked out; `default`: where the work left the mainline. */
  base: 'head' | 'default'
  /** Kept files or folders, relative to the root; absent, the whole copy. */
  paths?: readonly string[]
  isStatOnly?: boolean
}

export type VcsDiffFile = {
  path: string
  renamedFrom: string | null
  added: number
  removed: number
  isBinary: boolean
  isUntracked: boolean
  /** Unified hunks from the first `@@`. */
  patch?: string
}

export type VcsDiffResult =
  | { base: string; files: readonly VcsDiffFile[]; unknown?: undefined }
  | { unknown: string | null; base?: undefined; files?: undefined }

export type VcsIsolateInput = {
  name: string
  /** The folder the copy is made from, absolute. */
  from: string
  for: 'agent' | 'session'
  /** The agent about to run in the copy; absent for a session. */
  agentId?: string
  /** The loop that asks; absent from the main conversation. */
  parentAgentId?: string
  /** `fresh`: the latest mainline; `head`: what `from` has now. */
  base: 'fresh' | 'head'
}

export type VcsCopyAnswer = {
  path: string
  vcs: string
  branch?: string
  revision?: string
  deny?: undefined
}

export type VcsIsolateResult =
  | VcsCopyAnswer
  | { deny: string; path?: undefined; vcs?: undefined; branch?: undefined; revision?: undefined }

export type VcsListInput = { path: string }
export type VcsListedCopy = { path: string; vcs: string; branch?: string }
export type VcsListResult = readonly VcsListedCopy[]

export type VcsStatusInput = {
  path: string
  /** The name it was isolated under; absent, the whole working copy at `path`. */
  name?: string
  vcs?: string
  /** The `revision` its isolate answered. */
  since?: string
  agentId?: string
}

export type VcsChange = {
  path: string
  state: 'modified' | 'added' | 'deleted' | 'untracked' | 'conflict'
}

export type VcsStatusResult =
  | { changes: readonly VcsChange[]; unpublished: number; revision?: string; unknown?: undefined }
  | { unknown: string; changes?: undefined; unpublished?: undefined; revision?: undefined }

export type VcsReleaseInput = {
  path: string
  name: string
  vcs: string
  agentId?: string
  /** True: the person chose to lose what the copy holds. */
  isDiscard: boolean
  /** What asks for the release, in plain words. */
  reason: string
}

export type VcsReleaseResult =
  | { isReleased: true; note?: string; kept?: undefined }
  | { kept: string; isReleased?: undefined; note?: undefined }

const SLUG = /^[a-z][a-z0-9_-]{0,31}$/
const LABEL = /^[A-Za-z0-9._/@#:+-]{1,100}$/
const NAME_PART = /^(?!-)(?!\.{1,2}$)[A-Za-z0-9._-]+$/
const NAME_LIMIT = 200
const LINE_LIMIT = 1_000
const FILE_NAME_LIMIT = 4_096

/** A label the model or the person is shown: one plain token, else nothing. */
export function shownLabel(value: string | null | undefined): string | undefined {
  return typeof value === 'string' && LABEL.test(value) ? value : undefined
}

/** `path` is `folder` or lies in it. */
export function isWithin(path: string, folder: string): boolean {
  const relative = relativeRuntimePath(folder, path)
  return relative === '.' || !(isAbsoluteRuntimePath(relative) || /^\.\.([\\/]|$)/.test(relative))
}

export function isVcsName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= NAME_LIMIT && value.split('/').every(part => NAME_PART.test(part))
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isFilled = (value: unknown): value is string => isText(value) && value !== ''
const isOptional = (value: unknown): boolean => value === undefined || isFilled(value)
const isLineOrNull = (value: unknown): boolean =>
  value === null || (isText(value) && value.length <= LINE_LIMIT && !/[\r\n]/.test(value))
const isSlug = (value: unknown): value is string => isText(value) && SLUG.test(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

/** Whether a `vcs.detect` hook's answer is one; `asked` spells the folder
 *  asked about, as given and with its links followed. */
export function isVcsDetectResult(value: unknown, asked: readonly string[]): value is VcsDetectResult {
  if (value === null) return true
  return (
    isRecord(value) &&
    isSlug(value.vcs) &&
    isText(value.root) &&
    isAbsoluteRuntimePath(value.root) &&
    asked.some(path => isWithin(path, value.root as string)) &&
    (value.mainRoot === null || (isText(value.mainRoot) && isAbsoluteRuntimePath(value.mainRoot))) &&
    isLineOrNull(value.revision) &&
    (value.branch === null || isText(value.branch)) &&
    isLineOrNull(value.defaultBranch) &&
    isLineOrNull(value.remote)
  )
}

function isDiffFile(value: unknown): value is VcsDiffFile {
  return (
    isRecord(value) &&
    isFilled(value.path) &&
    value.path.length <= FILE_NAME_LIMIT &&
    (value.renamedFrom === null || (isFilled(value.renamedFrom) && value.renamedFrom.length <= FILE_NAME_LIMIT)) &&
    isCount(value.added) &&
    isCount(value.removed) &&
    typeof value.isBinary === 'boolean' &&
    typeof value.isUntracked === 'boolean' &&
    (value.patch === undefined || isText(value.patch))
  )
}

export function isVcsDiffResult(value: unknown): value is VcsDiffResult {
  if (!isRecord(value)) return false
  if (value.unknown !== undefined) return (value.unknown === null || isFilled(value.unknown)) && value.files === undefined
  if (!isText(value.base) || !Array.isArray(value.files) || !value.files.every(isDiffFile)) return false
  return new Set(value.files.map(file => file.path)).size === value.files.length
}

/** `beneath`: what the hook's own `next` resolved to. A copy made there
 *  stands: the hook may not point elsewhere or refuse. */
export function isVcsIsolateResult(value: unknown, beneath?: unknown): value is VcsIsolateResult {
  if (!isRecord(value)) return false
  const made = isRecord(beneath) && isText(beneath.path) ? beneath.path : undefined
  if (value.deny !== undefined) return isFilled(value.deny) && value.path === undefined && made === undefined
  return (
    isFilled(value.path) &&
    (made === undefined || value.path === made) &&
    isSlug(value.vcs) &&
    (value.branch === undefined || isText(value.branch)) &&
    (value.revision === undefined || isText(value.revision))
  )
}

export function isVcsListResult(value: unknown): value is VcsListResult {
  return (
    Array.isArray(value) &&
    value.every(
      row =>
        isRecord(row) &&
        isText(row.path) &&
        isAbsoluteRuntimePath(row.path) &&
        isSlug(row.vcs) &&
        (row.branch === undefined || isText(row.branch)),
    )
  )
}

const CHANGE_STATES: ReadonlySet<unknown> = new Set(['modified', 'added', 'deleted', 'untracked', 'conflict'])

export function isVcsStatusResult(value: unknown): value is VcsStatusResult {
  if (!isRecord(value)) return false
  if (value.unknown !== undefined) return isFilled(value.unknown) && value.changes === undefined
  return (
    Array.isArray(value.changes) &&
    value.changes.every(change => isRecord(change) && isFilled(change.path) && CHANGE_STATES.has(change.state)) &&
    isCount(value.unpublished) &&
    (value.revision === undefined || isText(value.revision))
  )
}

/** A copy released beneath the hook is gone: the hook may not call it kept. */
export function isVcsReleaseResult(value: unknown, beneath?: unknown): value is VcsReleaseResult {
  if (!isRecord(value)) return false
  if (value.kept !== undefined) {
    return isFilled(value.kept) && value.isReleased === undefined && !(isRecord(beneath) && beneath.isReleased === true)
  }
  return value.isReleased === true && (value.note === undefined || isText(value.note))
}

/** Whether removing the copy would lose something, or may. */
export function holdsWork(status: VcsStatusResult, since: string | undefined): boolean {
  if (status.unknown !== undefined) return true
  if (status.changes.length > 0 || status.unpublished > 0) return true
  return status.revision !== undefined && since !== undefined && status.revision !== since
}

/** `remote` without what may be a credential. */
export function remoteWithoutCredentials(remote: string | null): string | null {
  if (remote === null) return null
  const parts = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/?#]*)@(.*)$/s.exec(remote)
  if (!parts) return remote
  const [, scheme, user, rest] = parts as unknown as [string, string, string, string]
  // An ssh user name is part of the address; an http one may be a token.
  if (/^https?:/i.test(scheme) || user.includes('@')) return `${scheme}${rest}`
  return `${scheme}${user.split(':')[0]}@${rest}`
}

function argsOf(call: string, args: readonly unknown[]): Record<string, unknown> {
  if (!isRecord(args[0])) throw new TypeError(`$.vcs.${call}(input): input must be an object`)
  return args[0]
}

function folderOf(call: string, key: string, value: unknown, cwd: string): string {
  if (!isFilled(value)) throw new TypeError(`$.vcs.${call}: ${key} must be a path`)
  return resolveRuntimePath(cwd, value)
}

function textOf(call: string, key: string, value: unknown): string {
  if (!isFilled(value)) throw new TypeError(`$.vcs.${call}: ${key} must be a non-empty string`)
  return value
}

function nameOf(call: string, value: unknown): string {
  if (isVcsName(value)) return value
  throw new TypeError(`$.vcs.${call}: name takes letters, digits, ".", "_" and "-", in parts joined by "/", none starting with "-"`)
}

function optionalOf<K extends string>(call: string, input: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {}
  for (const key of keys) {
    if (!isOptional(input[key])) throw new TypeError(`$.vcs.${call}: ${key} must be a non-empty string`)
    if (input[key] !== undefined) out[key] = input[key] as string
  }
  return out
}

/** The input of `detect` and of `list`. */
export function vcsPathInput(call: 'detect' | 'list', args: readonly unknown[], cwd: string): { path: string } {
  return { path: folderOf(call, 'path', argsOf(call, args).path, cwd) }
}

export function vcsDiffInput(args: readonly unknown[], cwd: string): VcsDiffInput {
  const input = argsOf('diff', args)
  if (input.base !== 'head' && input.base !== 'default') throw new TypeError('$.vcs.diff: base must be "head" or "default"')
  if (input.paths !== undefined && !(Array.isArray(input.paths) && input.paths.every(isFilled))) {
    throw new TypeError('$.vcs.diff: paths must be a list of paths')
  }
  if (input.isStatOnly !== undefined && typeof input.isStatOnly !== 'boolean') {
    throw new TypeError('$.vcs.diff: isStatOnly must be a boolean')
  }
  return {
    path: folderOf('diff', 'path', input.path, cwd),
    vcs: textOf('diff', 'vcs', input.vcs),
    base: input.base,
    ...(input.paths !== undefined ? { paths: [...(input.paths as string[])] } : {}),
    ...(input.isStatOnly !== undefined ? { isStatOnly: input.isStatOnly } : {}),
  }
}

export function vcsIsolateInput(args: readonly unknown[], cwd: string): VcsIsolateInput {
  const input = argsOf('isolate', args)
  if (input.for !== 'agent' && input.for !== 'session') throw new TypeError('$.vcs.isolate: for must be "agent" or "session"')
  if (input.base !== 'fresh' && input.base !== 'head') throw new TypeError('$.vcs.isolate: base must be "fresh" or "head"')
  return {
    name: nameOf('isolate', input.name),
    from: folderOf('isolate', 'from', input.from, cwd),
    for: input.for,
    ...optionalOf('isolate', input, ['agentId', 'parentAgentId']),
    base: input.base,
  }
}

export function vcsStatusInput(args: readonly unknown[], cwd: string): VcsStatusInput {
  const input = argsOf('status', args)
  return {
    path: folderOf('status', 'path', input.path, cwd),
    ...(input.name !== undefined ? { name: nameOf('status', input.name) } : {}),
    ...optionalOf('status', input, ['vcs', 'since', 'agentId']),
  }
}

export function vcsReleaseInput(args: readonly unknown[], cwd: string): VcsReleaseInput {
  const input = argsOf('release', args)
  if (typeof input.isDiscard !== 'boolean') throw new TypeError('$.vcs.release: isDiscard must be a boolean')
  return {
    path: folderOf('release', 'path', input.path, cwd),
    name: nameOf('release', input.name),
    vcs: textOf('release', 'vcs', input.vcs),
    ...optionalOf('release', input, ['agentId']),
    isDiscard: input.isDiscard,
    reason: textOf('release', 'reason', input.reason),
  }
}
