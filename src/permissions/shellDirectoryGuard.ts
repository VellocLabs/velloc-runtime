/**
 * Security: the shell path check (F-13). A Bash or PowerShell call is denied
 * when a path it reads, creates or changes is covered by a Read or Edit deny
 * rule, in every mode. A call the engine allowed asks instead when it removes a
 * root or the home directory (in every mode), runs a nested command line,
 * names a path only known at run time, changes directory and then writes, or
 * reaches outside the allowed paths (links resolved: a path whose link leads
 * out of the working directories is outside, and a write whose links cannot
 * be resolved is outside). Bypass mode allows every ask but the
 * removal; an explicit allow rule for the command stands in for them too, but
 * only an exact one for a nested line, and on a line allowed one command at a
 * time only for the commands a rule covers. An ask the shell's own default
 * made (shellDefaultVerdict.ts) carries what the check found, the folder it
 * may add and, when that alone would settle the line, the switch to
 * acceptEdits. A pure `cd` that ends outside the
 * working directories is set back to the session's starting directory. With
 * a fence on, a path it keeps out is denied and what cannot be checked
 * against it asks in every mode; a write into the managed settings folder is
 * denied (F-13).
 */
import type { NativeHookRegistration } from '../toolkit/nativeHooks'
import {
  NATIVE_EVENTS,
  type ShellCwdEvent,
  type ShellCwdOutcome,
  type ToolPermissionEvent,
} from '../toolkit/nativeHookEvents'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import type { PermissionAskCause } from '../runtime/RuntimeTypes'
import {
  buildFilePermissionContext,
  type ToolPermissionVerdict,
  type ToolUseConfirmMetadata,
} from '../toolkit/run/toolPermissionGate'
import { PWSH_TOOL_ID } from '../toolkit/builtin/host/shellArgs'
import { getLiveCwd } from '../toolkit/builtin/glic/bashCwdInterceptor'
import { dirnameRuntimePath, resolveRuntimePath } from '../utils/runtimePaths'
import { nativizeForHost } from '../utils/hostPathForm'
import { SHELL_TOOL_ID } from '../prompting/processToolNames'
import { EDIT_TOOL_ID, READ_TOOL_ID } from '../prompting/fileToolNames'
import type { ToolPermissionResult } from '../toolkit/permissionVerdict'
import {
  fenceIsOn,
  isInWorkingDirResolved,
  isInternalWritePath,
  isManagedSettingsPath,
  isReadableInternalPath,
  isSensitiveWriteTarget,
  matchingPathRule,
  normPath,
  outsideFence,
  type FilePermissionContext,
} from './filesystemPermission'
import { REPOSITORY_CONFIG_REASON, shellDefaultVerdict } from './shellDefaultVerdict'
import { compileCommandPattern } from './commandPattern'
import { gitFindsOnlyDotGit, newProbeMemo, type ProbeMemo } from './gitRepositoryProbe'
import { newResolutionMemo, resolvePathForms, type ResolutionMemo } from './pathContainment'
import { resolvePatternRoot } from './filePathRuleMatching'
import { suggestAllowRule } from './ruleEngine'
import { parseRuleText } from './ruleText'
import { lineWithoutCoveredCommands, ruleCoversLine } from './shellSegments'
import { readShellLine, type ShellDialect, type ShellLineReading, type ShellReach } from './shellPathReach'

export const SHELL_DIRECTORY_MODULE = 'shellDirectory'

const DIALECT_OF: Readonly<Record<string, ShellDialect>> = {
  [SHELL_TOOL_ID]: 'bash',
  [PWSH_TOOL_ID]: 'powershell',
}

const VERB = { read: 'reads', create: 'creates', change: 'changes' } as const

/** The paths a rule is matched against: a walked directory also stands for
 *  what is inside it, and a read pattern for the files it may name. */
function ruleProbes(reach: ShellReach): string[] {
  const path = reach.path!
  const probes = [path]
  if (reach.walks) {
    const sep = path.includes('\\') ? '\\' : '/'
    probes.push(`${path.replace(/[\\/]+$/, '')}${sep}\u0000`)
  }
  if (reach.pattern) probes.push(reach.pattern)
  return probes
}

