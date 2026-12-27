/**
 * Contract: permission for one tool call (F-26). `decideToolPermission` answers
 * allow, deny, or the ONE next ask, with no side effect or wait, in a fixed order:
 * nested step-list call → confined session → resume → plan-mode gate → file
 * pipeline or rule gate → path-safety ask → explicit allow → the tool's
 * selfVerdict; then the `tool.permission` native hook links, then the sandbox
 * auto-run and escalation of a shell call (F-44). `settlePermissionAsk` settles an ask.
 * Security: a path-safety ask is never cleared by an extension's allow
 * (`assertSafetyAskStands` fails closed).
 */
import type {
  ModelReplyRow,
  ApprovalMode,
  PermissionAskCause,
  PermissionAskReason,
  SandboxEscalation,
  GuardEscalation,
  ToolUseConfirmResolution,
} from '../../runtime/RuntimeTypes'
import { canConfineShell, type ShellAdmission } from '../../permissions/confinementPolicy'
import { isGuardAvailable } from '../../shellGuard/shellGuardCall'
import { guardEscalation, resumeAdmission } from '../../shellGuard/guardEscalationGate'
import { isGuardedAdmission } from '../../shellGuard/guardCallPlan'
import { readUnconfinedRequest } from '../../permissions/unconfinedRequest'
import {
  currentSandboxView,
  decideShellCall,
  recalledSandboxDenial,
  recalledDenialInsideWorkspace,
  sandboxInEffect,
  sessionWorkspaceRoot,
  shellOfTool,
  type SandboxScope,
} from '../../shellSandbox/shellCallConfinement'
import { REPOSITORY_CONFIG_REASON } from '../../permissions/shellDefaultVerdict'
import type { ShellKind } from '../../utils/shellWords'
import type { ToolContract } from '../toolContract'
import { emptyPermissionRuleSet, type ToolPermissionResult } from '../permissionVerdict'
import type { ToolCallContext } from '../toolCallContext'
import { traceLine } from '../../utils/debugLog'
import { nativeHooksOf } from '../nativeHooks'
import { NATIVE_EVENTS, type ToolPermissionEvent } from '../nativeHookEvents'
import {
  PERMISSION_REQUEST_DENIED,
  confirmWithPermissionRequestHooks,
  permissionSuggestionsOf,
  permissionUpdatesOfHook,
  runPermissionRequestHooks,
} from '../../lifecycleHooks/permissionRequestHooks'
import { applyRuleEdits } from '../../permissions/ruleUpdates'
import { isToolAllowedInPlanMode, planModeRejectMessage } from '../../permissions/planMode'
import {
  confinedFileAccessDenial,
  fileToolTarget,
  isLocalAccessConfined,
  type ConfinedRoots,
} from '../../permissions/chatLocalAccess'
import { runScopeWriteDenial } from '../../permissions/runScope'
import { READ_TOOL_ID, WRITE_TOOL_ID } from '../../prompting/fileToolNames'
import { nestedTurnBoardDenial } from '../../permissions/turnBoardCallers'
import { planDocPath } from '../../utils/planFiles'
import {
  getConversationSessionDirectoryPath,
  resolveSessionStorageBase,
} from '../../utils/conversationStoragePaths'
import {
  evaluateRuleGate,
  suggestAllowRule,
  approvalPromptText,
} from '../../permissions/ruleEngine'
import { asksBeforeChanges } from '../../permissions/seedPermissionContext'
import {
  autoRejectMessage,
  dontAskRejectMessage,
  ruleDenialMessage,
  userRejectMessage,
} from '../../permissions/denialMessages'
import { evaluateWriteTarget, describePathGuardAsk } from '../../permissions/protectedPaths'
import {
  vetFileRead,
  vetFileWrite,
  fileAskSuggestions,
  type FilePermissionContext,
} from '../../permissions/filesystemPermission'
import { extractFilePath } from '../../permissions/filePathRuleMatching'
import { dirnameRuntimePath, resolveRuntimePath } from '../../utils/runtimePaths'
import { getMemoryDir } from '../../memory/memoryPaths'
import { fsForContext } from '../../utils/fs/runtimeFs'
import { checkToolThroughMods } from './toolCheckThroughMods'
import { toolCheckApproverOf } from '../../mods/toolCallEvent'
import { raisesToolCall } from './toolCallThroughMods'
import { runInputOf, toolOutcomeMessage } from './toolResultShaping'
import { offerOnlySettlingRules } from '../../permissions/askRuleOffers'
import type { OpenAskRecheck } from '../../permissions/openAskRecheck'
import type { AdmittedRun, DeferredMessageUpdate, StageStep } from './executeToolCall'
import { hostFacts } from '../../browser/bridge/hostFacts'

/** File tools: decided by the file read / write pipelines, not the rule
 *  gate. The nested `exec` gate classifies with the same sets. */
export const FILE_READ_TOOLS = new Set(['Read', 'Glob', 'Grep'])
export const FILE_WRITE_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit'])

/** The rule set a call was decided under. An ask settled later resumes
 *  against this same snapshot. */
type RuleSetSnapshot = ReturnType<ToolCallContext['readAppState']>['permissionRules']

/** Where the verdict stopped for an ask. `hook`: an ask a `tool.check`
 *  extension forced. */
export type PermissionAskStage = 'file' | 'rule' | 'fsSafety' | 'self' | 'hook' | 'guard'

/** What an allowed ask resumes with: its stage, the snapshot, the input the
 *  user approved. */
export type PermissionAskResume = {
  stage: PermissionAskStage
  ruleSet: RuleSetSnapshot
  askedInput: Record<string, unknown>
  /** A `guard` ask: the folder its "allow" choices add (F-45 G27). */
  guardFolder?: string
}

/** What the confirm dialog and the pending banner show beside an ask. */
export type ToolUseConfirmMetadata = {
  summary?: string
  suggestedRule?: string
  /** Every rule "Always allow" adds, when there is more than one; `suggestedRule` is the first. */
  suggestedRules?: string[]
  /** `outside-read`: a shell read outside the working directories; `directory`
   *  is the folder a session Read rule may open. */
  reason?: PermissionAskReason
  /** What made the ask appear, for the dialog to name. */
  causes?: PermissionAskCause[]
  directory?: string
  /** `false`: the dialog offers no rule to keep, only this one approval. */
  allowRulesOffered?: false
  /** With reason `sandboxOverride`: what the escalation shows (F-44). */
  sandbox?: SandboxEscalation
  /** With reason `guardOverride`: what the escalation shows (F-45). */
  guard?: GuardEscalation
  planText?: string
  planFilePath?: string
  restoreMode?: ApprovalMode
  /** Permission updates the dialog offers (a mode switch, extra folders). */
  suggestions?: Array<
    | { type: 'setMode'; mode: string }
    | { type: 'addDirectories'; directories: string[] }
  >
}

/**
 * The verdict for one call, before anything is done about it. `allow`
 * carries the input to run; `deny` the model's error (and a debug line);
 * `ask` everything the dialog needs and where to resume. `reason` / `rule`
 * are what `tool.check` reports of the engine's own verdict.
 */
