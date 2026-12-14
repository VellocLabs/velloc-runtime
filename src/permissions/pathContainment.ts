/**
 * Security: path containment for the permission checks (F-13). A path is
 * inside a set of roots only when its lexical form lies under a literal root
 * AND its link-resolved form lies under a resolved root, so a link inside a
 * root that points out of it is not inside, while a root that itself sits
 * behind a link (junction, subst or mapped drive) still contains its files.
 */
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { basenameRuntimePath, dirnameRuntimePath, joinRuntimePath, resolveRuntimePath } from '../utils/runtimePaths'

/** Host realpath answers for one check, keyed by the path asked; `null` = unresolvable. */
export type ResolutionMemo = Map<string, Promise<string | null>>

export function newResolutionMemo(): ResolutionMemo {
  return new Map()
}

/** `create(key)`, asked at most once per key for the life of `memo`. */
export function memoisedLookup<K, V>(
  memo: Map<K, Promise<V>>,
  key: K,
  create: (key: K) => Promise<V>,
): Promise<V> {
  let pending = memo.get(key)
  if (!pending) {
    pending = create(key)
    memo.set(key, pending)
  }
  return pending
}

/** `resolve(path)`, asked at most once per path for the life of `memo`. */
export function memoisedResolution(
  memo: ResolutionMemo,
  path: string,
  resolve: (path: string) => Promise<string | null>,
): Promise<string | null> {
  return memoisedLookup(memo, path, resolve)
}

/**
 * The forms of an absolute path: `resolved` follows every link (a path that
 * does not exist yet resolves through its deepest existing ancestor).
 * `unresolvable`: the host could not place it. `lexicalOnly`: no resolver.
 */
export type PathForms =
  | { kind: 'resolved'; lexical: string; resolved: string }
  | { kind: 'unresolvable'; lexical: string }
  | { kind: 'lexicalOnly'; lexical: string }

type LinkResolver = Pick<RuntimeFs, 'realpath'> | undefined

function hostResolution(fs: LinkResolver): ((path: string) => Promise<string | null>) | undefined {
  const realpath = fs?.realpath
  if (!realpath) return undefined
  return async path => {
    try {
      const resolved = await realpath.call(fs, path, { resolveLinks: true })
      return typeof resolved === 'string' && resolved.length > 0 ? resolved : null
    } catch {
      return null
    }
  }
}

/** Contract: `absPath` must be absolute. Never throws. */
export async function resolvePathForms(
  absPath: string,
  fs: LinkResolver,
  memo: ResolutionMemo,
): Promise<PathForms> {
  const resolve = hostResolution(fs)
  if (!resolve) return { kind: 'lexicalOnly', lexical: absPath }
  const resolved = await memoisedResolution(memo, absPath, resolve)
  return resolved === null
    ? { kind: 'unresolvable', lexical: absPath }
    : { kind: 'resolved', lexical: absPath, resolved }
}

/** Every form a path is judged by: the lexical form, then the resolved one when it differs. */
export function formsToCheck(forms: PathForms): string[] {
  return forms.kind === 'resolved' && forms.resolved !== forms.lexical
    ? [forms.lexical, forms.resolved]
    : [forms.lexical]
}

/**
 * A set of roots in both forms. A root the host cannot resolve (or with no
 * resolver) stands for itself in `resolved`.
 */
export type RootForms = { literal: readonly string[]; resolved: readonly string[] }

export async function resolveRootForms(
  roots: readonly string[],
  fs: LinkResolver,
  memo: ResolutionMemo,
): Promise<RootForms> {
  const resolve = hostResolution(fs)
  const resolved = await Promise.all(
    roots.map(async root => (resolve ? await memoisedResolution(memo, root, resolve) : null) ?? root),
  )
  return { literal: [...roots], resolved: [...new Set(resolved)] }
}

/** Roots with no resolution: each stands for itself in both forms. */
export function literalRootForms(roots: readonly string[]): RootForms {
  return { literal: [...roots], resolved: [...roots] }
}

/**
 * Roots in both forms with links resolved above the root only: each root's
 * parent is resolved and the root's own last segment appended. An 8.3 short
 * name in an ancestor therefore folds into the long form, while a link that
 * replaces the root itself is not followed. A root that cannot be resolved
 * stands for itself.
 */
export async function resolveRootFormsKeepingLeaf(
  roots: readonly string[],
  fs: LinkResolver,
  memo: ResolutionMemo,
): Promise<RootForms> {
  const resolve = hostResolution(fs)
  if (!resolve) return literalRootForms(roots)
  const resolved = await Promise.all(
    roots.map(async root => {
      const leaf = basenameRuntimePath(root)
      const parent = dirnameRuntimePath(root)
      if (!leaf || parent === root) return root
      const resolvedParent = await memoisedResolution(memo, parent, resolve)
      return resolvedParent ? joinRuntimePath(resolvedParent, leaf) : root
    }),
  )
  return { literal: [...roots], resolved: [...new Set(resolved)] }
}

/**
 * Whether `path` is `root` or below it. Case-insensitive (defeats `.vElLoC`
 * style bypasses on case-insensitive filesystems) and traversal-aware: a `..`
 * that escapes the root is rejected even if the raw string still starts with
 * the root prefix. Relative inputs resolve against `cwd`.
 */
export function liesUnderRoot(path: string, root: string, cwd: string): boolean {
  const normRoot = resolveRuntimePath(cwd, root).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const normPath = resolveRuntimePath(cwd, path).replace(/\\/g, '/').toLowerCase()
  if (normPath === normRoot) return true
  if (!normPath.startsWith(normRoot + '/')) return false
  const rel = normPath.slice(normRoot.length + 1)
  return !rel.split('/').includes('..')
}

/** `path` is `root` or below it; relative inputs resolve against `cwd`. */
export type UnderRootTest = (path: string, root: string, cwd: string) => boolean

/**
 * Whether `forms` lies inside `roots`: lexical under a literal root, and the
 * resolved form (when there is one) under a resolved root. An `unresolvable`
 * path is judged on its lexical form here; callers that must refuse it check
 * `kind` first. `under` defaults to `liesUnderRoot`.
 */
export function formsInsideRoots(
  forms: PathForms,
  roots: RootForms,
  cwd: string,
  under: UnderRootTest = liesUnderRoot,
): boolean {
  if (!roots.literal.some(root => under(forms.lexical, root, cwd))) return false
  if (forms.kind !== 'resolved') return true
  return roots.resolved.some(root => under(forms.resolved, root, cwd))
}

/**
 * Whether the last segment of `forms` is itself a link: its parent resolved
 * with the file name appended differs from the whole path resolved. Only a
 * `resolved` path can tell; a hard link, a cloud-file placeholder and a link
 * whose target does not exist read as not a link (F-13).
 */
export async function lastSegmentIsLink(
  forms: PathForms,
  fs: LinkResolver,
  memo: ResolutionMemo,
): Promise<boolean> {
  if (forms.kind !== 'resolved') return false
  const resolve = hostResolution(fs)
  if (!resolve) return false
  const parent = dirnameRuntimePath(forms.lexical)
  if (parent === forms.lexical) return false
  const resolvedParent = await memoisedResolution(memo, parent, resolve)
  if (resolvedParent === null) return false
  const viaParent = joinRuntimePath(resolvedParent, basenameRuntimePath(forms.lexical))
  return comparable(viaParent) !== comparable(forms.resolved)
}

function comparable(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}
