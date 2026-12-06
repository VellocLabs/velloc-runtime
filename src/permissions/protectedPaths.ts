/**
 * Security: write-target guard. Reasons for a bypass-immune approval:
 * 'suspicious-path' (aliasing shapes, a network path outside the working
 * directories), 'sensitive-path' (the protected names of `sensitivePaths.ts`),
 * 'outside-workspace' (a bound session). Pure strings: no fs, no symlink
 * resolution.
 */

import {
  EDIT_TOOL_ID,
  WRITE_TOOL_ID,
} from '../prompting/fileToolNames'
import { relativeRuntimePath, resolveRuntimePath } from '../utils/runtimePaths'
import { extractFilePath } from './filePathRuleMatching'
import {
  hostIsWindowsLike,
  isNetworkPath,
  isNetworkPathOutside,
  sensitivePathVerdict,
  type SensitivePathVerdict,
} from './sensitivePaths'

export type PathGuardReason = SensitivePathVerdict | 'outside-workspace'

export type PathGuardContext = {
  /** Base for resolving a relative target. */
  cwd: string
  /** Workspace boundary base; absent or sandboxed → boundary not enforced. */
  projectRoot?: string
  /** Keys are additional boundary bases. */
  extraWorkspaceRoots?: Map<string, unknown>
  /** An allow rule with a rule string matched this call. */
  hasExplicitAllowRule?: boolean
  /** The session's auto-memory directory; writes inside it are always fine. */
  memoryDir?: string
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

const GUARDED_TOOLS: ReadonlySet<string> = new Set([
  EDIT_TOOL_ID,
  WRITE_TOOL_ID,
  'NotebookEdit',
])

/** Runtime-dir children that hold session state the agent may write. */
const RUNTIME_STATE_SUBDIRS: ReadonlySet<string> = new Set([
  'plans',
  'memory',
  'sessions',
  'worktrees',
  'projects',
  'working',
  'shared-workspace',
])

const SANDBOX_SEGMENT = 'shared-workspace'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function segmentsOf(path: string): string[] {
  return path.split(/[/\\]+/).filter(s => s.length > 0)
}

/** True when `target` is `base` or below it (same root required). */
function isWithin(base: string, target: string): boolean {
  const rel = relativeRuntimePath(base, target)
  if (rel === '.') return true
  if (rel === target) {
    // Different root: relativeRuntimePath hands the target back unchanged.
    return false
  }
  const first = segmentsOf(rel)[0]
  return first !== '..'
}

function lexicalBases(ctx: PathGuardContext): string[] {
  const bases = [ctx.projectRoot, ctx.cwd, ...(ctx.extraWorkspaceRoots?.keys() ?? [])]
  return bases.filter((b): b is string => typeof b === 'string' && b.length > 0)
}

function boundaryBases(ctx: PathGuardContext): string[] | null {
  const root = ctx.projectRoot
  if (!root) return null
  if (segmentsOf(root).includes(SANDBOX_SEGMENT)) return null
  return lexicalBases(ctx)
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function evaluateWriteTarget(
  toolName: string,
  input: Record<string, unknown>,
  ctx: PathGuardContext,
): PathGuardReason | null {
  if (ctx.hasExplicitAllowRule) return null
  if (!GUARDED_TOOLS.has(toolName)) return null

  const raw = extractFilePath(input)
  if (!raw) return null
  const resolved = resolveRuntimePath(ctx.cwd, raw)

  if (ctx.memoryDir && isWithin(ctx.memoryDir, resolved)) return null

  const named = isNetworkPath(raw) ? raw : resolved
  if (isNetworkPathOutside(named, lexicalBases(ctx), (path, base) => isWithin(base, path))) {
    return 'suspicious-path'
  }

  const verdict = sensitivePathVerdict(raw, resolved, {
    windowsHost: hostIsWindowsLike(),
    isOpenRuntimeChild: next => RUNTIME_STATE_SUBDIRS.has(next),
  })
  if (verdict) return verdict

  const bases = boundaryBases(ctx)
  if (bases && !bases.some(b => isWithin(b, resolved))) return 'outside-workspace'

  return null
}

/** One-line description used for the approval banner and ask reason. */
export function describePathGuardAsk(
  toolName: string,
  reason: PathGuardReason,
  target: string,
): string {
  switch (reason) {
    case 'sensitive-path':
      return `${toolName} a protected path (${target})`
    case 'suspicious-path':
      return `${toolName} a path with a suspicious pattern (${target})`
    case 'outside-workspace':
      return `${toolName} a file outside the workspace (${target})`
  }
}