export type ToolPermissionVerdict =
  | {
      decision: 'allow'
      updatedInput: Record<string, unknown>
      /** The tool's own answer when it stands (an interactive tool's `ask`
       *  rides on to its halt), else the allow. */
      permissionResult: ToolPermissionResult | undefined
      reason?: string
      rule?: string
      /** How the call was let through, where a shell call's confinement
       *  depends on it (F-44); absent means none of the named ways. */
      admission?: ShellAdmission
    }
  | { decision: 'deny'; message: string; log?: string; reason?: string; rule?: string }
  | {
      decision: 'ask'
      requestedInput: Record<string, unknown>
      message?: string
      metadata?: ToolUseConfirmMetadata
      /** A path-safety ask, or one made because a settings file is unread:
       *  bypass modes and an extension's allow leave it standing. */
      safety: boolean
      resume: Omit<PermissionAskResume, 'askedInput'>
      reason?: string
      rule?: string
      /** The plugin whose `tool.check` hook made this ask. */
      plugin?: string
      /** Security: only the person can allow this ask. A hook's allow does
       *  not count, and a session that cannot ask refuses the call. */
      userOnly?: boolean
      /** A safety ask made only because a fence cannot check the line:
       *  the write guard may stand in for it (F-45 G20). */
      fenceAsk?: true
    }

/** The session scratchpad at the address the system prompt advertises. */
export function getScratchpadDirForContext(callContext: ToolCallContext): string | undefined {
  return callContext.options.sessionScratchpadDir
}

function sessionStorageBaseOf(callContext: ToolCallContext): string | undefined {
  return resolveSessionStorageBase({
    storageBase: callContext.options.sessionStorageBase,
    homeDir: callContext.options.homeDir,
    projectRoot: callContext.options.projectRoot,
  })
}

/** This session's own storage directory. */
function sessionDirOf(callContext: ToolCallContext): string | undefined {
  const base = sessionStorageBaseOf(callContext)
  return base && callContext.options.sessionId
    ? getConversationSessionDirectoryPath(base, callContext.options.sessionId)
    : undefined
}

function memoryDirOf(callContext: ToolCallContext): string | undefined {
  const runtimeConfig = callContext.options.runtimeConfig
  return runtimeConfig
    ? getMemoryDir(callContext.options.cwd, runtimeConfig, {
        projectRoot: callContext.options.projectRoot,
        homeDir: callContext.options.homeDir,
        memorySettings: callContext.options.memorySettings,
      })
    : undefined
}

/** The context the file read / write pipelines decide with: the memory-dir
 *  carve-out, the plan file, the scratchpad, the rules. Shared with the
 *  nested `exec` gate so both decide identically. */
export function buildFilePermissionContext(
  callContext: ToolCallContext,
  ruleSet: RuleSetSnapshot,
): FilePermissionContext {
  const options = callContext.options
  return {
    cwd: options.cwd,
    projectRoot: options.projectRoot,
    homeDir: options.homeDir,
    configHome: options.homeDir
      ? `${options.homeDir.replace(/\\/g, '/').replace(/\/+$/, '')}/.velloc`
      : undefined,
    sessionId: options.sessionId,
    sessionDir: sessionDirOf(callContext),
    extraWorkspaceRoots: ruleSet.extraWorkspaceRoots,
    mode: ruleSet.mode,
    ruleLists: ruleSet.ruleLists,
    allowRuleBook: ruleSet.allowRuleBook as Record<string, string[]>,
    denyRuleBook: ruleSet.denyRuleBook as Record<string, string[]>,
    askRuleBook: ruleSet.askRuleBook as Record<string, string[]>,
    memoryDir: memoryDirOf(callContext),
    planFilePath: planDocPath(callContext),
    freeWriteDir: getScratchpadDirForContext(callContext),
    skillDirs: skillDirsOf(callContext),
    fs: fsForContext(callContext),
    blockReadsOutside: ruleSet.blockReadsOutside,
    blockWritesOutside: ruleSet.blockWritesOutside,
    managedSettingsDir: hostFacts().managedSettingsDir,
  }
}

/** The folders of the session's loaded skills; a command file's folder is no skill folder. */
function skillDirsOf(callContext: ToolCallContext): string[] {
  const dirs: string[] = []
  for (const command of callContext.options.commands ?? []) {
    if (command.baseDir && !command.fromCommandFolder) dirs.push(command.baseDir)
  }
  return dirs
}

/** The parent folder of an out-of-workspace target, offered so the dialog
 *  can grant the folder rather than one rule. */
function folderToOffer(
  reason: string | undefined,
  target: string,
  callContext: ToolCallContext,
  targetIsFolder = false,
): string | undefined {
  if ((reason !== 'outside-workspace' && reason !== 'outside-read') || !target) return undefined
  const absolute = resolveRuntimePath(callContext.options.cwd, target)
  return targetIsFolder ? absolute : dirnameRuntimePath(absolute)
}

/**
 * The path-safety ask for `rawInput`, or null when the target is safe:
 * sensitive write paths, suspicious paths and targets outside the workspace.
 * The agent's own memory folder is carved out.
 */
export function filePathSafetyAsk(
  tool: ToolContract,
  rawInput: Record<string, unknown>,
  callContext: ToolCallContext,
  ruleSet: RuleSetSnapshot,
  hasExplicitAllowRule: boolean,
): ToolPermissionVerdict | null {
  const fsSafety = evaluateWriteTarget(tool.name, rawInput, {
    cwd: callContext.options.cwd,
    projectRoot: callContext.options.projectRoot,
    extraWorkspaceRoots: ruleSet.extraWorkspaceRoots,
    hasExplicitAllowRule,
    memoryDir: memoryDirOf(callContext),
  })
  if (!fsSafety) return null
  const target = extractFilePath(rawInput) ?? ''
  const summary = describePathGuardAsk(tool.name, fsSafety, target)
  const { suggestedRule } = suggestAllowRule(tool.name, rawInput)
  const directory = folderToOffer(fsSafety, target, callContext)
  return {
    decision: 'ask',
    requestedInput: rawInput,
    message: 'Permission required',
    metadata: { suggestedRule, summary, reason: fsSafety, directory },
    safety: true,
    resume: { stage: 'fsSafety', ruleSet },
    reason: summary,
  }
}


type GateInputs = {
  tool: ToolContract
  rawInput: Record<string, unknown>
  callContext: ToolCallContext
  ruleSet: RuleSetSnapshot
}

/** Plan mode refuses every tool that is not read-only (or the way out). */
function planModeGate({ tool, rawInput, callContext, ruleSet }: GateInputs): ToolPermissionVerdict | null {
  if (
    ruleSet?.mode !== 'plan' ||
    isToolAllowedInPlanMode(
      tool,
      rawInput,
      {
        cwd: callContext.options.cwd,
        path: planDocPath(callContext),
      },
      callContext.options.sessionScratchpadDir,
    )
  ) {
    return null
  }
  const rejection = planModeRejectMessage(tool.name)
  return {
    decision: 'deny',
    message: rejection,
    log: `[tool] ${tool.name} denied by plan-mode gate`,
    reason: rejection,
  }
}

