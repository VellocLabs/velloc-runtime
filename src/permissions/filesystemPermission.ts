/**
 * File-tool permission pipelines (`vetFileRead`, `vetFileWrite`); the step
 * order decides which signal wins. Reads are not boundary-gated (an unmatched
 * read allows); only skills dirs get the session skill-scope allow; shell
 * tools are gated host-side by SafeCommandPolicy, not here.
 */

import { RUNTIME_DIR_NAME } from '../branding/runtimeDir' 
import type { ExtraWorkspaceRoot, ToolPermissionResult } from '../toolkit/permissionVerdict'
import {
  EDIT_TOOL_ID,
  READ_TOOL_ID,
  WRITE_TOOL_ID,
} from '../prompting/fileToolNames'
import { FIND_FILES_TOOL_ID } from '../prompting/processToolNames'
import { dirnameRuntimePath, resolveRuntimePath } from '../utils/runtimePaths'
import { extractFilePath, pathMatchesRuleWithRoot } from './filePathRuleMatching'
import { fileToolTarget } from './chatLocalAccess'
import {
  parseRuleText,
  type ToolRuleSpec,
} from './ruleText'
import type { RuleGateContext, RuleLists } from './ruleEngine'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import {
  formsInsideRoots,
  formsToCheck,
  lastSegmentIsLink,
  liesUnderRoot,
  literalRootForms,
  newResolutionMemo,
  resolvePathForms,
  resolveRootForms,
  resolveRootFormsKeepingLeaf,
  type PathForms,
  type ResolutionMemo,
  type RootForms,
} from './pathContainment'
import {
  hasSuspiciousShape,
  hostIsWindowsLike,
  isNetworkPath,
  isNetworkPathOutside,
  sensitivePathVerdict,
} from './sensitivePaths'

const NOTEBOOK_TOOL_ID = 'NotebookEdit'
const RUNTIME_DIR = RUNTIME_DIR_NAME.toLowerCase()

/** Tools that READ a file path (Read, Glob, Grep). */
const READ_TOOL_NAMES: ReadonlySet<string> = new Set([
  READ_TOOL_ID,
  'Glob',
  'Grep',
])

/** Tools that WRITE a file path (Write, Edit, NotebookEdit). */
const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  WRITE_TOOL_ID,
  EDIT_TOOL_ID,
  NOTEBOOK_TOOL_ID,
])

/** The forms of the target and the roots one file check judges by (`vetFileRead` / `vetFileWrite`). */
type VetForms = { forms: PathForms; pathsToCheck: string[]; memo: ResolutionMemo }

async function formsForVet(absPath: string, ctx: FilePermissionContext): Promise<VetForms> {
  const memo = newResolutionMemo()
  const forms = await resolvePathForms(absPath, ctx.fs, memo)
  await ensureResolvedRoots(ctx, memo)
  return { forms, pathsToCheck: formsToCheck(forms), memo }
}

/**
 * Fills `ctx.resolvedRoots` for the current working directories, once per
 * context (again only when the set of roots changed).
 */
export async function ensureResolvedRoots(ctx: FilePermissionContext, memo: ResolutionMemo): Promise<RootForms> {
  const literal = grantedRoots(ctx)
  if (ctx.resolvedRoots && sameRoots(ctx.resolvedRoots.literal, literal)) return ctx.resolvedRoots
  ctx.resolvedRoots = await resolveRootForms(literal, ctx.fs, memo)
  return ctx.resolvedRoots
}

function sameRoots(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((root, i) => root === b[i])
}

/** The working directories in both forms: resolved when filled, else literal only. */
function workingRootForms(ctx: FilePermissionContext): RootForms {
  const literal = grantedRoots(ctx)
  return ctx.resolvedRoots && sameRoots(ctx.resolvedRoots.literal, literal)
    ? ctx.resolvedRoots
    : literalRootForms(literal)
}

/**
 * Whether the absolute `absPath` is inside a working directory, links
 * resolved. Contract: an unresolvable path is outside for a write and judged
 * on its lexical form for a read. `memo` spans one check.
 */
export async function isInWorkingDirResolved(
  absPath: string,
  ctx: FilePermissionContext,
  memo: ResolutionMemo,
  op: 'read' | 'write',
): Promise<boolean> {
  const forms = await resolvePathForms(absPath, ctx.fs, memo)
  if (forms.kind === 'unresolvable' && op === 'write') return false
  await ensureResolvedRoots(ctx, memo)
  return formsInsideRoots(forms, workingRootForms(ctx), ctx.cwd)
}

export type FilePermissionContext = {
  cwd: string
  projectRoot?: string
  /** User home dir — root for `~/…` rule patterns. */
  homeDir?: string
  /** Extra working directories, each with the source that granted it. */
  extraWorkspaceRoots?: Map<string, ExtraWorkspaceRoot>
  mode?: string
  ruleLists?: RuleLists
  /** Per-source rule maps, so a decision can name the settings source it came from. */
  allowRuleBook?: Record<string, string[]>
  denyRuleBook?: Record<string, string[]>
  askRuleBook?: Record<string, string[]>
  /** Memory dir carve-out (agent's own state). */
  memoryDir?: string
  /** Plan file carve-out (the sole writable path in plan mode). */
  planFilePath?: string
  /** Config home dir (`~/.velloc`) — for internal path carve-outs. */
  configHome?: string
  /** Session ID — for session-scoped carve-outs (transcript, tool-details). */
  sessionId?: string
  /**
   * This session's own storage directory (`<storage base>/<sessionId>`): the
   * only part of a `.velloc/projects` or `.velloc/sessions` tree that is a
   * write carve-out.
   */
  sessionDir?: string
  /**
   * This session's scratchpad dir as the runtime resolved it (under the host's
   * temp directory) — writable throwaway area, writable without a prompt.
   */
  freeWriteDir?: string
  /**
   * Per-task workspace dirs the current turn may write to without a prompt.
   * Keyed arbitrarily; values are absolute workspace dirs.
   */
  taskWorkspaceDirs?: string[]
  /** Folders of the skills this session loaded; reading inside them asks nothing (F-13). */
  skillDirs?: readonly string[]
  /**
   * Filesystem operations for link resolution. With `realpath`, both the
   * original and the link-resolved path are checked.
   */
  fs?: RuntimeFs
  /** The working directories in both forms; filled by the first check that resolves. */
  resolvedRoots?: RootForms
  /** The read fence: reads only inside `fenceRoots`, in every mode (F-13). */
  blockReadsOutside?: boolean
  /** The write fence: writes only inside `fenceRoots`, in every mode (F-13). */
  blockWritesOutside?: boolean
  /** The managed settings folder the host named; nothing in it is written. */
  managedSettingsDir?: string
  /** The fence's directories in both forms; filled by the first fenced check. */
  resolvedFenceRoots?: RootForms
}

