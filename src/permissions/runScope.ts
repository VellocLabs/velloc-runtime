/**
 * Security: the limits of a run the runtime forks for its own upkeep (F-11).
 * Set by the runtime on the fork's options, never by a model. `admit` is
 * checked before the session's own rules and can only refuse; every file a
 * SuperEdit commit in the run creates, changes, moves or removes must lie
 * under `writeRoot`.
 */

import {
  isAbsoluteRuntimePath,
  relativeRuntimePath,
  resolveRuntimePath,
} from '../utils/runtimePaths'

export type RunScopeTool = { name?: string; readsOnly?(input: unknown): boolean }

export type RunScope = {
  /** The one directory the run may change files under. */
  writeRoot: string
  /** Null to let the call through to the session's rules, else why it is refused. */
  admit: (tool: RunScopeTool, input: unknown) => string | null
}

/** `path` is `root` or below it, after collapsing `..`. */
export function isUnderRoot(path: string, root: string, cwd: string): boolean {
  const rel = relativeRuntimePath(resolveRuntimePath(cwd, root), resolveRuntimePath(cwd, path))
  if (rel === '.') return true
  if (rel === '') return false
  return rel.split(/[\\/]/)[0] !== '..' && !isAbsoluteRuntimePath(rel)
}

/** Null when `path` may be changed under `scope`, else the refusal. */
export function runScopeWriteDenial(scope: RunScope | undefined, path: string, cwd: string): string | null {
  if (!scope || isUnderRoot(path, scope.writeRoot, cwd)) return null
  return `This run may only change files inside ${scope.writeRoot}; ${path} is outside it.`
}