/** A step-list tool called from a loop under the session is denied before it runs (F-41). */
function nestedTurnBoardGate({ tool, callContext }: GateInputs): ToolPermissionVerdict | null {
  const message = nestedTurnBoardDenial(tool, callContext)
  if (!message) return null
  return {
    decision: 'deny',
    message,
    log: `[tool] ${tool.name} denied: called from a loop under the session`,
    reason: message,
  }
}

/** The roots a confined (chat) session's file access stays inside. */
function confinedRootsOf(callContext: ToolCallContext): ConfinedRoots {
  const skillRoots = callContext.options.commands
    .filter(command => !command.fromCommandFolder)
    .map(command => command.baseDir)
    .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0)
  return {
    cwd: callContext.options.cwd,
    memoryDir: memoryDirOf(callContext),
    skillRoots,
    fs: fsForContext(callContext),
  }
}

/**
 * Contract: why one path a tool reaches on its own (SuperEdit's per-path
 * access) is refused before the session's file rules, or null. Security: a
 * chat session's paths stay inside its confined roots (F-13); a run scope's
 * writes stay under its write root (F-11).
 */
export async function pathScopeDenial(
  path: string,
  access: 'read' | 'write',
  callContext: ToolCallContext,
): Promise<string | null> {
  if (access === 'write') {
    const outside = runScopeWriteDenial(callContext.options.runScope, path, callContext.options.cwd)
    if (outside !== null) return outside
  }
  if (!isLocalAccessConfined(callContext.options.templateType)) return null
  return confinedFileAccessDenial(
    access === 'read' ? READ_TOOL_ID : WRITE_TOOL_ID,
    { file_path: path },
    confinedRootsOf(callContext),
  )
}

/** A chat session's file tools stay inside its memory, skill and upload roots, in every mode. */
async function confinedSessionGate({ tool, rawInput, callContext }: GateInputs): Promise<ToolPermissionVerdict | null> {
  if (!isLocalAccessConfined(callContext.options.templateType)) return null
  const message = await confinedFileAccessDenial(tool.name, rawInput, confinedRootsOf(callContext))
  if (!message) return null
  return {
    decision: 'deny',
    message,
    log: `[tool] ${tool.name} denied by confined-session gate`,
    reason: message,
  }
}

/**
 * The file read / write pipeline for a file tool: a verdict to return, or
 * the allow it settled on (`settled`), or nothing decided. Bypass modes skip
 * its non-safety asks.
 */
async function fileToolGate(
  inputs: GateInputs,
): Promise<{ verdict: ToolPermissionVerdict } | { settled: ToolPermissionResult } | null> {
  const { tool, rawInput, callContext, ruleSet } = inputs
  const fileContext = buildFilePermissionContext(callContext, ruleSet)
  const isWrite = FILE_WRITE_TOOLS.has(tool.name)
  const decision = isWrite
    ? await vetFileWrite(tool.name, rawInput, fileContext)
    : await vetFileRead(tool.name, rawInput, fileContext)

  if (decision.behavior === 'deny') {
    const message = decision.message ?? 'Permission denied.'
    return {
      verdict: {
        decision: 'deny',
        message,
        log: `[tool] ${tool.name} denied by file permission pipeline`,
        reason: message,
      },
    }
  }
  if (decision.behavior === 'ask') {
    const isSafetyAsk = decision.verdictReason?.type === 'safetyCheck'
    const isBypass = ruleSet.mode === 'bypassPermissions'
    if (isBypass && !isSafetyAsk) {
      return { settled: { behavior: 'allow', updatedInput: rawInput } }
    }
    const message = decision.message ?? 'Permission required'
    return {
      verdict: {
        decision: 'ask',
        requestedInput: rawInput,
        message,
        metadata: fileAskMetadata(tool.name, rawInput, decision, callContext, fileContext),
        safety: isSafetyAsk,
        resume: { stage: 'file', ruleSet },
        reason: message,
      },
    }
  }
  if (decision.behavior === 'allow') {
    return { settled: { behavior: 'allow', updatedInput: decision.updatedInput ?? rawInput } }
  }
  return null
}

/**
 * The dialog metadata of a file tool's ask: the suggested rules, the reason
 * and folder behind an "Allow this folder" offer, and the session suggestions.
 */
export function fileAskMetadata(
  toolName: string,
  rawInput: Record<string, unknown>,
  decision: { message?: string; verdictReason?: { type: string; reason?: string; rule?: string; source?: string } },
  callContext: ToolCallContext,
  fileContext: FilePermissionContext,
): ToolUseConfirmMetadata {
  const isWrite = FILE_WRITE_TOOLS.has(toolName)
  const searches = !isWrite && toolName !== 'Read'
  const target = (isWrite ? extractFilePath(rawInput) : fileToolTarget(toolName, rawInput, callContext.options.cwd)) ?? ''
  // No allow rule settles a safety ask or an ask rule's, and a read whose path cannot be told is asked before any (F-13).
  const settledByNoRule =
    decision.verdictReason?.type === 'safetyCheck' || decision.verdictReason?.type === 'rule' || (!isWrite && target === '')
  const ruleOffer: Pick<ToolUseConfirmMetadata, 'suggestedRule' | 'suggestedRules' | 'allowRulesOffered'> =
    settledByNoRule
      ? { allowRulesOffered: false as const }
      : suggestAllowRule(toolName, rawInput)
  const { suggestedRule, suggestedRules, allowRulesOffered } = ruleOffer
  // A read the default refuses is a read outside the working directories (F-13).
  const safetyReason =
    decision.verdictReason?.type === 'safetyCheck'
      ? (decision.verdictReason.reason as ToolUseConfirmMetadata['reason'])
    : !isWrite && decision.verdictReason?.type === 'workingDir'
      ? 'outside-read'
    : undefined
  return {
    ...(suggestedRule ? { suggestedRule } : {}),
    ...(suggestedRules ? { suggestedRules } : {}),
    ...(allowRulesOffered === false ? { allowRulesOffered } : {}),
    summary: decision.message,
    reason: safetyReason,
    ...(decision.verdictReason?.type === 'rule' && decision.verdictReason.rule
      ? { causes: [ruleCause(decision.verdictReason.rule, decision.verdictReason.source)] }
      : {}),
    directory: folderToOffer(safetyReason, target, callContext, searches),
    suggestions: fileAskSuggestions(target, isWrite ? 'write' : 'read', decision.verdictReason?.type, fileContext),
  }
}

type RuleOutcome = { behavior: string; ruleString?: string; ruleSource?: string }

/** The cause an ask rule gives its ask; a rule from managed settings is marked. */
export function ruleCause(rule: string, source: string | undefined): PermissionAskCause {
  return { kind: 'rule', rule, managed: source === 'policySettings' }
}