// ---------------------------------------------------------------------------
// Rule matching helpers (file-path scoped)
// ---------------------------------------------------------------------------

/** Root context for resolving rooted patterns (`~/x`, `/abs/x`, `//x`). */
type RuleRoots = { homeDir?: string; projectRoot?: string; cwd?: string }

/** First matching file-path rule from a flat list, or undefined. */
function firstMatchingPathRule(
  rules: readonly string[] | undefined,
  toolName: string,
  filePath: string,
  roots: RuleRoots,
): string | undefined {
  if (!rules) return undefined
  for (const ruleString of rules) {
    const rule = parseRuleText(ruleString)
    if (pathRuleMatchesTool(rule, toolName, filePath, roots)) return ruleString
  }
  return undefined
}

/**
 * First matching file-path rule across per-source maps, returning the rule
 * string AND the settings source it came from.
 * The managed layer is checked first so a rule it also holds is attributed to
 * it. Returns undefined when no source has a matching rule.
 */
const RULE_SOURCE_PRECEDENCE: readonly string[] = [
  'policySettings',
  'userSettings',
  'projectSettings',
  'localSettings',
  'flagSettings',
  'cliArg',
  'command',
  'session',
]

function firstMatchingPathRuleBySource(
  bySource: Record<string, string[]> | undefined,
  toolName: string,
  filePath: string,
  roots: RuleRoots,
): { ruleString: string; source: string } | undefined {
  if (!bySource) return undefined
  for (const source of RULE_SOURCE_PRECEDENCE) {
    const rules = bySource[source]
    if (!rules?.length) continue
    for (const ruleString of rules) {
      const rule = parseRuleText(ruleString)
      if (pathRuleMatchesTool(rule, toolName, filePath, roots)) {
        return { ruleString, source }
      }
    }
  }
  return undefined
}

/** Whether a parsed rule matches a file tool call at `filePath`. */
function pathRuleMatchesTool(
  rule: ToolRuleSpec,
  toolName: string,
  filePath: string,
  roots: RuleRoots,
): boolean {
  // Tool-name match: Read rules match any read tool, Edit rules match any write tool.
  const ruleApplies =
    rule.toolName === toolName ||
    (rule.toolName === READ_TOOL_ID && READ_TOOL_NAMES.has(toolName)) ||
    (rule.toolName === EDIT_TOOL_ID && WRITE_TOOL_NAMES.has(toolName))
  if (!ruleApplies) return false
  // Tool-wide rule (no content) matches any path.
  if (rule.ruleContent === undefined) return true
  // Root-aware path matching: `~/x`, `/abs/x`, `//x` resolve
  // against their root; `./x` / `x` match anywhere.
  return pathMatchesRuleWithRoot(rule.ruleContent, filePath, roots)
}

/**
 * The set of allowed working directories: the project root, the session cwd, and any additional working directories the
 * user has granted. Order is not significant — containment is an OR.
 */
export function grantedRoots(ctx: FilePermissionContext): string[] {
  return [
    ctx.projectRoot,
    ctx.cwd,
    ...(ctx.extraWorkspaceRoots
      ? [...ctx.extraWorkspaceRoots.keys()]
      : []),
  ].filter((b): b is string => typeof b === 'string' && b.length > 0)
}

export { liesUnderRoot }

/**
 * The fence's directories (F-13): the project root, the session cwd and every
 * extra working directory except those project settings granted, so a
 * repository cannot widen the fence it sits in.
 */
export function fenceRoots(ctx: FilePermissionContext): string[] {
  const extra = [...(ctx.extraWorkspaceRoots?.entries() ?? [])]
    .filter(([, root]) => root.source !== 'projectSettings')
    .map(([path]) => path)
  return [ctx.projectRoot, ctx.cwd, ...extra].filter((b): b is string => typeof b === 'string' && b.length > 0)
}

async function fenceRootForms(ctx: FilePermissionContext, memo: ResolutionMemo): Promise<RootForms> {
  const literal = fenceRoots(ctx)
  if (ctx.resolvedFenceRoots && sameRoots(ctx.resolvedFenceRoots.literal, literal)) return ctx.resolvedFenceRoots
  ctx.resolvedFenceRoots = await resolveRootForms(literal, ctx.fs, memo)
  return ctx.resolvedFenceRoots
}

/** Whether the fence for `op` is on. */
export function fenceIsOn(op: 'read' | 'write', ctx: FilePermissionContext): boolean {
  return (op === 'read' ? ctx.blockReadsOutside : ctx.blockWritesOutside) === true
}

/**
 * Security: whether the fence for `op` keeps a call from `forms` (F-13). The
 * fence is on and the path is in none of its directories, every form counted
 * (a link out is outside; a write that cannot be resolved is outside), and
 * not in the runtime's own folders (plan file, memory, skills, scratchpad,
 * session records). Without `memo` the check is lexical, on literal roots.
 */
export async function outsideFence(
  forms: PathForms,
  op: 'read' | 'write',
  ctx: FilePermissionContext,
  memo?: ResolutionMemo,
): Promise<boolean> {
  if (!fenceIsOn(op, ctx)) return false
  const exempt = op === 'read' ? isReadableInternalPath : isInternalWritePath
  if (formsToCheck(forms).every(path => exempt(path, ctx))) return false
  if (op === 'write' && forms.kind === 'unresolvable') return true
  const roots = memo ? await fenceRootForms(ctx, memo) : literalRootForms(fenceRoots(ctx))
  return !formsInsideRoots(forms, roots, ctx.cwd)
}

/**
 * The fixed leading folder of a file-search pattern, absolute: the segments
 * before the first wildcard (a pattern with none names a file, so its
 * folder), from the call's `path` or the cwd. Undefined when the pattern
 * starts with a wildcard: the search folder itself is then what is read.
 */
export function searchPatternBase(input: Record<string, unknown>, cwd: string): string | undefined {
  const pattern = input.pattern
  if (typeof pattern !== 'string' || pattern.length === 0) return undefined
  const segments = pattern.split(/[\\/]/)
  const fixed: string[] = []
  for (const segment of segments) {
    if (/[*?[\]{}]/.test(segment)) break
    fixed.push(segment)
  }
  if (fixed.length === segments.length) fixed.pop()
  if (fixed.length === 0) return undefined
  const from = typeof input.path === 'string' && input.path.length > 0 ? resolveRuntimePath(cwd, input.path) : cwd
  return resolveRuntimePath(from, fixed.join('/'))
}