/** The deny rules of both lists, as rule text. */
function denyRules(ctx: FilePermissionContext): string[] {
  return [...(ctx.ruleLists?.deny ?? []), ...Object.values(ctx.denyRuleBook ?? {}).flat()]
}

/** The first deny rule of `toolName` whose path lies inside `dir`, so walking
 *  `dir`'s tree would reach what it denies. A rootless rule naming files
 *  anywhere (`.env`, `**\/*.pem`) may match inside any tree. */
function denyRuleInside(dir: string, toolName: string, ctx: FilePermissionContext): string | undefined {
  const base = normPath(dir)
  const rules = denyRules(ctx)
  for (const rule of rules) {
    const spec = parseRuleText(rule)
    if (spec.toolName !== toolName || spec.ruleContent === undefined) continue
    let content = spec.ruleContent.trim()
    const root = resolvePatternRoot(content, ctx)
    if (/^[A-Za-z]:[\\/]/.test(content)) {
      // an absolute Windows path is its own root
    } else if (root !== null) {
      content = `${root}/${content.replace(/^(?:\/\/|~\/|~$|\/)/, '')}`
    } else {
      const relative = content.replace(/^\.\//, '')
      if (!ctx.projectRoot || /^[*?]/.test(relative) || !/[\\/]/.test(relative)) return rule
      content = `${ctx.projectRoot}/${relative}`
    }
    const fixed = normPath(content.split(/[*?]/)[0]!.replace(/[^\\/]*$/, ''))
    if (fixed === base || fixed.startsWith(`${base}/`) || base === '' ) return rule
  }
  return undefined
}

function ruleToolOf(reach: ShellReach): string {
  return reach.op === 'read' ? READ_TOOL_ID : EDIT_TOOL_ID
}

/** Containment resolves links (`isInWorkingDirResolved`); `memo` spans one guard call. */
async function isReadAllowed(reach: ShellReach, ctx: FilePermissionContext, memo: ResolutionMemo): Promise<boolean> {
  const path = reach.path!
  return (
    (await isInWorkingDirResolved(resolveRuntimePath(ctx.cwd, path), ctx, memo, 'read')) ||
    isReadableInternalPath(path, ctx) ||
    matchingPathRule('allow', READ_TOOL_ID, ruleProbes(reach), ctx) !== undefined
  )
}

async function isAllowed(reach: ShellReach, ctx: FilePermissionContext, memo: ResolutionMemo): Promise<boolean> {
  if (reach.path === null || reach.foreign) return false
  if (reach.op === 'read') return isReadAllowed(reach, ctx, memo)
  return (
    (await isInWorkingDirResolved(resolveRuntimePath(ctx.cwd, reach.path), ctx, memo, 'write')) ||
    isInternalWritePath(reach.path, ctx)
  )
}

async function everyAllowed(reaches: readonly ShellReach[], ctx: FilePermissionContext, memo: ResolutionMemo): Promise<boolean> {
  for (const reach of reaches) {
    if (!(await isAllowed(reach, ctx, memo))) return false
  }
  return true
}

async function notAllowed(reaches: readonly ShellReach[], ctx: FilePermissionContext, memo: ResolutionMemo): Promise<ShellReach[]> {
  const outside: ShellReach[] = []
  for (const reach of reaches) {
    if (!(await isAllowed(reach, ctx, memo))) outside.push(reach)
  }
  return outside
}

function hasReadDenyRule(ctx: FilePermissionContext): boolean {
  return denyRules(ctx).some(rule => parseRuleText(rule).toolName === READ_TOOL_ID)
}

const isRoot = (path: string) => path === '/' || /^[A-Za-z]:\\?$/.test(path)

type Assessment = {
  nested: string[]
  unknown: string[]
  outside: ShellReach[]
  writesAfterChange: boolean
  relativeReadAfterChange: boolean
}

async function assess(reading: ShellLineReading, ctx: FilePermissionContext, memo: ResolutionMemo): Promise<Assessment> {
  const leadingIsPlain =
    reading.leadingChange !== undefined &&
    (await isReadAllowed({ word: '', path: reading.leadingChange, foreign: false, op: 'read', walks: true }, ctx, memo))
  // A rest that may run without the change must keep its writes inside from the starting directory too.
  const writesStayInside =
    leadingIsPlain && (await everyAllowed((reading.withoutChange ?? []).filter(r => r.op !== 'read'), ctx, memo))
  const readsFollowChange = leadingIsPlain && reading.withoutChange === undefined
  const every = [...reading.reach, ...(reading.withoutChange ?? [])]
  const known = every.filter(r => r.path !== null)
  return {
    nested: [...new Set(reading.nested)],
    unknown: [...new Set(every.filter(r => r.path === null).map(r => r.word))],
    outside: await notAllowed(known, ctx, memo),
    writesAfterChange: !writesStayInside && reading.changes > 0 && reading.reach.some(r => r.op !== 'read'),
    relativeReadAfterChange:
      !readsFollowChange && reading.reach.some(r => r.afterChange && r.op === 'read') && hasReadDenyRule(ctx),
  }
}

/** What the ask offers: the folder to add as a working directory when the
 *  line writes outside, else the folder it may read, never a root. */
function folderOffer(outside: ShellReach[]): Pick<ToolUseConfirmMetadata, 'reason' | 'directory' | 'suggestions'> {
  const folders = [
    ...new Set(
      outside
        .filter(r => !r.foreign)
        .map(r => (r.walks ? r.path! : dirnameRuntimePath(r.path!)))
        .filter(folder => !isRoot(folder)),
    ),
  ]
  if (folders.length === 0) return {}
  if (outside.some(r => r.op !== 'read')) {
    return {
      reason: 'outside-workspace',
      directory: folders[0],
      suggestions: [{ type: 'addDirectories', directories: folders }],
    }
  }
  return { reason: 'outside-read', directory: folders[0] }
}

function isExactCommandRule(rule: string): boolean {
  const content = parseRuleText(rule).ruleContent
  return content !== undefined && compileCommandPattern(content).kind === 'literal'
}

type RuleOffer = Pick<ToolUseConfirmMetadata, 'suggestedRule' | 'suggestedRules' | 'allowRulesOffered'>

/** No rule of any kind to keep: none settles the ask, or only the exact line would, and an exact line is not run again. */
const NO_RULE_OFFER: RuleOffer = { allowRulesOffered: false }

function offerOfRules(rules: readonly string[]): RuleOffer {
  return { suggestedRule: rules[0], ...(rules.length > 1 ? { suggestedRules: [...rules] } : {}) }
}

/**
 * What "Always allow" offers on an ask the path findings made or joined:
 * `offered` when, saved beside the allow rules already kept, those rules let
 * the line pass this check; else no rule. A nested line passes only on an
 * exact rule, so it is offered none (F-13).
 */
async function settlingOffer(
  toolName: string,
  command: string,
  cwdArg: unknown,
  offered: readonly string[],
  found: Assessment,
  ctx: FilePermissionContext,
  callContext: ToolCallContext,
): Promise<RuleOffer> {
  if (found.nested.length === 0 && offered.length > 0) {
    if (offered.some(rule => ruleCoversLine(rule, command, toolName))) return offerOfRules(offered)
    const rest = lineWithoutCoveredCommands(toolName, command, [...keptAllowRules(callContext), ...offered])
    const after = await assess(readCallLine(rest, DIALECT_OF[toolName]!, callContext, cwdArg), ctx, newResolutionMemo())
    if (findingParts(after).length === 0) return offerOfRules(offered)
  }
  return {}
}

function keptAllowRules(callContext: ToolCallContext): string[] {
  const ruleSet = callContext.readAppState().permissionRules
  return [...(ruleSet.ruleLists?.allow ?? []), ...Object.values(ruleSet.allowRuleBook ?? {}).flatMap(rules => rules ?? [])]
}

function askVerdict(
  toolName: string,
  input: Record<string, unknown>,
  parts: string[],
  offer: Pick<ToolUseConfirmMetadata, 'reason' | 'directory' | 'suggestions'>,
  safety: boolean,
  callContext: ToolCallContext,
  rules: RuleOffer,
  causes: PermissionAskCause[] = [],
): ToolPermissionVerdict {
  const message = `${toolName} ${parts.join('; and ')}.`
  const { summary } = suggestAllowRule(toolName, input)
  return {
    decision: 'ask',
    requestedInput: input,
    message,
    metadata: { ...rules, summary, ...offer, ...(causes.length > 0 ? { causes } : {}) },
    safety,
    resume: { stage: 'hook', ruleSet: callContext.readAppState().permissionRules },
    reason: message,
  }
}

/** How `command` reads from where the call runs. */
export function readCallLine(
  command: string,
  dialect: ShellDialect,
  callContext: ToolCallContext,
  cwdArg?: unknown,
): ShellLineReading {
  const hostCwd = callContext.options.cwd
  const sessionCwd = getLiveCwd(callContext)
  return readShellLine(command, dialect, {
    cwd:
      typeof cwdArg === 'string' && cwdArg.length > 0
        ? resolveRuntimePath(sessionCwd, nativizeForHost(cwdArg, hostCwd))
        : sessionCwd,
    hostCwd,
    homeDir: callContext.options.homeDir,
  })
}

/**
 * Security: what the fences and the managed settings folder make of a line
 * (F-13). `deny`: a known path a fence keeps out, or a write into the managed
 * folder. `ask`: with a fence on, the parts of a safety ask for what cannot be
 * checked against it (a nested line, a path known only at run time or in
 * another shell's form, a write after a directory change); neither bypass nor
 * an allow rule skips it. Null: nothing to add.
 */
async function fenceOnLine(
  toolName: string,
  reading: ShellLineReading,
  ctx: FilePermissionContext,
  memo: ResolutionMemo,
): Promise<{ deny: string } | { ask: string[]; causes: PermissionAskCause[]; writesOnly: boolean } | null> {
  const every = [...reading.reach, ...(reading.withoutChange ?? [])]
  for (const reach of every) {
    if (reach.path === null || reach.foreign) continue
    const op = reach.op === 'read' ? 'read' : 'write'
    const target = resolveRuntimePath(ctx.cwd, reach.path)
    if (op === 'write' && isManagedSettingsPath(target, ctx)) {
      return { deny: `${toolName} ${VERB[reach.op]} ${reach.path}, which is in the managed settings folder.` }
    }
    if (!fenceIsOn(op, ctx)) continue
    if (await outsideFence(await resolvePathForms(target, ctx.fs, memo), op, ctx, memo)) {
      return {
        deny: `${toolName} ${VERB[reach.op]} ${reach.path}, which is outside the working directories settings confine it to.`,
      }
    }
  }
  if (!fenceIsOn('read', ctx) && !fenceIsOn('write', ctx)) return null
  const found = await assess(reading, ctx, memo)
  const parts: string[] = []
  const causes: PermissionAskCause[] = []
  if (found.nested.length > 0) {
    parts.push(`runs a nested command line that is not checked: ${found.nested.join(', ')}`)
    causes.push({ kind: 'nested-line', lines: [...found.nested] })
  }
  const unknown = [...found.unknown, ...new Set(every.filter(r => r.foreign).map(r => r.word))]
  if (unknown.length > 0) {
    parts.push(`names a path that cannot be checked against the working directories: ${unknown.join(', ')}`)
    causes.push({ kind: 'runtime-paths', names: unknown })
  }
  if (found.writesAfterChange && fenceIsOn('write', ctx)) {
    parts.push('changes directory and then writes, so where the writes land cannot be checked')
    causes.push({ kind: 'writes-after-cd' })
  }
  return parts.length > 0 ? { ask: parts, causes, writesOnly: !fenceIsOn('read', ctx) } : null
}

/**
 * The fences for a shell call that does not pass the permission event (a
 * nested `exec` run): the denial or the safety ask's text, else null (F-13).
 */
export async function shellFenceVerdict(
  toolName: string,
  input: Record<string, unknown>,
  callContext: ToolCallContext,
): Promise<{ decision: 'deny' | 'ask'; message: string } | null> {
  const dialect = DIALECT_OF[toolName]
  if (!dialect || typeof input.command !== 'string') return null
  const reading = readCallLine(input.command, dialect, callContext, input.cwd)
  const ctx = buildFilePermissionContext(callContext, callContext.readAppState().permissionRules)
  const fence = await fenceOnLine(toolName, reading, ctx, newResolutionMemo())
  if (!fence) return null
  if ('deny' in fence) return { decision: 'deny', message: fence.deny }
  return { decision: 'ask', message: `${toolName} ${fence.ask.join('; and ')}.` }
}

async function guardShellPaths(
  e: unknown,
  live: unknown,
  next: (e: unknown) => Promise<unknown>,
): Promise<ToolPermissionVerdict> {
  const verdict = (await next(e)) as ToolPermissionVerdict
  const { toolName, resumed } = e as ToolPermissionEvent
  return checkShellPaths(toolName, verdict, live as ToolCallContext, resumed)
}

const nestedPart = (nested: readonly string[]) => `runs a nested command line that is not checked: ${nested.join(', ')}`

/** The parts of an ask the path findings add, in order. */
function findingParts(found: Assessment): string[] {
  const parts: string[] = []
  if (found.nested.length > 0) parts.push(nestedPart(found.nested))
  if (found.outside.length > 0) {
    const paths = [...new Set(found.outside.map(r => r.path!))]
    parts.push(`reaches outside the allowed working directories: ${paths.join(', ')}`)
  }
  if (found.unknown.length > 0) parts.push(`names a path only known at run time: ${found.unknown.join(', ')}`)
  if (found.writesAfterChange) {
    parts.push('changes directory and then writes, so where the writes land cannot be checked')
  }
  if (found.relativeReadAfterChange) {
    parts.push('reads a relative path after changing directory while a Read deny rule applies')
  }
  return parts
}

/** The path findings as the causes the dialog names, in the order of {@link findingParts}. */
function findingCauses(found: Assessment): PermissionAskCause[] {
  const causes: PermissionAskCause[] = []
  if (found.nested.length > 0) causes.push({ kind: 'nested-line', lines: [...found.nested] })
  if (found.outside.length > 0) {
    causes.push({ kind: 'outside-paths', paths: [...new Set(found.outside.map(r => r.path!))] })
  }
  if (found.unknown.length > 0) causes.push({ kind: 'runtime-paths', names: [...found.unknown] })
  if (found.writesAfterChange) causes.push({ kind: 'writes-after-cd' })
  if (found.relativeReadAfterChange) causes.push({ kind: 'relative-read-after-cd' })
  return causes
}

/** The ask the shell's default made, with the path findings and what the
 *  dialog can offer folded in: the folder to add, and the switch to
 *  acceptEdits when that alone would settle the line's commands. */
async function foldFindingsIntoAsk(
  toolName: string,
  verdict: Extract<ToolPermissionVerdict, { decision: 'ask' }>,
  input: Record<string, unknown> & { command: string },
  dialect: ShellDialect,
  found: Assessment,
  mode: string | undefined,
  ctx: FilePermissionContext,
  callContext: ToolCallContext,
): Promise<ToolPermissionVerdict> {
  const parts = findingParts(found)
  const offer = folderOffer(found.outside)
  const suggestions: NonNullable<ToolUseConfirmMetadata['suggestions']> = [...(offer.suggestions ?? [])]
  if ((mode === 'default' || mode === 'plan') && parts.length === 0 && (await acceptEditsSettles(input, dialect, callContext))) {
    suggestions.unshift({ type: 'setMode', mode: 'acceptEdits' })
  }
  if (parts.length === 0 && offer.reason === undefined && suggestions.length === 0) return verdict
  const { suggestedRule, suggestedRules, ...kept } = verdict.metadata ?? {}
  const offered = suggestedRules ?? (suggestedRule ? [suggestedRule] : [])
  const rules =
    parts.length === 0 || kept.allowRulesOffered === false
      ? { ...(suggestedRule ? { suggestedRule } : {}), ...(suggestedRules ? { suggestedRules } : {}) }
      : await settlingOffer(toolName, input.command, input.cwd, offered, found, ctx, callContext)
  const message =
    parts.length === 0 || verdict.message === undefined
      ? verdict.message
      : `${verdict.message.replace(/\.$/, '')}; and ${parts.join('; and ')}.`
  return {
    ...verdict,
    message,
    reason: message,
    metadata: {
      ...kept,
      ...rules,
      ...offer,
      ...(parts.length > 0 ? { causes: [...(kept.causes ?? []), ...findingCauses(found)] } : {}),
      // The git-after-cd reason stays: it is why the dialog offers no rule.
      ...(verdict.metadata?.reason === REPOSITORY_CONFIG_REASON ? { reason: REPOSITORY_CONFIG_REASON } : {}),
      ...(suggestions.length > 0 ? { suggestions } : {}),
    },
  }
}

/**
 * Contract: the shell path check applied to `verdict`, the engine's verdict
 * for a `toolName` call; the verdict unchanged for a tool that is not a shell,
 * a resumed call or a deny. Run by the native hook and by nested calls.
 */
export async function checkShellPaths(
  toolName: string,
  verdict: ToolPermissionVerdict,
  callContext: ToolCallContext,
  resumed = false,
): Promise<ToolPermissionVerdict> {
  const dialect = DIALECT_OF[toolName]
  if (!dialect || resumed || verdict.decision === 'deny') return verdict
  const input = verdict.decision === 'allow' ? verdict.updatedInput : verdict.requestedInput
  if (typeof input.command !== 'string') return verdict
  const reading = readCallLine(input.command, dialect, callContext, input.cwd)

  const ruleSet = callContext.readAppState().permissionRules
  const ctx = buildFilePermissionContext(callContext, ruleSet)
  for (const reach of [...reading.reach, ...(reading.withoutChange ?? [])]) {
    if (reach.path === null) continue
    const ruleTool = ruleToolOf(reach)
    const denied =
      matchingPathRule('deny', ruleTool, ruleProbes(reach), ctx)?.ruleString ??
      (reach.deep && !reach.foreign ? denyRuleInside(reach.path, ruleTool, ctx) : undefined)
    if (!denied) continue
    const message = `${toolName} ${VERB[reach.op]} ${reach.path}, which the rule "${denied}" denies.`
    return { decision: 'deny', message, log: `[tool] ${message}`, reason: message, rule: denied }
  }

  const memo = newResolutionMemo()
  const fence = await fenceOnLine(toolName, reading, ctx, memo)
  if (fence && 'deny' in fence) {
    return { decision: 'deny', message: fence.deny, log: `[tool] ${fence.deny}`, reason: fence.deny }
  }

  const dangerous = [...new Set(reading.reach.filter(r => r.dangerous).map(r => r.word))]
  if (dangerous.length > 0 && !(verdict.decision === 'ask' && verdict.safety)) {
    const part = `removes a filesystem root, a drive root or the home directory: ${dangerous.join(', ')}`
    return askVerdict(toolName, input, [part], {}, true, callContext, NO_RULE_OFFER)
  }
  if (fence && 'ask' in fence && !(verdict.decision === 'ask' && verdict.safety)) {
    const ask = askVerdict(toolName, input, fence.ask, {}, true, callContext, NO_RULE_OFFER)
    // Only the write fence asked over an allow or the tool's own ask: the
    // write guard may stand in for it (F-45 G20). An ask rule's ask is kept.
    const standIn = verdict.decision === 'allow' || verdict.resume.stage === 'self'
    return fence.writesOnly && standIn && ask.decision === 'ask' ? { ...ask, writeFence: true } : ask
  }
  if (verdict.decision === 'ask') {
    if (verdict.safety || verdict.resume.stage !== 'self') return verdict
    const found = await assess(reading, ctx, newResolutionMemo())
    return foldFindingsIntoAsk(toolName, verdict, { ...input, command: input.command }, dialect, found, ruleSet.mode, ctx, callContext)
  }
  if (reading.reach.length === 0 && reading.nested.length === 0) return verdict
  if (verdict.decision !== 'allow') return verdict

  if (ruleSet.mode === 'bypassPermissions') return verdict
  let found = await assess(reading, ctx, memo)
  if (verdict.rule !== undefined) {
    if (found.nested.length > 0 && !isExactCommandRule(verdict.rule)) {
      // The engine names the first rule that matches; a kept exact rule for the line still settles it.
      const command = input.command
      if (keptAllowRules(callContext).some(
          rule => parseRuleText(rule).toolName === toolName && isExactCommandRule(rule) && ruleCoversLine(rule, command, toolName),
        )) {
        return verdict
      }
      return askVerdict(toolName, input, [nestedPart(found.nested)], {}, false, callContext, NO_RULE_OFFER, [
        { kind: 'nested-line', lines: [...found.nested] },
      ])
    }
    if (ruleCoversLine(verdict.rule, input.command, toolName)) return verdict
    // Allowed one command at a time: the commands no allow rule covers are checked as usual.
    const rest = lineWithoutCoveredCommands(toolName, input.command, keptAllowRules(callContext))
    found = await assess(readCallLine(rest, dialect, callContext, input.cwd), ctx, memo)
  }

  const parts = findingParts(found)
  if (parts.length === 0) return verdict
  const { suggestedRule, suggestedRules } = suggestAllowRule(toolName, input)
  const offered = suggestedRules ?? (suggestedRule ? [suggestedRule] : [])
  const rules = await settlingOffer(toolName, input.command, input.cwd, offered, found, ctx, callContext)
  return askVerdict(toolName, input, parts, folderOffer(found.outside), false, callContext, rules, findingCauses(found))
}

/**
 * Whether every path `command` names lies inside the working directories
 * (a read may also lie in a readable internal folder or under a Read allow
 * rule, unless `forGit`), none it writes is sensitive or a root, it runs no
 * nested line, and it writes nothing after a directory change. With `forGit`,
 * `git` started in any folder the line walks into finds its repository only
 * through a `.git` entry (gitRepositoryProbe.ts). Links are resolved.
 */
export async function shellPathsStayInside(
  command: string,
  dialect: ShellDialect,
  callContext: ToolCallContext,
  cwdArg?: unknown,
  forGit = false,
  probeMemo: ProbeMemo = newProbeMemo(),
): Promise<boolean> {
  const reading = readCallLine(command, dialect, callContext, cwdArg)
  if (reading.nested.length > 0) return false
  const every = [...reading.reach, ...(reading.withoutChange ?? [])]
  if (reading.changes > 0 && every.some(r => r.op !== 'read')) return false
  const ctx = buildFilePermissionContext(callContext, callContext.readAppState().permissionRules)
  const memo = newResolutionMemo()
  for (const reach of every) {
    if (reach.path === null || reach.foreign || reach.dangerous) return false
    if (reach.op === 'read') {
      if (!forGit) {
        if (!(await isReadAllowed(reach, ctx, memo))) return false
        continue
      }
      const absolute = resolveRuntimePath(ctx.cwd, reach.path)
      if (!(await isInWorkingDirResolved(absolute, ctx, memo, 'read'))) return false
      if (reach.walks && !(ctx.fs && (await gitFindsOnlyDotGit(absolute, ctx.fs, probeMemo)))) return false
      continue
    }
    const absolute = resolveRuntimePath(ctx.cwd, reach.path)
    if (!(await isInWorkingDirResolved(absolute, ctx, memo, 'write')) || isSensitiveWriteTarget(absolute, ctx)) {
      return false
    }
  }
  return true
}

/**
 * Contract: the Bash / PowerShell tool's own verdict (`selfVerdict`): the
 * shell default (shellDefaultVerdict.ts) under the session's mode. Allow or
 * ask, never "no opinion"; the ask's message reads "<tool> <reason>.".
 */
export async function shellToolSelfVerdict(
  toolName: string,
  input: Record<string, unknown>,
  callContext: ToolCallContext,
): Promise<ToolPermissionResult> {
  const dialect = DIALECT_OF[toolName]
  const command = typeof input.command === 'string' ? input.command : ''
  if (command.trim().length === 0) {
    // A call missing its `command` is refused as invalid input, not asked
    // about: an approval would only let the host's INVALID_ARGS through.
    return {
      behavior: 'deny',
      message: `Invalid input: Missing required field "command"`,
      updatedInput: input,
    }
  }
  if (!dialect) {
    return { behavior: 'ask', message: `${toolName} runs a command that cannot be checked.`, updatedInput: input }
  }
  const probeMemo = newProbeMemo()
  const verdict = await shellDefaultVerdict({
    command,
    dialect,
    mode: callContext.readAppState().permissionRules.mode,
    pathsStayInside: () => shellPathsStayInside(command, dialect, callContext, input.cwd, false, probeMemo),
    pathsInsideWorkingDirs: () => shellPathsStayInside(command, dialect, callContext, input.cwd, true, probeMemo),
  })
  if (verdict.behavior === 'allow') {
    return { behavior: 'allow', updatedInput: input, ...(verdict.acceptEditsWrite ? { acceptEditsWrite: true as const } : {}) }
  }
  return {
    behavior: 'ask',
    message: `${toolName} ${verdict.reason}.`,
    updatedInput: input,
    ...(verdict.repositoryConfig ? { verdictReason: { type: 'other' as const, reason: REPOSITORY_CONFIG_REASON } } : {}),
  }
}

/** Whether the shell default would allow the line in acceptEdits. */
async function acceptEditsSettles(
  input: Record<string, unknown> & { command: string },
  dialect: ShellDialect,
  callContext: ToolCallContext,
): Promise<boolean> {
  const probeMemo = newProbeMemo()
  const verdict = await shellDefaultVerdict({
    command: input.command,
    dialect,
    mode: 'acceptEdits',
    pathsStayInside: () => shellPathsStayInside(input.command, dialect, callContext, input.cwd, false, probeMemo),
    pathsInsideWorkingDirs: () => shellPathsStayInside(input.command, dialect, callContext, input.cwd, true, probeMemo),
  })
  return verdict.behavior === 'allow'
}

/** A `cd` target outside the working directories is set back to the
 *  session's starting directory. */
async function keepShellInside(
  e: unknown,
  live: unknown,
  next: (e: unknown) => Promise<unknown>,
): Promise<ShellCwdOutcome> {
  const { target } = e as ShellCwdEvent
  const callContext = live as ToolCallContext
  const start = callContext.options.cwd
  const ctx = buildFilePermissionContext(callContext, callContext.readAppState().permissionRules)
  if (await isReadAllowed({ word: target, path: target, foreign: false, op: 'read', walks: true }, ctx, newResolutionMemo())) {
    return (await next(e)) as ShellCwdOutcome
  }
  const outcome = (await next({ target: start } satisfies ShellCwdEvent)) as ShellCwdOutcome
  return { ...outcome, refused: `${target} is outside the allowed working directories` }
}

export function shellDirectoryHooks(): NativeHookRegistration[] {
  return [
    { module: SHELL_DIRECTORY_MODULE, event: NATIVE_EVENTS.toolPermission, scope: 'all', around: guardShellPaths },
    { module: SHELL_DIRECTORY_MODULE, event: NATIVE_EVENTS.shellCwd, scope: 'all', around: keepShellInside },
  ]
}