/** The declarative allow / deny / ask rules and the mode, for tools the file
 *  pipeline did not settle. */
function ruleGateVerdict(inputs: GateInputs, rule: RuleOutcome): ToolPermissionVerdict | null {
  const { tool, rawInput, ruleSet } = inputs
  if (rule.behavior === 'deny') {
    const message = ruleDenialMessage(tool.name, rawInput, rule.ruleString)
    return {
      decision: 'deny',
      message,
      log: `[tool] ${tool.name} denied by permission rule${rule.ruleString ? ` "${rule.ruleString}"` : ''}`,
      reason: message,
      rule: rule.ruleString,
    }
  }
  if (rule.behavior === 'ask') {
    const { suggestedRule, suggestedRules, summary } = suggestAllowRule(tool.name, rawInput)
    const message = rule.ruleString
      ? approvalPromptText(tool.name, {
          type: 'rule',
          rule: rule.ruleString,
          source: (rule.ruleSource ?? 'unknown') as never,
        })
      : 'Permission required'
    return {
      decision: 'ask',
      requestedInput: rawInput,
      message,
      metadata: {
        suggestedRule,
        ...(suggestedRules ? { suggestedRules } : {}),
        summary,
        ...(rule.ruleString ? { causes: [ruleCause(rule.ruleString, rule.ruleSource)] } : {}),
      },
      safety: false,
      resume: { stage: 'rule', ruleSet },
      reason: message,
      rule: rule.ruleString,
    }
  }
  return null
}

/** The tool's own answer, turned into the verdict's deny / ask / allow. */
function selfVerdictOutcome(
  inputs: GateInputs,
  gateVerdict: ToolPermissionResult | undefined,
  rule: string | undefined,
): ToolPermissionVerdict {
  const { tool, rawInput, ruleSet } = inputs
  const behavior =
    typeof gateVerdict === 'object' && gateVerdict !== null && 'behavior' in gateVerdict
      ? gateVerdict.behavior
      : undefined
  if (behavior === 'deny') {
    const message = `Permission denied: ${(gateVerdict as { message?: string }).message ?? 'Tool use blocked by permission rules.'}`
    return { decision: 'deny', message, reason: message }
  }
  if (behavior === 'ask' && !tool.haltsForUser?.()) {
    const { suggestedRule, suggestedRules, summary } = suggestAllowRule(tool.name, rawInput)
    const message = (gateVerdict as { message?: string }).message
    const cause = (gateVerdict as ToolPermissionResult).verdictReason
    // Security: a git run after a directory change is approved one call at a time (F-13).
    const repositoryConfig = cause?.type === 'other' && cause.reason === REPOSITORY_CONFIG_REASON
    return {
      decision: 'ask',
      requestedInput: runInputOf(gateVerdict, rawInput),
      message,
      metadata: {
        suggestedRule,
        ...(suggestedRules ? { suggestedRules } : {}),
        summary,
        ...(repositoryConfig ? { reason: REPOSITORY_CONFIG_REASON, allowRulesOffered: false as const } : {}),
      },
      safety: false,
      resume: { stage: 'self', ruleSet },
      reason: message,
    }
  }
  // Allowed — or an interactive tool's own ask, which rides on to its halt.
  const admission: ShellAdmission | undefined =
    rule !== undefined ? 'allowRule' : behavior === 'allow' && gateVerdict?.acceptEditsWrite ? 'acceptEditsWrite' : undefined
  return {
    decision: 'allow',
    updatedInput: runInputOf(gateVerdict, rawInput),
    permissionResult: gateVerdict,
    ...(rule !== undefined ? { rule } : {}),
    ...(admission ? { admission } : {}),
  }
}

/**
 * Whether `tool` may run `rawInput`: allow, deny, or the first ask; no side effect.
 * `after` resumes from an allowed ask; after a non-file rule ask the path-safety
 * check still runs. Raised as `tool.permission` on the native hook tier, whose
 * links may tighten the engine's verdict (F-26).
 *
 * Security: in a session that started with a settings file it could not read,
 * a call that is not read-only never runs on an allow rule, a mode or the
 * tool's own answer: it asks first, and no mode or extension lifts that ask.
 * A deny stands, a read-only call is decided as usual, and a tool that halts
 * for the user asks in its own way. Only the person can allow such an ask:
 * a `PermissionRequest` hook's allow does not count, and where nobody can be
 * asked the call is refused.
 */
export async function decideToolPermission(
  tool: ToolContract,
  rawInput: Record<string, unknown>,
  callContext: ToolCallContext,
  after?: PermissionAskResume,
): Promise<ToolPermissionVerdict> {
  // Security: a runtime-forked run's own limits come first and only refuse (F-11).
  const outOfScope = callContext.options.runScope?.admit(tool, rawInput) ?? null
  if (outOfScope !== null) {
    return { decision: 'deny', message: outOfScope, log: `[tool] ${tool.name} denied by run scope`, reason: outOfScope }
  }
  const event: ToolPermissionEvent = { toolName: tool.name, input: rawInput, resumed: after !== undefined }
  const verdict = await nativeHooksOf(callContext).around(
    NATIVE_EVENTS.toolPermission,
    event,
    callContext,
    () => decideByRulesAndTool(tool, rawInput, callContext, after),
    { agentId: callContext.agentId },
  )
  const settled = await shellAutoRun(tool, callContext, verdict)
  // On a resume the person already allowed this call once.
  return askFirstWhileSettingsUnread(
    tool,
    rawInput,
    callContext,
    guardEscalation(
      tool,
      rawInput,
      callContext,
      sandboxEscalation(tool, rawInput, callContext, settled),
      after !== undefined,
    ),
    after !== undefined,
    await unreadSettingsLeftToGuard(tool, callContext),
  )
}

/** The path-check findings an ask may name and still be one the sandbox stands in for. */
const SANDBOX_SETTLED_CAUSES: ReadonlySet<string> = new Set(['nested-line', 'runtime-paths', 'writes-after-cd'])

/** The findings the write guard stands in for: the sandbox's, a path outside
 *  the working directories, whose write the guard refuses, and a relative
 *  read after a directory change, since reads are not limited. */
const GUARD_SETTLED_CAUSES: ReadonlySet<string> = new Set([
  ...SANDBOX_SETTLED_CAUSES,
  'outside-paths',
  'relative-read-after-cd',
])

/**
 * The verdict after the sandbox auto-run (F-44). In acceptEdits, with the
 * sandbox in effect for the call, an ask made only because the runtime cannot
 * tell what the command writes becomes an allow admitted as `sandboxAutoRun`,
 * which runs confined or not at all. Such an ask is the shell tool's own, or
 * the path check's with no finding but a nested line, a path known at run
 * time or a write after a directory change. Every other verdict is returned
 * as it came.
 * Security: a deny, an ask rule's ask, a safety ask, an ask only the person
 * can allow, an extension's ask, the ask for a git run after a directory
 * change (F-13) and an ask naming a path outside the working directories all
 * stand.
 */