/** Security: whether `filePath` is in the managed settings folder, which no call writes (F-13). */
export function isManagedSettingsPath(filePath: string, ctx: FilePermissionContext): boolean {
  return underDir(resolveRuntimePath(ctx.cwd, filePath), ctx.managedSettingsDir)
}

/** The model's text for a call a fence refused. */
export function fenceDenialMessage(toolName: string, op: 'read' | 'write', filePath: string): string {
  const verb = op === 'read' ? 'read' : 'write'
  return `Permission to ${verb} ${filePath} has been denied: settings confine ${toolName} ${verb}s to the working directories, and this path is outside them.`
}

/**
 * Whether `filePath` is inside any allowed working directory: lexically under
 * a literal root and, given `forms`, its resolved form under a resolved root
 * (`ctx.resolvedRoots`, literal until filled). Without `forms` the check is
 * lexical only.
 */
export function isInWorkingDir(filePath: string, ctx: FilePermissionContext, forms?: PathForms): boolean {
  return formsInsideRoots(forms ?? { kind: 'lexicalOnly', lexical: filePath }, workingRootForms(ctx), ctx.cwd)
}

/** Whether `filePath` is the session plan file (writable in plan mode). */
function isPlanFile(filePath: string, ctx: FilePermissionContext): boolean {
  if (!ctx.planFilePath) return false
  const resolved = resolveRuntimePath(ctx.cwd, filePath)
  const planResolved = resolveRuntimePath(ctx.cwd, ctx.planFilePath)
  return resolved.replace(/\\/g, '/').toLowerCase() === planResolved.replace(/\\/g, '/').toLowerCase()
}

/** Whether `filePath` is inside the memory dir (agent's own state). */
function isMemoryPath(filePath: string, ctx: FilePermissionContext): boolean {
  if (!ctx.memoryDir) return false
  const resolved = resolveRuntimePath(ctx.cwd, filePath)
  const normMem = ctx.memoryDir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const normTarget = resolved.replace(/\\/g, '/').toLowerCase()
  return normTarget === normMem || normTarget.startsWith(normMem + '/')
}

/**
 * Whether `filePath` is inside the per-session scratchpad dir. The scratchpad is the agent's throwaway/intermediate-file
 * area — always writable without a prompt.
 */
function inFreeWriteDir(filePath: string, ctx: FilePermissionContext): boolean {
  return underDir(resolveRuntimePath(ctx.cwd, filePath), ctx.freeWriteDir)
}

/**
 * Whether `filePath` is inside one of the current turn's per-task workspace
 * dirs. Each background/side task gets its own writable workspace so
 * concurrent tasks don't collide.
 */
function isTaskWorkspacePath(filePath: string, ctx: FilePermissionContext): boolean {
  if (!ctx.taskWorkspaceDirs?.length) return false
  const resolved = resolveRuntimePath(ctx.cwd, filePath)
  return ctx.taskWorkspaceDirs.some(ws => underDir(resolved, ws))
}

/**
 * Whether `filePath` is under a `.velloc` internal-state subdir (plans, memory,
 * sessions, worktrees, projects, shared-workspace). These are agent-writable
 * working state, exempt from the dangerous-dir block — mirrors
 * VELLOC_INTERNAL_STATE_DIRS in checkFilePathSafety. `shared-workspace` is the
 * per-type SANDBOX workspace (`<home>/.velloc/shared-workspace/<type>`) — the
 * agent's working directory for unbound agent/chat sessions.
 */
function isVellocInternalState(filePath: string, ctx: FilePermissionContext): boolean {
  const resolved = resolveRuntimePath(ctx.cwd, filePath)
  const segments = resolved.split(/[/\\]+/).filter(Boolean).map(s => s.toLowerCase())
  const idx = segments.indexOf(RUNTIME_DIR)
  if (idx === -1) return false
  const next = segments[idx + 1] ?? ''
  return new Set(['plans', 'memory', 'sessions', 'worktrees', 'projects', 'shared-workspace']).has(next)
}

/**
 * Write-specific internal-state check: same as isVellocInternalState but
 * EXCLUDES `shared-workspace`. The shared-workspace is the agent's working
 * directory where user files live — explicit ask/deny rules MUST apply there
 * (unlike plans/memory/sessions which are agent-owned state the agent must
 * always be able to write). Reads still use the full isVellocInternalState.
 */
function isVellocInternalStateForWrite(filePath: string, ctx: FilePermissionContext): boolean {
  const resolved = resolveRuntimePath(ctx.cwd, filePath)
  const segments = resolved.split(/[/\\]+/).filter(Boolean).map(s => s.toLowerCase())
  const idx = segments.indexOf(RUNTIME_DIR)
  if (idx === -1) return false
  return isWorkingStateSegment(segments[idx + 1] ?? '', resolved, ctx)
}

/** Under `.velloc`, subdirectories that are agent working state for writes. */
const WRITABLE_STATE_DIRS: ReadonlySet<string> = new Set(['plans', 'memory', 'worktrees', 'working'])
/** Under `.velloc`, subdirectories that hold every session's storage. */
const SESSION_STORAGE_DIRS: ReadonlySet<string> = new Set(['projects', 'sessions'])

/**
 * Whether `next`, the segment right after `.velloc` in `resolved`, names
 * agent working state for a write. Security: session storage counts only
 * inside this session's own directory (F-13).
 */
function isWorkingStateSegment(next: string, resolved: string, ctx: FilePermissionContext): boolean {
  if (WRITABLE_STATE_DIRS.has(next)) return true
  return SESSION_STORAGE_DIRS.has(next) && underDir(resolved, ctx.sessionDir)
}

/** Direct children of the configuration directory that keep the protected-path ask instead of being refused. */
const ASKABLE_CONFIG_FILES: ReadonlySet<string> = new Set(['settings.json', 'settings.local.json', 'mcp.json'])
/** Subdirectories of the configuration directory open to the agent's writes. */
const OPEN_CONFIG_DIRS: ReadonlySet<string> = new Set(['worktrees', 'shared-workspace', 'skills'])
/** Under the configuration directory, the folder holding each session's dev mods in `<sessionId>/`. */
const DEV_MODS_DIR = 'dev-mods'

