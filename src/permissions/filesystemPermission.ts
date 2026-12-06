/**
 * File-tool permission pipelines (`vetFileRead`, `vetFileWrite`); the step
 * order decides which signal wins. Reads are not boundary-gated (an unmatched
 * read allows); only skills dirs get the session skill-scope allow; shell
 * tools are gated host-side by SafeCommandPolicy, not here.
 */

import type { ToolPermissionResult } from '../toolkit/permissionVerdict'
import {
  EDIT_TOOL_ID,
  READ_TOOL_ID,
  WRITE_TOOL_ID,
} from '../prompting/fileToolNames'
import { dirnameRuntimePath, resolveRuntimePath } from '../utils/runtimePaths'
import { extractFilePath, pathMatchesRuleWithRoot } from './filePathRuleMatching'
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
  type PathForms,
  type ResolutionMemo,
  type RootForms,
} from './pathContainment'

const NOTEBOOK_TOOL_ID = 'NotebookEdit'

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
  extraWorkspaceRoots?: Map<string, unknown>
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
  /**
   * Filesystem operations for link resolution. With `realpath`, both the
   * original and the link-resolved path are checked.
   */
  fs?: RuntimeFs
  /** The working directories in both forms; filled by the first check that resolves. */
  resolvedRoots?: RootForms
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
 * Sources are checked in precedence order so the most authoritative source is
 * attributed. Returns undefined when no source has a matching rule.
 */