export function sandboxAutoRun(
  tool: ToolContract,
  callContext: ToolCallContext,
  verdict: ToolPermissionVerdict,
  view: SandboxScope = currentSandboxView(),
): ToolPermissionVerdict {
  const shell = autoRunShell(tool, callContext, verdict)
  if (!shell || verdict.decision !== 'ask') return verdict
  const inEffect = sandboxInEffect(view, sessionWorkspaceRoot(callContext.options))
  if (!canConfineShell({ inEffect, shell, backend: view.backend })) return verdict
  return autoRunAllow(verdict, 'sandboxAutoRun')
}

/**
 * The shell of a call whose ask an auto-run may stand in for: a shell tool's
 * ask in acceptEdits made only because the runtime cannot tell what the
 * command writes. For the write guard (`byGuard`) also the ask for a git run
 * after a directory change, a path outside the working directories and the
 * fences' asks (F-45 G20). Undefined for any other verdict.
 */
function autoRunShell(
  tool: ToolContract,
  callContext: ToolCallContext,
  verdict: ToolPermissionVerdict,
  byGuard = false,
): ShellKind | undefined {
  if (verdict.decision !== 'ask' || verdict.userOnly || verdict.plugin !== undefined) return undefined
  if (verdict.safety && !(byGuard && verdict.fenceAsk)) return undefined
  const shell = shellOfTool(tool.name)
  if (!shell) return undefined
  const { stage } = verdict.resume
  if (stage !== 'self' && stage !== 'hook') return undefined
  if (verdict.metadata?.reason === REPOSITORY_CONFIG_REASON && !byGuard) return undefined
  if (callContext.readAppState().permissionRules.mode !== 'acceptEdits') return undefined
  if (verdict.safety) return shell
  const causes = verdict.metadata?.causes ?? []
  // An ask made past the tool's own stage is the path check's only when it names a finding.
  if (stage === 'hook' && causes.length === 0) return undefined
  const settled = byGuard ? GUARD_SETTLED_CAUSES : SANDBOX_SETTLED_CAUSES
  if (!causes.every(cause => settled.has(cause.kind))) return undefined
  return shell
}

function autoRunAllow(
  verdict: Extract<ToolPermissionVerdict, { decision: 'ask' }>,
  admission: 'sandboxAutoRun' | 'guardAutoRun',
): ToolPermissionVerdict {
  return {
    decision: 'allow',
    updatedInput: verdict.requestedInput,
    permissionResult: { behavior: 'allow', updatedInput: verdict.requestedInput },
    admission,
  }
}

/**
 * Security: the write guard's auto-run (F-45 G20). In acceptEdits, with the
 * sandbox not in effect for the session and the guard available, an ask the
 * sandbox auto-run would stand in for becomes an allow admitted as
 * `guardAutoRun`, which runs guarded. So do, where every other cause is one
 * of those: the ask for a git run after a directory change (F-13), whose
 * hooks and configuration run guarded too; a path outside the working
 * directories, read freely or written only where the guard allows; a
 * relative read after a directory change under a Read deny rule; and the
 * read or write fence's ask for a line it cannot check.
 * A deny, an ask rule's ask, an extension's ask, an ask only the person can
 * allow and any other safety ask (removing a root or the home directory, an
 * unread settings file) stand. With the guard switched off, an unreadable user
 * settings file or a host without the guard, the ask stands. Every other
 * verdict is returned as it came.
 */
export async function guardAutoRun(
  tool: ToolContract,
  callContext: ToolCallContext,
  verdict: ToolPermissionVerdict,
  view: SandboxScope = currentSandboxView(),
  available: typeof isGuardAvailable = isGuardAvailable,
): Promise<ToolPermissionVerdict> {
  if (!autoRunShell(tool, callContext, verdict, true) || verdict.decision !== 'ask') return verdict
  if (!(await guardStandsIn(callContext, view, available))) return verdict
  return autoRunAllow(verdict, 'guardAutoRun')
}

/**
 * Security: whether the write guard stands in for a fence's ask on a shell
 * call now (F-45 G20): acceptEdits, the sandbox not in effect and the guard
 * available, as for {@link guardAutoRun}.
 */
export async function guardStandsIn(
  callContext: ToolCallContext,
  view: SandboxScope = currentSandboxView(),
  available: typeof isGuardAvailable = isGuardAvailable,
): Promise<boolean> {
  if (callContext.readAppState().permissionRules.mode !== 'acceptEdits') return false
  return available(callContext, sandboxInEffect(view, sessionWorkspaceRoot(callContext.options)))
}

/** The verdict after the sandbox auto-run and, where it changed nothing, the write guard's. */
export async function shellAutoRun(
  tool: ToolContract,
  callContext: ToolCallContext,
  verdict: ToolPermissionVerdict,
): Promise<ToolPermissionVerdict> {
  const sandboxed = sandboxAutoRun(tool, callContext, verdict)
  return sandboxed === verdict ? guardAutoRun(tool, callContext, verdict) : sandboxed
}

/**
 * The verdict after a shell call's escalation arguments are read (F-44).
 * Where the sandbox cannot confine the call, and for any other tool,
 * `verdict` unchanged.
 * Malformed arguments refuse the call. A well-formed request on a call that
 * would run confined, or that the sandbox would refuse, becomes the one ask,
 * with reason `sandboxOverride`; on a call that asks anyway or runs
 * unconfined anyway it changes nothing.
 * Security: a deny is never lifted, and the ask shows the runtime's record of
 * the earlier denial, not text the model wrote into other arguments.
 */
export function sandboxEscalation(
  tool: ToolContract,
  rawInput: Record<string, unknown>,
  callContext: ToolCallContext,
  verdict: ToolPermissionVerdict,
  view: SandboxScope = currentSandboxView(),
): ToolPermissionVerdict {
  const shell = shellOfTool(tool.name)
  if (!shell || verdict.decision === 'deny') return verdict
  const workspaceRoot = sessionWorkspaceRoot(callContext.options)
  if (!canConfineShell({ inEffect: sandboxInEffect(view, workspaceRoot), shell, backend: view.backend })) return verdict
  const ruleSet = callContext.readAppState().permissionRules
  const request = readUnconfinedRequest(rawInput, {
    enabled: true,
    // A call that asks anyway runs unconfined once approved.
    decision:
      verdict.decision === 'allow'
        ? decideShellCall(view, tool.name, ruleSet.mode, verdict.admission ?? 'other', workspaceRoot)
        : { kind: 'run', level: 'none' },
  })
  if (request.kind === 'invalid') return { decision: 'deny', message: request.message, reason: request.message }
  if (request.kind !== 'ask' || verdict.decision !== 'allow') return verdict
  const command = typeof rawInput.command === 'string' ? rawInput.command : ''
  const deniedLine = recalledSandboxDenial(callContext.options.sessionId, command)
  const { suggestedRule, suggestedRules, summary } = suggestAllowRule(tool.name, verdict.updatedInput)
  const message = approvalPromptText(tool.name, { type: 'sandboxOverride' })
  return {
    decision: 'ask',
    requestedInput: verdict.updatedInput,
    message,
    metadata: {
      suggestedRule,
      ...(suggestedRules ? { suggestedRules } : {}),
      summary,
      reason: 'sandboxOverride',
      sandbox: {
        unconfinedReason: request.reason,
        ...(deniedLine ? { deniedLine } : {}),
        ...(deniedLine && recalledDenialInsideWorkspace(callContext.options.sessionId, command)
          ? { insideWorkspace: true as const }
          : {}),
      },
    },
    safety: false,
    resume: { stage: 'self', ruleSet },
    reason: message,
  }
}