/**
 * Security: whether `filePath` is a runtime-private file: under the
 * configuration directory and none of this session's plan file, the memory
 * directory, the scratchpad, a task workspace, this session's dev mods
 * folder, an open subdirectory or an askable configuration file. Such a write is refused in every mode (F-13).
 */
export function isRuntimePrivatePath(filePath: string, ctx: FilePermissionContext): boolean {
  if (!ctx.configHome) return false
  const resolved = resolveRuntimePath(ctx.cwd, filePath)
  const home = normPath(ctx.configHome)
  const target = normPath(resolved)
  if (target !== home && !target.startsWith(home + '/')) return false
  if (
    isPlanFile(resolved, ctx) ||
    isMemoryPath(resolved, ctx) ||
    inFreeWriteDir(resolved, ctx) ||
    isTaskWorkspacePath(resolved, ctx)
  ) {
    return false
  }
  const rest = target.slice(home.length + 1).split('/').filter(Boolean)
  if (rest.length === 0) return true
  if (OPEN_CONFIG_DIRS.has(rest[0])) return false
  if (rest[0] === DEV_MODS_DIR && rest.length > 1 && !!ctx.sessionId && rest[1] === ctx.sessionId.toLowerCase()) {
    return false
  }
  return !(rest.length === 1 && ASKABLE_CONFIG_FILES.has(rest[0]))
}

/** Normalize a path for case-insensitive, separator-agnostic comparison. */
export function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** Whether `target` is inside (or equal to) `base`, case-insensitively. */
function underDir(target: string, base: string | undefined): boolean {
  if (!base) return false
  const t = normPath(target)
  const b = normPath(base)
  return t === b || t.startsWith(b + '/')
}

/**
 * Session-scoped `.velloc/skills/{name}/**` allow rule bypass (write pipeline
 * step 1.6). Checks if a session-source allow rule grants edits to a skill dir.
 * Only session rules count — a user/project rule shouldn't silently bypass the
 * safety check. The rule must not contain `..` and must end with `/**`.
 */
function isSessionSkillScopeAllowed(
  filePath: string,
  ctx: FilePermissionContext,
  roots: RuleRoots,
): boolean {
  const sessionAllowRules = ctx.allowRuleBook?.session
  if (!sessionAllowRules?.length) return false
  const resolved = resolveRuntimePath(ctx.cwd, filePath)
  for (const ruleString of sessionAllowRules) {
    const rule = parseRuleText(ruleString)
    // Must be an Edit rule with content (a path pattern).
    if (rule.toolName !== EDIT_TOOL_ID || !rule.ruleContent) continue
    const content = rule.ruleContent
    // Reject traversal and require a `/**` suffix (scoped to a subtree).
    if (content.includes('..') || !content.endsWith('/**')) continue
    // Must target a skills dir (`.velloc/skills/` or `.claude/skills/`).
    if (!content.includes('/skills/')) continue
    if (pathMatchesRuleWithRoot(content, resolved, roots)) return true
  }
  return false
}

/**
 * Security: the agent's own readable state, exempt from read ask/deny: plan
 * file, memory dir, `~/.velloc/projects/<slug>/`, teams dir, skills dirs.
 */
export function isReadableInternalPath(filePath: string, ctx: FilePermissionContext): boolean {
  const resolved = resolveRuntimePath(ctx.cwd, filePath)
  // Plan file + memory + scratchpad + task workspace (also write carve-outs).
  if (
    isPlanFile(filePath, ctx) ||
    isMemoryPath(filePath, ctx) ||
    inFreeWriteDir(filePath, ctx) ||
    isTaskWorkspacePath(filePath, ctx)
  ) {
    return true
  }
  // Per-project storage: transcripts, tool-details, tasks, subagents, memory all
  // live under <configHome>/projects/<slug>/. Reading any of it is internal.
  if (ctx.configHome && underDir(resolved, `${ctx.configHome}/projects`)) return true
  // Teams coordination dir (<configHome>/teams/).
  if (ctx.configHome && underDir(resolved, `${ctx.configHome}/teams`)) return true
  // Skills dirs (user + project) — the agent reads skill definitions.
  if (ctx.homeDir && underDir(resolved, `${ctx.homeDir}/.velloc/skills`)) return true
  if (underDir(resolved, resolveRuntimePath(ctx.cwd, '.velloc/skills'))) return true
  // The folder of every skill the session loaded (plugin, mod and external skills too).
  if (ctx.skillDirs?.some(dir => underDir(resolved, dir))) return true
  // Any .velloc internal-state subdir (plans/memory/sessions/worktrees/projects).
  if (isVellocInternalState(filePath, ctx)) return true
  return false
}

// ---------------------------------------------------------------------------
// Multi-path helpers (symlink-aware)
// ---------------------------------------------------------------------------

/**
 * Match a rule against ANY of the given path representations. Returns the first
 * match found (by-source precedence, then flat list fallback).
 */
function matchAnyPath(
  bySource: Record<string, string[]> | undefined,
  flatList: string[] | undefined,
  toolName: string,
  paths: string[],
  roots: RuleRoots,
): { ruleString: string; source: string } | undefined {
  for (const p of paths) {
    const match =
      firstMatchingPathRuleBySource(bySource, toolName, p, roots) ??
      (() => {
        const rule = firstMatchingPathRule(flatList, toolName, p, roots)
        return rule ? { ruleString: rule, source: 'unknown' } : undefined
      })()
    if (match) return match
  }
  return undefined
}

/**
 * The first `behavior` rule for `toolName` covering any of `paths` (absolute),
 * as the file pipelines match it: a `Read(…)` rule covers every read tool, an
 * `Edit(…)` rule every write tool. For checks outside the file pipelines.
 */
export function matchingPathRule(
  behavior: 'allow' | 'deny',
  toolName: string,
  paths: string[],
  ctx: FilePermissionContext,
): { ruleString: string; source: string } | undefined {
  const roots: RuleRoots = { homeDir: ctx.homeDir, projectRoot: ctx.projectRoot, cwd: ctx.cwd }
  return behavior === 'deny'
    ? matchAnyPath(ctx.denyRuleBook, ctx.ruleLists?.deny, toolName, paths, roots)
    : matchAnyPath(ctx.allowRuleBook, ctx.ruleLists?.allow, toolName, paths, roots)
}

/**
 * Match a whole-tool rule (no ruleContent) without requiring a file path.
 * Used when the tool input has no extractable path (e.g. malformed Write call).
 * Checks per-source maps first (in precedence order), then the flat list.
 */