const RULE_SOURCE_PRECEDENCE: readonly string[] = [
  'userSettings',
  'projectSettings',
  'localSettings',
  'flagSettings',
  'policySettings',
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
  const idx = segments.indexOf('.velloc')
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
  const idx = segments.indexOf('.velloc')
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
 * Whether a path is an internal write path (plan/memory/scratchpad/task-workspace/
 * .velloc-internal-state). Used with `.every()` for symlink-aware carve-outs.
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

/**
 * Check write safety against ANY of the given path representations. Returns the
 * first safety reason found (a hit on any representation wins), then the
 * workspace boundary.
 */
function checkWriteSafetyAnyPath(
  toolName: string,
  forms: PathForms,
  paths: string[],
  ctx: FilePermissionContext,
): 'sensitive-path' | 'outside-workspace' | 'suspicious-path' | null {
  for (const p of paths) {
    const reason = checkWriteSafety(toolName, p, ctx)
    if (reason) return reason
  }
  return isOutsideBoundProject(forms, ctx) ? 'outside-workspace' : null
}

// ---------------------------------------------------------------------------
// vetFileWrite
// ---------------------------------------------------------------------------

/**
 * Contract: write pipeline, in order: deny rule → deny; internal carve-out
 * and session `.velloc/skills/**` → allow; safety → ask; ask rule → ask;
 * acceptEdits in the working dir → allow; allow rule → allow; else allow
 * inside the working dir, ask outside. With `ctx.fs.realpath`, links are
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

  // 1.5. Internal carve-out: plan file + memory dir + scratchpad + per-task
  // workspace + .velloc internal-state subdirs are always writable. MUST come
  // before the dangerous-dir check (`.velloc` is a dangerous dir, but
  // plans/memory/sessions/worktrees/projects live under it). Requires ALL
  // representations to be internal (a symlink escaping to a non-internal path
  // is not carved out). The subdir list mirrors VELLOC_INTERNAL_STATE_DIRS.
  if (pathsToCheck.every(p => isInternalWritePath(p, ctx))) {
    return { behavior: 'allow' }
  }

  // 1.6. Session-scoped `.velloc/skills/{name}/**` allow rule bypass. Lets a narrow session rule grant skill edits without exposing all of
  // `.velloc/`. Only session-source rules count (a user/project rule shouldn't
  // silently bypass the safety check). Runs BEFORE the safety check.
  if (isSessionSkillScopeAllowed(filePath, ctx, roots)) {
    return { behavior: 'allow' }
  }

  // 1.7. Safety checks (dangerous files/dirs, suspicious Windows patterns).
  // MUST come before ask rules and acceptEdits: no mode or rule may skip a
  // safety prompt. A safety hit on ANY representation wins.
  // classifierApprovable: sensitive-file paths (.git/.velloc/shell
  // configs) are `true` — a future auto-mode classifier MAY approve them;
  // suspicious Windows patterns are `false` — always a hard prompt.
  const safetyReason = checkWriteSafetyAnyPath(toolName, forms, pathsToCheck, ctx)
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

  // 2. Ask rule — explicit ask rules take precedence over allow rules.
  // An ask on ANY representation wins. This ensures that if a user has both
  // `ask: ['Write(/tmp/**)']` and `allow: ['Write']`, the ask rule still prompts.
  const askMatch = matchAnyPath(ctx.askRuleBook, ctx.ruleLists?.ask, toolName, pathsToCheck, roots)
  if (askMatch) {
    return {
      behavior: 'ask',
      message: `Permission required to write ${filePath} (rule "${askMatch.ruleString}").`,
      verdictReason: { type: 'rule', rule: askMatch.ruleString, source: askMatch.source as any },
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

  // 5. Default. Writes INSIDE the working dir are allowed without a prompt;
  //    only writes outside it prompt. Both forms inside, as in step 3 (link
  //    escape → prompt).
  if (isInWorkingDir(forms.lexical, ctx, forms)) {
    return { behavior: 'allow' }
  }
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
 * Contract: read pipeline, in order: UNC or suspicious Windows path → ask;
 * deny rule → deny; ask rule → ask; write allow, working dir, internal path,
 * read allow → allow; else allow (reads are not gated).
 */
export async function vetFileRead(
  toolName: string,
  input: Record<string, unknown>,
  ctx: FilePermissionContext,
): Promise<ToolPermissionResult> {
  const filePath = extractFilePath(input)
  if (!filePath) {
    // No path to check — allow (Glob/Grep with no explicit path).
    return { behavior: 'allow' }
  }

  const roots: RuleRoots = {
    homeDir: ctx.homeDir,
    projectRoot: ctx.projectRoot,
    cwd: ctx.cwd,
  }

  // 1. UNC path defense-in-depth.
  if (filePath.startsWith('\\\\') || filePath.startsWith('//')) {
    return {
      behavior: 'ask',
      message: `Permission required to read ${filePath} (UNC path).`,
      verdictReason: { type: 'safetyCheck' },
    }
  }

  // 2. Suspicious Windows path patterns.
  if (hasSuspiciousReadPattern(filePath)) {
    return {
      behavior: 'ask',
      message: `Permission required to read ${filePath} (suspicious path pattern).`,
      verdictReason: { type: 'safetyCheck' },
    }
  }

  // The original path and its link-resolved form; an unresolvable read is
  // judged on the original path alone.
  const { forms, pathsToCheck } = await formsForVet(resolveRuntimePath(ctx.cwd, filePath), ctx)

  // 3. Read deny rule. A deny on ANY representation wins.
  const denyMatch = matchAnyPath(ctx.denyRuleBook, ctx.ruleLists?.deny, toolName, pathsToCheck, roots)
  if (denyMatch) {
    return {
      behavior: 'deny',
      message: `Permission to read ${filePath} has been denied by rule "${denyMatch.ruleString}".`,
      verdictReason: { type: 'rule', rule: denyMatch.ruleString, source: denyMatch.source as any },
    }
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

  // 9. Default → allow. Reads outside the working dir are not gated: in the
  //    sandbox model the agent legitimately reads beyond it.
  return { behavior: 'allow' }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Write-safety check — delegates to the existing `checkFilePathSafety` logic
 * (dangerous files/dirs, suspicious Windows patterns; the workspace boundary is `isOutsideBoundProject`).
 * Inlined here to avoid a circular import; mirrors the same checks.
 */
function checkWriteSafety(
  toolName: string,
  filePath: string,
  ctx: FilePermissionContext,
): 'sensitive-path' | 'suspicious-path' | null {
  const resolved = resolveRuntimePath(ctx.cwd, filePath)

  // Suspicious Windows patterns.
  if (hasSuspiciousReadPattern(filePath) || hasSuspiciousReadPattern(resolved)) {
    return 'suspicious-path'
  }

  // Dangerous directories (case-insensitive).
  const segments = resolved.split(/[/\\]+/).filter(Boolean)
  const DANGEROUS_DIRS = ['.git', '.vscode', '.idea', '.claude', '.velloc']
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i].toLowerCase()
    if (!DANGEROUS_DIRS.includes(seg)) continue
    if (seg === '.velloc') {
      const next = (segments[i + 1] ?? '').toLowerCase()
      if (next === 'shared-workspace' || isWorkingStateSegment(next, resolved, ctx)) continue
    }
    return 'sensitive-path'
  }

  // Dangerous files (basename).
  const DANGEROUS_FILES = [
    '.gitconfig', '.gitmodules', '.bashrc', '.bash_profile',
    '.zshrc', '.zprofile', '.profile', '.ripgreprc', '.mcp.json', '.claude.json',
  ]
  const basename = (segments[segments.length - 1] ?? '').toLowerCase()
  if (DANGEROUS_FILES.includes(basename)) return 'sensitive-path'

  // Settings files under .velloc.
  if (
    (basename === 'settings.json' || basename === 'settings.local.json') &&
    segments.some(s => s.toLowerCase() === '.velloc')
  ) {
    return 'sensitive-path'
  }

  return null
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

/** Whether the host interprets Windows path syntax (same UA test as
 *  filesystemSafety.ts, inlined for the same circular-import reason). */
function isWindowsLikePlatform(): boolean {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent ?? '' : ''
  return /Windows|Win32|Win64|WOW64|WSL/i.test(ua)
}

/** Suspicious Windows path patterns (subset relevant to reads). */
function hasSuspiciousReadPattern(path: string): boolean {
  // NTFS Alternate Data Streams — a colon past the drive-letter position. Only
  // Windows/WSL read colon syntax in the kernel, so it is gated on the platform
  // (mirrors hasSuspiciousWindowsPathPattern in filesystemSafety.ts).
  if (isWindowsLikePlatform() && path.indexOf(':', 2) !== -1) return true
  if (/~\d/.test(path)) return true
  if (path.startsWith('\\\\?\\') || path.startsWith('\\\\.\\') ||
      path.startsWith('//?/') || path.startsWith('//./')) return true
  if (/[.\s]+$/.test(path)) return true
  if (/\.(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(path)) return true
  if (/(^|[/\\])\.{3,}([/\\]|$)/.test(path)) return true
  return false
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