/**
 * Security: whether a shell call's unread settings files are left to the
 * write guard (F-45 G20): acceptEdits, none of them the
 * user settings file, the sandbox not in effect and the guard available.
 */
export async function unreadSettingsLeftToGuard(
  tool: ToolContract,
  callContext: ToolCallContext,
  view: SandboxScope = currentSandboxView(),
  available: typeof isGuardAvailable = isGuardAvailable,
): Promise<boolean> {
  const ruleSet = callContext.readAppState().permissionRules
  if (!asksBeforeChanges(ruleSet) || ruleSet.mode !== 'acceptEdits' || !shellOfTool(tool.name)) return false
  if ((ruleSet.unreadSettings ?? []).some(file => file.user === true)) return false
  return available(callContext, sandboxInEffect(view, sessionWorkspaceRoot(callContext.options)))
}

/**
 * Security: `verdict` as it stands in a session with an unread settings
 * file. For a call that is not read-only, an allow becomes an ask (unless
 * `alreadyAsked`) and every ask is one only the person can allow. A deny,
 * a read-only call and a tool that halts for the user are left as they are,
 * and so is a shell call that will run guarded when `leftToGuard`
 * ({@link unreadSettingsLeftToGuard}).
 */
export function askFirstWhileSettingsUnread(
  tool: ToolContract,
  rawInput: Record<string, unknown>,
  callContext: ToolCallContext,
  verdict: ToolPermissionVerdict,
  alreadyAsked = false,
  leftToGuard = false,
): ToolPermissionVerdict {
  if (verdict.decision === 'deny') return verdict
  const ruleSet = callContext.readAppState().permissionRules
  if (!asksBeforeChanges(ruleSet) || tool.haltsForUser?.() || readsOnlyFor(tool, rawInput)) {
    return verdict
  }
  if (leftToGuard && verdict.decision === 'allow' && isGuardedAdmission(ruleSet.mode, verdict.admission)) {
    return verdict
  }
  if (verdict.decision === 'ask') return { ...verdict, safety: true, userOnly: true }
  if (alreadyAsked) return verdict
  // The rule the dialog offers to keep names this call, never the whole tool.
  const { suggestedRule, suggestedRules, summary } = suggestAllowRule(tool.name, verdict.updatedInput)
  return {
    decision: 'ask',
    requestedInput: verdict.updatedInput,
    metadata: { suggestedRule, ...(suggestedRules ? { suggestedRules } : {}), summary },
    safety: true,
    userOnly: true,
    resume: { stage: 'self', ruleSet },
    reason: UNREAD_SETTINGS_ASK_REASON,
  }
}

/** A tool whose own answer cannot be had counts as not read-only. */
function readsOnlyFor(tool: ToolContract, rawInput: Record<string, unknown>): boolean {
  try {
    return tool.readsOnly(rawInput) === true
  } catch {
    return false
  }
}

/** The recorded cause of an ask made because a settings file is unread. */
export const UNREAD_SETTINGS_ASK_REASON =
  'A settings file could not be read, so a call that is not read-only asks first.'

/** The verdict of the rules, the mode and the tool itself. */
async function decideByRulesAndTool(
  tool: ToolContract,
  rawInput: Record<string, unknown>,
  callContext: ToolCallContext,
  after?: PermissionAskResume,
): Promise<ToolPermissionVerdict> {
  const ruleSet = after?.ruleSet ?? callContext.readAppState().permissionRules
  const inputs: GateInputs = { tool, rawInput, callContext, ruleSet }
  const isFileTool = FILE_READ_TOOLS.has(tool.name) || FILE_WRITE_TOOLS.has(tool.name)
  const safetyAsk = (hasExplicitAllowRule: boolean) =>
    filePathSafetyAsk(tool, rawInput, callContext, ruleSet, hasExplicitAllowRule)

  const nestedDenial = nestedTurnBoardGate(inputs)
  if (nestedDenial) return nestedDenial

  const confinedDenial = await confinedSessionGate(inputs)
  if (confinedDenial) return confinedDenial

  if (after) {
    if (after.stage === 'rule' && !isFileTool) {
      const ask = safetyAsk(false)
      if (ask) return ask
    }
    return {
      decision: 'allow',
      updatedInput: after.askedInput,
      permissionResult: { behavior: 'allow', updatedInput: after.askedInput },
      admission: resumeAdmission(after, callContext),
    }
  }

  const planDenial = planModeGate(inputs)
  if (planDenial) return planDenial

  let gateVerdict: ToolPermissionResult | undefined
  if (isFileTool) {
    const file = await fileToolGate(inputs)
    if (file && 'verdict' in file) return file.verdict
    if (file) gateVerdict = file.settled
  }

  const rule: RuleOutcome = gateVerdict
    ? { behavior: gateVerdict.behavior }
    : (evaluateRuleGate(tool, rawInput, ruleSet) as RuleOutcome)
  const ruled = ruleGateVerdict(inputs, rule)
  if (ruled) return ruled

  // A file tool the pipeline settled already had its safety check.
  if (!(isFileTool && gateVerdict)) {
    const ask = safetyAsk(rule.behavior === 'allow' && Boolean(rule.ruleString))
    if (ask) return ask
  }

  // An explicit allow rule stands in for the tool's own check.
  const explicitAllow = rule.behavior === 'allow'
  gateVerdict ??= explicitAllow
    ? { behavior: 'allow' as const, updatedInput: rawInput }
    : ((await tool.selfVerdict(rawInput, callContext)) as ToolPermissionResult)
  return selfVerdictOutcome(inputs, gateVerdict, explicitAllow ? rule.ruleString : undefined)
}

/**
 * Fail-closed guard: a verdict an extension lifted may not skip a
 * path-safety ask. Returns the ask that must stand, or the verdict.
 */
export function assertSafetyAskStands(
  before: ToolPermissionVerdict,
  after: ToolPermissionVerdict,
): ToolPermissionVerdict {
  if (before.decision === 'ask' && before.safety && after.decision === 'allow') {
    traceLine('[tool] a path-safety ask was lifted by an extension; it stands', {
      level: 'warn',
    })
    return before
  }
  return after
}

/** The confirm dialog for one ask, with the PermissionRequest hooks racing
 *  beside it. Null when no dialog is installed. */