function matchWholeToolRule(
  bySource: Record<string, string[]> | undefined,
  flatList: string[] | undefined,
  toolName: string,
): { ruleString: string; source: string } | undefined {
  // Check per-source maps in precedence order
  if (bySource) {
    for (const source of RULE_SOURCE_PRECEDENCE) {
      const rules = bySource[source]
      if (!rules?.length) continue
      for (const ruleString of rules) {
        const rule = parseRuleText(ruleString)
        // Whole-tool rule: toolName matches and no ruleContent
        const ruleApplies =
          rule.toolName === toolName ||
          (rule.toolName === READ_TOOL_ID && READ_TOOL_NAMES.has(toolName)) ||
          (rule.toolName === EDIT_TOOL_ID && WRITE_TOOL_NAMES.has(toolName))
        if (ruleApplies && rule.ruleContent === undefined) {
          return { ruleString, source }
        }
      }
    }
  }
  // Check flat list
  if (flatList) {
    for (const ruleString of flatList) {
      const rule = parseRuleText(ruleString)
      const ruleApplies =
        rule.toolName === toolName ||
        (rule.toolName === READ_TOOL_ID && READ_TOOL_NAMES.has(toolName)) ||
        (rule.toolName === EDIT_TOOL_ID && WRITE_TOOL_NAMES.has(toolName))
      if (ruleApplies && rule.ruleContent === undefined) {
        return { ruleString, source: 'unknown' }
      }
    }
  }
  return undefined
}

/**
 * Whether a path names an internal write location (plan/memory/scratchpad/
 * task-workspace/.velloc internal state), judged on the literal path alone.
 * Uses the write-specific internal-state check that EXCLUDES shared-workspace
 * (the agent's working dir), so explicit ask/deny rules apply there.
 */
export function isInternalWritePath(filePath: string, ctx: FilePermissionContext): boolean {
  return (
    isPlanFile(filePath, ctx) ||
    isMemoryPath(filePath, ctx) ||
    inFreeWriteDir(filePath, ctx) ||
    isTaskWorkspacePath(filePath, ctx) ||
    isVellocInternalStateForWrite(filePath, ctx)
  )
}

/** The carve-out directories, excluding the plan file and `.velloc`
 *  internal state, in literal form. */
function internalWriteDirs(ctx: FilePermissionContext): string[] {
  return [ctx.freeWriteDir, ctx.memoryDir, ...(ctx.taskWorkspaceDirs ?? [])]
    .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0)
}

/**
 * Whether a write target is internal. A target with no link of its own (its
 * resolved form equals the lexical path up to spelling) is matched on its
 * resolved form, so a carve-out
 * root's other host spelling — an 8.3 short name — still matches. A target
 * whose path follows a link must also name the carve-out lexically, so a link
 * from outside into it is not carved out, and its resolved form must stay
 * inside, so a link inside it that resolves out of it is not either. `.velloc`
 * internal state is judged on both forms. Without a resolver the lexical form
 * decides.
 */
async function isInternalWriteForms(
  forms: PathForms,
  ctx: FilePermissionContext,
  memo: ResolutionMemo,
): Promise<boolean> {
  if (forms.kind !== 'resolved') return isInternalWritePath(forms.lexical, ctx)
  if (isInternalWritePath(forms.lexical, ctx) || normPath(forms.resolved) === normPath(forms.lexical)) {
    const dirs = internalWriteDirs(ctx)
    if (dirs.length > 0) {
      const roots = await resolveRootFormsKeepingLeaf(dirs, ctx.fs, memo)
      if (roots.resolved.some(root => liesUnderRoot(forms.resolved, root, ctx.cwd))) return true
    }
    if (ctx.planFilePath) {
      const plan = await resolveRootFormsKeepingLeaf([ctx.planFilePath], ctx.fs, memo)
      if (plan.resolved.some(file => normPath(forms.resolved) === normPath(file))) return true
    }
  }
  return (
    isVellocInternalStateForWrite(forms.lexical, ctx) &&
    isVellocInternalStateForWrite(forms.resolved, ctx)
  )
}

/**
 * Check write safety against ANY of the given path representations: a network
 * path outside the working directories first, then the first protected-name
 * or shape reason on any representation, then the workspace boundary. Under
 * bypassPermissions only the suspicious and network shapes count: a sensitive
 * name or folder and a write outside the bound project run (F-13).
 */
function checkWriteSafetyAnyPath(
  namedPath: string,
  forms: PathForms,
  paths: string[],
  ctx: FilePermissionContext,
): 'sensitive-path' | 'outside-workspace' | 'suspicious-path' | null {
  if (reachesNetworkOutsideRoots(namedPath, forms, ctx)) return 'suspicious-path'
  const reasons = paths.map(p => checkWriteSafety(p, ctx))
  if (ctx.mode === 'bypassPermissions') {
    return reasons.includes('suspicious-path') ? 'suspicious-path' : null
  }
  const reason = reasons.find(r => r !== null)
  if (reason) return reason
  return isOutsideBoundProject(forms, ctx) ? 'outside-workspace' : null
}

/**
 * Security: whether a write lands on a network path that is not inside a
 * working directory, judged on the path as named, its absolute form against
 * the literal roots and its resolved form against the resolved roots (a link
 * can lead to a share; a workspace on a mapped drive resolves to its share).
 */
function reachesNetworkOutsideRoots(namedPath: string, forms: PathForms, ctx: FilePermissionContext): boolean {
  const roots = workingRootForms(ctx)
  const under = (path: string, root: string) => liesUnderRoot(path, root, ctx.cwd)
  const named = isNetworkPath(namedPath) ? namedPath : forms.lexical
  if (isNetworkPathOutside(named, roots.literal, under)) return true
  return forms.kind === 'resolved' && isNetworkPathOutside(forms.resolved, roots.resolved, under)
}

// ---------------------------------------------------------------------------
// vetFileWrite
// ---------------------------------------------------------------------------

/**
 * Contract: write pipeline, in order: deny rule → deny; unresolvable or
 * runtime-private path → deny; ask rule → ask; internal carve-out (a
 * sensitive file name excepted) and session `.velloc/skills/**` → allow;
 * safety → ask; acceptEdits in the working dir → allow; allow rule → allow;
 * else ask, inside the working dir as well (F-13). Under bypassPermissions the
 * safety step keeps only a link escape and a suspicious or network path. With `ctx.fs.realpath`, links are
 * resolved: a deny/safety hit on ANY of the original and resolved path wins,
 * the working dir needs the original under a literal root AND the resolved
 * path under a resolved root, and a path that cannot be resolved is denied.
 * Bypass is handled by the caller.
 */
export async function vetFileWrite(
  toolName: string,
  input: Record<string, unknown>,
  ctx: FilePermissionContext,
): Promise<ToolPermissionResult> {
  const filePath = extractFilePath(input)
  if (!filePath) {
    // No file path in input — only whole-tool deny/allow rules can decide.
    // This ensures "always allow" (which adds a whole-tool rule) prevents re-prompting.
    const denyMatch = matchWholeToolRule(ctx.denyRuleBook, ctx.ruleLists?.deny, toolName)
    if (denyMatch) {
      return {
        behavior: 'deny',
        message: `Permission to use ${toolName} has been denied by rule "${denyMatch.ruleString}".`,
        verdictReason: { type: 'rule', rule: denyMatch.ruleString, source: denyMatch.source as any },
      }
    }
    const allowMatch = matchWholeToolRule(ctx.allowRuleBook, ctx.ruleLists?.allow, toolName)
    if (allowMatch) {
      return {
        behavior: 'allow',
        verdictReason: { type: 'rule', rule: allowMatch.ruleString, source: allowMatch.source as any },
      }
    }
    // No whole-tool rule matched — ask with a generic message.
    return { behavior: 'ask', message: `Permission required to use ${toolName}.` }
  }

  const roots: RuleRoots = {
    homeDir: ctx.homeDir,
    projectRoot: ctx.projectRoot,
    cwd: ctx.cwd,
  }

  // The original path and its link-resolved form.
  const { forms, pathsToCheck, memo } = await formsForVet(resolveRuntimePath(ctx.cwd, filePath), ctx)

  // 1. Deny rule — highest precedence, immune to bypass/acceptEdits. A deny on
  //    ANY representation wins, so a symlink cannot dodge a deny.
  const denyMatch = matchAnyPath(ctx.denyRuleBook, ctx.ruleLists?.deny, toolName, pathsToCheck, roots)
  if (denyMatch) {
    return {
      behavior: 'deny',
      message: `Permission to write ${filePath} has been denied by rule "${denyMatch.ruleString}".`,
      verdictReason: { type: 'rule', rule: denyMatch.ruleString, source: denyMatch.source as any },
    }
  }

  // 1.1. Security: a write whose links cannot be resolved is refused — where
  //      it would land cannot be checked.
  if (forms.kind === 'unresolvable') {
    return {
      behavior: 'deny',
      message: `Permission to write ${filePath} has been denied: the path could not be resolved, so where the write would land cannot be checked.`,
    }
  }

  // 1.2. Security: runtime-private files are refused in every mode; a hit on
  //      ANY representation refuses, so a link into them is refused too.
  if (pathsToCheck.some(p => isRuntimePrivatePath(p, ctx))) {
    return {
      behavior: 'deny',
      message: `Permission to write ${filePath} has been denied: it is a file the runtime keeps for itself.`,
    }
  }

  // 1.3. Security: the managed settings folder is written by no call, in any mode.
  if (pathsToCheck.some(p => isManagedSettingsPath(p, ctx))) {
    return {
      behavior: 'deny',
      message: `Permission to write ${filePath} has been denied: it is in the managed settings folder.`,
    }
  }

  // 1.4. Security: the write fence, in every mode (F-13). The runtime's own
  //      folders are exempt, so the carve-out below still applies.
  if (await outsideFence(forms, 'write', ctx, memo)) {
    return { behavior: 'deny', message: fenceDenialMessage(toolName, 'write', filePath) }
  }

  // 1.5. Ask rule — before every carve-out and allow. An ask on ANY
  //      representation wins, so `ask: ['Write(/tmp/**)']` still prompts
  //      beside `allow: ['Write']`.
  const askMatch = matchAnyPath(ctx.askRuleBook, ctx.ruleLists?.ask, toolName, pathsToCheck, roots)
  if (askMatch) {
    return {
      behavior: 'ask',
      message: `Permission required to write ${filePath} (rule "${askMatch.ruleString}").`,
      verdictReason: { type: 'rule', rule: askMatch.ruleString, source: askMatch.source as any },
    }
  }

  // 1.5. Internal carve-out: plan file + memory dir + scratchpad + per-task
  // workspace + .velloc internal-state subdirs are writable without a prompt,
  // except a sensitive file name. MUST come before the dangerous-dir check
  // (`.velloc` is a dangerous dir, but plans/memory/sessions/worktrees/projects
  // live under it). A target that follows a link must name a carve-out path
  // too, and its resolved form must stay inside it; a target with no link of
  // its own is matched on its resolved form, so a carve-out root's other host
  // spelling (an 8.3 short name) still matches. The subdir list mirrors
  // VELLOC_INTERNAL_STATE_DIRS.
  if (!hasSensitiveFileName(forms.lexical) && await isInternalWriteForms(forms, ctx, memo)) {
    return { behavior: 'allow' }
  }

  // 1.6. Session-scoped `.velloc/skills/{name}/**` allow rule bypass. Lets a narrow session rule grant skill edits without exposing all of
  // `.velloc/`. Only session-source rules count (a user/project rule shouldn't
  // silently bypass the safety check). Runs BEFORE the safety check.
  if (isSessionSkillScopeAllowed(filePath, ctx, roots)) {
    return { behavior: 'allow' }
  }

  // 1.7. Safety checks (protected files/dirs, suspicious patterns, network paths).
  // MUST come before acceptEdits and allow rules: no allow skips a safety
  // prompt. A safety hit on ANY representation wins. Under bypassPermissions
  // a protected name or folder and an outside-project write are not asked.
  // classifierApprovable: sensitive-file paths (.git/.velloc/shell
  // configs) are `true` — a future auto-mode classifier MAY approve them;
  // suspicious Windows patterns are `false` — always a hard prompt.
  const safetyReason = checkWriteSafetyAnyPath(filePath, forms, pathsToCheck, ctx)
  if ((!safetyReason || safetyReason === 'outside-workspace') && forms.kind === 'resolved' && escapesThroughLink(forms, ctx)) {
    const fileIsLink = await lastSegmentIsLink(forms, ctx.fs, memo)
    return {
      behavior: 'ask',
      message: fileIsLink
        ? `${toolName} a file that is a link leading outside the workspace (${filePath} → ${forms.resolved})`
        : `${toolName} a file below a link leading outside the workspace (${filePath} → ${forms.resolved})`,
      // Security: a safety ask, so bypassPermissions still asks (F-13).
      verdictReason: { type: 'safetyCheck', reason: 'outside-workspace', classifierApprovable: true },
    }
  }
  if (safetyReason) {
    return {
      behavior: 'ask',
      message: `${toolName} a protected path (${filePath})`,
      // safetyCheck is bypass-immune: the mode transforms in
      // toolExecution must NOT let bypassPermissions skip this prompt. The
      // specific `reason` ('sensitive-path'/'outside-workspace'/'suspicious-path')
      // is surfaced so the UI banner can offer the right affordance (e.g.
      // "Allow this folder" for outside-workspace).
      verdictReason: {
        type: 'safetyCheck',
        reason: safetyReason,
        classifierApprovable: safetyReason !== 'suspicious-path',
      },
    }
  }

  // 3. acceptEdits + working dir → allow. The original path under a literal
  //    root and the resolved path under a resolved root (a link escaping the
  //    workspace is not auto-allowed).
  if (ctx.mode === 'acceptEdits' && isInWorkingDir(forms.lexical, ctx, forms)) {
    return { behavior: 'allow' }
  }

  // 4. Allow rule — explicit grant. An allow on ANY representation grants.
  const allowMatch = matchAnyPath(ctx.allowRuleBook, ctx.ruleLists?.allow, toolName, pathsToCheck, roots)
  if (allowMatch) {
    return {
      behavior: 'allow',
      verdictReason: { type: 'rule', rule: allowMatch.ruleString, source: allowMatch.source as any },
    }
  }

  // 5. Default: ask, inside the working dir too (F-13).
  return {
    behavior: 'ask',
    message: `Permission required to write ${filePath}.`,
    // workingDir ask is bypassable (unlike safetyCheck) — bypassPermissions
    // short-circuits this in toolExecution.
    verdictReason: { type: 'workingDir' },
  }
}