export async function requestQueuedToolUseConfirm(params: {
  tool: ToolContract
  input: Record<string, unknown>
  message?: string
  metadata?: ToolUseConfirmMetadata
  callRef: string
  modelReply: ModelReplyRow
  callContext: ToolCallContext
  /** Only the person can allow: a hook's allow is dropped. */
  userOnly?: boolean
  /** Lets a rule change settle the ask while it waits. */
  recheck?: OpenAskRecheck
}): Promise<ToolUseConfirmResolution | null> {
  const requestConfirm = params.callContext.requestToolUseConfirm
  if (!requestConfirm) return null
  const managedRulesOnly = params.callContext.readAppState().permissionRules.managedRulesOnly === true

  let description = params.tool.name
  try {
    const raw = params.callContext.readAppState().permissionRules
    description = await params.tool.description(params.input, {
      isNonInteractiveSession: params.callContext.options.isNonInteractiveSession,
      permissionRules: {
        ...emptyPermissionRuleSet(),
        ...raw,
        extraWorkspaceRoots: raw.extraWorkspaceRoots ?? new Map(),
      },
      tools: params.callContext.options.tools,
      agents: params.callContext.options.agentDefinitions.enabledAgents,
    })
  } catch {
    // The description only labels the dialog.
  }

  return confirmWithPermissionRequestHooks(
    requestConfirm,
    {
      assistantMessage: params.modelReply,
      toolName: params.tool.name,
      description,
      input: params.input,
      approvalCallId: params.callRef,
      permissionResult: {
        behavior: 'ask',
        message: params.message,
        updatedInput: params.input,
        ...params.metadata,
        ...(managedRulesOnly ? { allowRulesOffered: false as const } : {}),
      },
      askedAtMs: Date.now(),
    },
    params.callContext,
    permissionSuggestionsOf(params.metadata),
    // Security: with managed rules only, a permission hook cannot allow (F-13).
    {
      ...(params.userOnly || managedRulesOnly ? { allowFromHooks: false } : {}),
      ...(params.recheck ? { recheck: params.recheck } : {}),
    },
  )
}

/** The model's text for a declined dialog: the user's words, else the
 *  interruption, else `fallback`. */
export function confirmRejectionMessage(
  behavior: 'reject' | 'abort',
  feedback: string | undefined,
  fallback: string,
): string {
  const trimmed = feedback?.trim()
  if (trimmed) return trimmed
  return behavior === 'abort' ? 'Interrupted by user' : fallback
}

/** The model's text for an ask the dialog settled without an allow: an
 *  interruption, a racing PermissionRequest hook's deny (its own text), or
 *  the person's rejection with their reason, if any. */
export function dialogRefusalMessage(
  toolName: string,
  resolution: Pick<ToolUseConfirmResolution, 'behavior' | 'feedback' | 'decidedBy'>,
): string {
  if (resolution.behavior === 'abort') {
    return confirmRejectionMessage('abort', resolution.feedback, 'Interrupted by user')
  }
  if (resolution.decidedBy === 'hook') return resolution.feedback?.trim() || PERMISSION_REQUEST_DENIED
  return userRejectMessage(toolName, { edit: FILE_WRITE_TOOLS.has(toolName), feedback: resolution.feedback })
}

/**
 * A context that cannot show prompts gives PermissionRequest hooks one
 * chance to decide, then denies. A hook's allow may amend the input and
 * add rules for the session; its deny may interrupt the turn; a block with
 * no decision denies with the hook's text. Hook failures fall through to the
 * plain auto-deny. With `allowFromHooks: false` a hook's allow is dropped. Shared with the nested `exec` / workspace gates.
 */
export async function resolveHeadlessPermissionDecision(
  tool: Pick<ToolContract, 'name'>,
  rawInput: Record<string, unknown>,
  _callRef: string,
  callContext: ToolCallContext,
  options?: { allowFromHooks?: boolean },
): Promise<
  | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
  | { behavior: 'deny'; message: string }
> {
  const hookResult = await runPermissionRequestHooks({
    toolName: tool.name,
    input: rawInput,
    toolUseContext: callContext,
  })
  const decision = hookResult?.permissionRequest
  if (decision?.behavior === 'allow' && options?.allowFromHooks !== false) {
    const updates = permissionUpdatesOfHook(decision.updatedPermissions)
    if (updates.length > 0) {
      callContext.writeAppState(prev => ({
        ...prev,
        permissionRules: applyRuleEdits(prev.permissionRules, updates),
      }))
    }
    traceLine(
      `[tool] ${tool.name} allowed by PermissionRequest hook (non-interactive context)`,
      { level: 'info' },
    )
    return {
      behavior: 'allow',
      ...(decision.updatedInput ? { updatedInput: decision.updatedInput } : {}),
    }
  }
  if (decision?.behavior === 'deny') {
    if (decision.interrupt) {
      traceLine(`[tool] PermissionRequest interrupt: tool=${tool.name}`, { level: 'info' })
      callContext.cancelSource.abort()
    }
    return { behavior: 'deny', message: decision.message || PERMISSION_REQUEST_DENIED }
  }
  if (hookResult?.blocked) {
    const reason = hookResult.errors.join('\n')
    return {
      behavior: 'deny',
      message: reason
        ? `Permission denied by PermissionRequest hook: ${reason}`
        : PERMISSION_REQUEST_DENIED,
    }
  }
  return { behavior: 'deny', message: autoRejectMessage(tool.name) }
}

type AskVerdict = Extract<ToolPermissionVerdict, { decision: 'ask' }>
type AllowVerdict = Extract<ToolPermissionVerdict, { decision: 'allow' }>

/**
 * Security: may a rule change answer this open ask for the person? Not a
 * path-safety ask, one only the person can allow, an extension's own, or a
 * request to run outside the sandbox or the write guard.
 */
export function ruleMayAnswer(tool: ToolContract, ask: AskVerdict): boolean {
  if (ask.safety || ask.userOnly || ask.plugin !== undefined || tool.haltsForUser?.()) return false
  // An ask an extension made over the engine's verdict has no rule set behind it.
  if (ask.resume.stage === 'guard' || !ask.resume.ruleSet) return false
  const reason = ask.metadata?.reason
  return reason !== 'sandboxOverride' && reason !== 'guardOverride'
}

/** How one ask was settled: run with an input, run on the verdict a rule
 *  change gave, refuse with a message, or halt the loop on the legacy pending
 *  entry. */
type AskSettlement =
  | { kind: 'allow'; updatedInput: Record<string, unknown> }
  | { kind: 'ruled'; verdict: AllowVerdict }
  | { kind: 'deny'; message: string }
  | { kind: 'halt' }