// ---------------------------------------------------------------------------
// vetFileRead
// ---------------------------------------------------------------------------

/**
 * Contract: read pipeline, in order: network or suspicious path → ask;
 * deny rule → deny; ask rule → ask; write allow, working dir, internal path,
 * read allow → allow; else ask with a `workingDir` reason (F-13). Glob and
 * Grep are checked at the path they search (`fileToolTarget`); one that
 * cannot be told asks.
 */
export async function vetFileRead(
  toolName: string,
  input: Record<string, unknown>,
  ctx: FilePermissionContext,
): Promise<ToolPermissionResult> {
  // 0a. Security: a file search reads below its pattern's fixed folder, which
  //     the read fence checks too: on the path as named, then links resolved,
  //     unless it is a network path (F-13).
  if (toolName === FIND_FILES_TOOL_ID && fenceIsOn('read', ctx)) {
    const base = searchPatternBase(input, ctx.cwd)
    if (base) {
      const outside =
        (await outsideFence({ kind: 'lexicalOnly', lexical: base }, 'read', ctx)) ||
        (!/^[\\/]{2}/.test(base) &&
          (await outsideFence(await resolvePathForms(base, ctx.fs, newResolutionMemo()), 'read', ctx, newResolutionMemo())))
      if (outside) return { behavior: 'deny', message: fenceDenialMessage(toolName, 'read', String(input.pattern)) }
    }
  }

  const filePath = fileToolTarget(toolName, input, ctx.cwd)
  if (!filePath) {
    return {
      behavior: 'ask',
      message: `Permission required to use ${toolName}: the path it searches cannot be told.`,
      verdictReason: { type: 'workingDir' },
    }
  }

  const roots: RuleRoots = {
    homeDir: ctx.homeDir,
    projectRoot: ctx.projectRoot,
    cwd: ctx.cwd,
  }

  // 0. Security: the read fence, on the path as named, before anything
  //    resolves it (a UNC path would reach the network) (F-13).
  if (await outsideFence({ kind: 'lexicalOnly', lexical: resolveRuntimePath(ctx.cwd, filePath) }, 'read', ctx)) {
    return { behavior: 'deny', message: fenceDenialMessage(toolName, 'read', filePath) }
  }

  // 1. Network path.
  if (isNetworkPath(filePath)) {
    return {
      behavior: 'ask',
      message: `Permission required to read ${filePath} (UNC path).`,
      verdictReason: { type: 'safetyCheck' },
    }
  }

  // 2. Suspicious Windows path patterns.
  if (hasSuspiciousShape(filePath, hostIsWindowsLike())) {
    return {
      behavior: 'ask',
      message: `Permission required to read ${filePath} (suspicious path pattern).`,
      verdictReason: { type: 'safetyCheck' },
    }
  }

  // The original path and its link-resolved form; an unresolvable read is
  // judged on the original path alone.
  const { forms, pathsToCheck, memo } = await formsForVet(resolveRuntimePath(ctx.cwd, filePath), ctx)

  // 3. Read deny rule. A deny on ANY representation wins.
  const denyMatch = matchAnyPath(ctx.denyRuleBook, ctx.ruleLists?.deny, toolName, pathsToCheck, roots)
  if (denyMatch) {
    return {
      behavior: 'deny',
      message: `Permission to read ${filePath} has been denied by rule "${denyMatch.ruleString}".`,
      verdictReason: { type: 'rule', rule: denyMatch.ruleString, source: denyMatch.source as any },
    }
  }

  // 3.5. Security: the read fence on every form, links resolved (F-13).
  if (await outsideFence(forms, 'read', ctx, memo)) {
    return { behavior: 'deny', message: fenceDenialMessage(toolName, 'read', filePath) }
  }

  // 4. Read ask rule. An ask on ANY representation wins.
  const askMatch = matchAnyPath(ctx.askRuleBook, ctx.ruleLists?.ask, toolName, pathsToCheck, roots)
  if (askMatch) {
    return {
      behavior: 'ask',
      message: `Permission required to read ${filePath} (rule "${askMatch.ruleString}").`,
      verdictReason: { type: 'rule', rule: askMatch.ruleString, source: askMatch.source as any },
    }
  }

  // 5. Edit-implies-read: if a write allow rule covers this path, read is allowed.
  const editAllowMatch = matchAnyPath(ctx.allowRuleBook, ctx.ruleLists?.allow, EDIT_TOOL_ID, pathsToCheck, roots)
  if (editAllowMatch) {
    return {
      behavior: 'allow',
      verdictReason: { type: 'rule', rule: editAllowMatch.ruleString, source: editAllowMatch.source as any },
    }
  }

  // 6. Working dir → allow (reads in working dir always allowed). Both forms
  //    inside, as for writes (a link escaping the workspace is not auto-allowed).
  if (isInWorkingDir(forms.lexical, ctx, forms)) {
    return { behavior: 'allow' }
  }

  // 7. Internal readable path (plan file, memory, project storage, teams,
  //    skills — see isReadableInternalPath). Requires ALL
  //    representations internal.
  if (pathsToCheck.every(p => isReadableInternalPath(p, ctx))) {
    return { behavior: 'allow' }
  }

  // 8. Read allow rule. An allow on ANY representation grants.
  const allowMatch = matchAnyPath(ctx.allowRuleBook, ctx.ruleLists?.allow, toolName, pathsToCheck, roots)
  if (allowMatch) {
    return {
      behavior: 'allow',
      verdictReason: { type: 'rule', rule: allowMatch.ruleString, source: allowMatch.source as any },
    }
  }

  // 9. Default: ask (F-13).
  return {
    behavior: 'ask',
    message: `Permission required to read ${filePath}.`,
    verdictReason: { type: 'workingDir' },
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Whether the file `filePath` names is one the write safety check guards wherever it lies. */
function hasSensitiveFileName(filePath: string): boolean {
  const basename = filePath.split(/[/\\]+/).filter(Boolean).pop() ?? ''
  return checkWriteSafety(`/${basename}`, { cwd: '/' }) !== null
}

/**
 * Write-safety verdict for one representation of the target: the protected
 * names and suspicious shapes of `sensitivePaths.ts`, with this pipeline's
 * runtime-directory carve-out (5-6-6). The workspace boundary is
 * `isOutsideBoundProject`.
 */
function checkWriteSafety(
  filePath: string,
  ctx: FilePermissionContext,
): 'sensitive-path' | 'suspicious-path' | null {
  return sensitivePathVerdict(filePath, resolveRuntimePath(ctx.cwd, filePath), {
    windowsHost: hostIsWindowsLike(),
    isOpenRuntimeChild: (next, resolved) =>
      next === 'shared-workspace' || isWorkingStateSegment(next, resolved, ctx),
  })
}

/** Security: whether a write to `filePath` meets the write safety check
 *  (sensitive file or directory, suspicious Windows path), as a file tool's would. */
export function isSensitiveWriteTarget(filePath: string, ctx: FilePermissionContext): boolean {
  return checkWriteSafety(filePath, ctx) !== null
}

/**
 * Security: a link escape. The path as named lies inside a working directory
 * while its resolved form lies under no resolved root and in no internal
 * writable directory (F-13).
 */
function escapesThroughLink(forms: PathForms, ctx: FilePermissionContext): boolean {
  if (forms.kind !== 'resolved') return false
  const roots = workingRootForms(ctx)
  if (!roots.literal.some(root => liesUnderRoot(forms.lexical, root, ctx.cwd))) return false
  if (roots.resolved.some(root => liesUnderRoot(forms.resolved, root, ctx.cwd))) return false
  return !isInternalWritePath(forms.resolved, ctx)
}

/**
 * Workspace boundary (bound projects only), judged on both forms together
 * (`isInWorkingDir`). The sandbox is detected by its `shared-workspace` path
 * SEGMENT, as protectedPaths.ts does for its boundary check — a substring
 * would exempt a bound project whose path merely contains the text
 * (`my-shared-workspace-app`).
 */
function isOutsideBoundProject(forms: PathForms, ctx: FilePermissionContext): boolean {
  return (
    !!ctx.projectRoot &&
    !ctx.projectRoot.split(/[/\\]+/).filter(Boolean).includes('shared-workspace') &&
    !isInWorkingDir(forms.lexical, ctx, forms)
  )
}

/**
 * Generate permission suggestions for an ask result. Returns a list of suggested actions the user can take
 * to avoid re-prompting: switch to acceptEdits mode, or add the directory to
 * additionalWorkingDirectories.
 *
 * Only suggests `setMode:acceptEdits` from `default`/`plan` mode (never from
 * `auto`/`bypassPermissions` — would be a downgrade).
 */
export function proposeAllowRules(
  filePath: string,
  op: 'read' | 'write',
  ctx: FilePermissionContext,
): Array<{ type: 'setMode'; mode: string } | { type: 'addDirectories'; directories: string[] }> {
  const suggestions: Array<{ type: 'setMode'; mode: string } | { type: 'addDirectories'; directories: string[] }> = []
  const isOutsideWorkingDir = !isInWorkingDir(filePath, ctx)

  // Suggest acceptEdits only from default/plan (avoid downgrading auto/bypass).
  const shouldSuggestAcceptEdits = ctx.mode === 'default' || ctx.mode === 'plan'

  if (op === 'read' && isOutsideWorkingDir) {
    // Read outside working dir: suggest adding the parent directory.
    const dir = dirnameRuntimePath(resolveRuntimePath(ctx.cwd, filePath)).replace(/\\/g, '/')
    suggestions.push({ type: 'addDirectories', directories: [dir] })
  } else if (op === 'write') {
    // Write: suggest acceptEdits (if eligible) + addDirectories (if outside).
    if (shouldSuggestAcceptEdits) {
      suggestions.push({ type: 'setMode', mode: 'acceptEdits' })
    }
    if (isOutsideWorkingDir) {
      const dir = dirnameRuntimePath(resolveRuntimePath(ctx.cwd, filePath)).replace(/\\/g, '/')
      suggestions.push({ type: 'addDirectories', directories: [dir] })
    }
  } else if (op === 'read' && !isOutsideWorkingDir) {
    // Read inside working dir: suggest acceptEdits only (if eligible).
    if (shouldSuggestAcceptEdits) {
      suggestions.push({ type: 'setMode', mode: 'acceptEdits' })
    }
  }

  return suggestions
}

/**
 * The dialog suggestions for a file tool's ask: those of `proposeAllowRules`,
 * with the switch to acceptEdits kept only where it settles the ask, a write
 * the default asks for inside the working directories (not a safety, rule or
 * outside ask, and no read).
 */
export function fileAskSuggestions(
  filePath: string,
  op: 'read' | 'write',
  verdictReasonType: string | undefined,
  ctx: FilePermissionContext,
): ReturnType<typeof proposeAllowRules> {
  const all = proposeAllowRules(filePath, op, ctx)
  const settles = op === 'write' && verdictReasonType === 'workingDir' && all.every(s => s.type !== 'addDirectories')
  return settles ? all : all.filter(s => s.type !== 'setMode')
}