/** Settle one ask: dontAsk → headless decision → dialog → pending entry. */
async function settlePermissionAsk(
  run: AdmittedRun,
  ask: AskVerdict,
): Promise<AskSettlement> {
  const { tool, callContext } = run
  const ruleSet = callContext.readAppState().permissionRules
  if (ruleSet.mode === 'dontAsk') {
    return { kind: 'deny', message: dontAskRejectMessage(tool.name) }
  }
  // Security: an ask only the person can allow, where no dialog can reach
  // them (a run forked inside the session), is refused, not left pending.
  if (ask.userOnly && !ruleSet.suppressAsks && !callContext.requestToolUseConfirm) {
    return { kind: 'deny', message: autoRejectMessage(tool.name) }
  }
  if (ruleSet.suppressAsks) {
    const decision = await resolveHeadlessPermissionDecision(
      tool,
      ask.requestedInput,
      run.block.toolCallId,
      callContext,
      ask.userOnly || ruleSet.managedRulesOnly ? { allowFromHooks: false } : undefined,
    )
    return decision.behavior === 'allow'
      ? { kind: 'allow', updatedInput: decision.updatedInput ?? ask.requestedInput }
      : { kind: 'deny', message: decision.message }
  }
  // "Always allow" offers a rule only where a kept rule would stop this ask (F-13).
  const metadata = offerOnlySettlingRules(ask, ruleSet.managedRulesOnly === true)
  // The call judged afresh, as one made now would be; its own verdict runs it. Only its first
  // ask: a later one follows an answer, which may have amended the input.
  let ruled: AllowVerdict | undefined
  const recheck: OpenAskRecheck | undefined = ask === run.verdict && ruleMayAnswer(tool, ask)
    ? {
        judgedUnder: ask.resume.ruleSet,
        allowedNow: async () => {
          const verdict = await checkedByExtensions(run, await decideToolPermission(tool, run.rawInput, callContext))
          ruled = verdict.decision === 'allow' ? verdict : undefined
          return ruled !== undefined
        },
      }
    : undefined
  const resolution = await requestQueuedToolUseConfirm({
    tool,
    input: ask.requestedInput,
    message: ask.message,
    metadata,
    callRef: run.block.toolCallId,
    modelReply: run.modelReply,
    callContext,
    userOnly: ask.userOnly,
    recheck,
  })
  if (!resolution) {
    // A run forked inside the session cannot halt the session's loop, and its
    // state writes do not reach the session: refuse rather than stage nothing.
    if (callContext.agentId) {
      return { kind: 'deny', message: autoRejectMessage(tool.name) }
    }
    // No dialog installed: stage the pending entry for the banner and halt.
    callContext.writeAppState(prev => ({
      ...prev,
      pendingPermissions: {
        ...prev.pendingPermissions,
        [run.block.toolCallId]: {
          toolName: tool.name,
          summary: metadata.summary,
          suggestedRule: metadata.suggestedRule ?? tool.name,
          ...(metadata.suggestedRules ? { suggestedRules: metadata.suggestedRules } : {}),
          reason: metadata.reason,
          ...(metadata.causes ? { causes: metadata.causes } : {}),
          directory: metadata.directory,
          ...(metadata.allowRulesOffered === false ? { allowRulesOffered: false as const } : {}),
          ...(metadata.sandbox ? { sandbox: metadata.sandbox } : {}),
          ...(metadata.guard ? { guard: metadata.guard } : {}),
          suggestions: metadata.suggestions,
        },
      },
    }))
    return { kind: 'halt' }
  }
  if (resolution.behavior !== 'allow') {
    return {
      kind: 'deny',
      message: dialogRefusalMessage(tool.name, resolution),
    }
  }
  if (resolution.decidedBy === 'rule' && ruled) return { kind: 'ruled', verdict: ruled }
  return { kind: 'allow', updatedInput: resolution.updatedInput ?? ask.requestedInput }
}

/** An error tool_result for a refused call. */
export function refusalUpdate(run: AdmittedRun, content: string): DeferredMessageUpdate {
  return {
    refused: content,
    message: toolOutcomeMessage({
      content,
      callRef: run.block.toolCallId,
      modelReply: run.modelReply,
      deps: run.deps,
      toolName: run.tool.name,
      toolArgs: run.rawInput,
      toolResultData: content,
      isError: true,
    }),
  }
}

/** Stage 3: the engine's verdict. */
export async function* verdictStage(run: AdmittedRun): AsyncGenerator<DeferredMessageUpdate, StageStep> {
  run.verdict = await decideToolPermission(run.tool, run.rawInput, run.callContext)
  return 'continue'
}

/** Stage 4: `tool.check` — an extension's word on the verdict, raised before
 *  the first ask, and again when a rule change may answer an open one. */
export async function* extensionCheckStage(run: AdmittedRun): AsyncGenerator<DeferredMessageUpdate, StageStep> {
  run.verdict = await checkedByExtensions(run, run.verdict!)
  return 'continue'
}

/** `before` as the extensions leave it. Tools that halt for the user are not raised. */
async function checkedByExtensions(run: AdmittedRun, before: ToolPermissionVerdict): Promise<ToolPermissionVerdict> {
  const { tool, rawInput, callContext } = run
  const mods = callContext.options.mods
  if (!mods || !raisesToolCall(tool)) return before
  const settled = await checkToolThroughMods({
    mods,
    tool,
    input: rawInput,
    verdict: before,
    callRef: run.block.toolCallId,
    agentId: callContext.agentId ?? mods.agentId,
    approver: toolCheckApproverOf(callContext.readAppState().permissionRules),
    signal: callContext.cancelSource.signal,
    context: callContext.modCallContext,
    safetyAsk: () =>
      filePathSafetyAsk(tool, rawInput, callContext, callContext.readAppState().permissionRules, false),
  })
  // An extension that lifted a deny, or asked over one, does not answer for
  // the person either.
  return askFirstWhileSettingsUnread(
    tool,
    rawInput,
    callContext,
    assertSafetyAskStands(before, settled),
    false,
    await unreadSettingsLeftToGuard(tool, callContext),
  )
}

/** Stage 5: settle asks until the verdict is allow or deny; an allowed ask
 *  is decided again from where it stood. */
export async function* askStage(run: AdmittedRun): AsyncGenerator<DeferredMessageUpdate, StageStep> {
  let verdict = run.verdict!
  while (verdict.decision === 'ask') {
    const settlement = await settlePermissionAsk(run, verdict)
    if (settlement.kind === 'deny') {
      yield refusalUpdate(run, settlement.message)
      return 'stop'
    }
    if (settlement.kind === 'halt') {
      yield { pendingToolUse: { toolUseId: run.block.toolCallId, toolName: run.tool.name } }
      return 'stop'
    }
    if (settlement.kind === 'ruled') {
      verdict = settlement.verdict
      break
    }
    verdict = await decideToolPermission(run.tool, run.rawInput, run.callContext, {
      ...verdict.resume,
      askedInput: settlement.updatedInput,
    })
  }
  run.verdict = verdict
  return 'continue'
}

/** Stage 6: a deny becomes the model's error; an allow records the gate's
 *  answer the call runs with. */
export async function* denyGateStage(run: AdmittedRun): AsyncGenerator<DeferredMessageUpdate, StageStep> {
  const verdict = run.verdict!
  if (verdict.decision === 'deny') {
    if (verdict.log) traceLine(verdict.log, { level: 'info' })
    yield refusalUpdate(run, verdict.message)
    return 'stop'
  }
  if (verdict.decision === 'allow') run.gateVerdict = verdict.permissionResult
  return 'continue'
}
