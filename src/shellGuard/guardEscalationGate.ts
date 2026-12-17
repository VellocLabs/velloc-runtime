/**
 * Security: the write guard's escalation ask in the permission gate (F-45
 * G27). A shell call carrying `unconfined` and a reason, that would run
 * guarded, becomes one ask: run once unguarded, allow the refused path's
 * folder (for the session or in the user settings) and run guarded, or deny.
 * The folder choice is left out when the folder is too wide to allow.
 * The ask shows the runtime's record of the refused paths, never text the
 * model wrote beyond its one-line reason. A deny is never lifted.
 */
import type { ToolContract } from '../toolkit/toolContract'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import type { PermissionAskResume, ToolPermissionVerdict } from '../toolkit/run/toolPermissionGate'
import type { ShellAdmission } from '../permissions/confinementPolicy'
import { UNCONFINED_ARG, readUnconfinedRequest } from '../permissions/unconfinedRequest'
import { approvalPromptText } from '../permissions/ruleEngine'
import {
  currentSandboxView,
  sandboxInEffect,
  sessionWorkspaceRoot,
  shellOfTool,
  type SandboxScope,
} from '../shellSandbox/shellCallConfinement'
import { isGuardedAdmission } from './guardCallPlan'
import { isGuardFolderTooWide } from './guardDefaults'
import { currentGuardEnvironment } from './guardEnvironmentHolder'
import { guardFolderOf, recalledGuardRefusals } from './guardEscalation'
import { guardFolderKey } from './guardRuleForm'

/** Whether a session's shell tool takes the escalation arguments. */
function takesEscalation(tool: ToolContract): boolean {
  const properties = (tool.argsSchema as { properties?: Record<string, unknown> } | undefined)?.properties
  return shellOfTool(tool.name) !== undefined && properties?.[UNCONFINED_ARG] !== undefined
}

/**
 * Security: the folder the ask offers to allow for a refused path, or
 * undefined when that folder is too wide to offer: the user profile, a
 * folder holding credentials or shell profiles, a system folder. Such a
 * write can still run once unguarded.
 */
function offeredFolder(refusedPath: string): string | undefined {
  const folder = guardFolderOf(refusedPath)
  return folder && !isGuardFolderTooWide(folder, currentGuardEnvironment()) ? folder : undefined
}

/**
 * The verdict after a shell call's escalation arguments are read for the
 * write guard. With the sandbox in effect the sandbox's own reading stands;
 * on a resumed ask the person has answered and nothing is asked again.
 */
export function guardEscalation(
  tool: ToolContract,
  rawInput: Record<string, unknown>,
  callContext: ToolCallContext,
  verdict: ToolPermissionVerdict,
  resumed: boolean,
  view: SandboxScope = currentSandboxView(),
): ToolPermissionVerdict {
  if (resumed || verdict.decision === 'deny' || !takesEscalation(tool)) return verdict
  if (sandboxInEffect(view, sessionWorkspaceRoot(callContext.options))) return verdict
  const ruleSet = callContext.readAppState().permissionRules
  const guarded = verdict.decision === 'allow' && isGuardedAdmission(ruleSet.mode, verdict.admission)
  const request = readUnconfinedRequest(rawInput, {
    enabled: true,
    decision: { kind: 'run', level: guarded ? 'workspace-write' : 'none' },
  })
  if (request.kind === 'invalid') return { decision: 'deny', message: request.message, reason: request.message }
  if (request.kind !== 'ask' || verdict.decision !== 'allow') return verdict
  const command = typeof rawInput.command === 'string' ? rawInput.command : ''
  const refused = recalledGuardRefusals(callContext.options.sessionId || undefined, command)
  const offered = refused?.[0] ? offeredFolder(refused[0]) : undefined
  // A folder already allowed cannot be added again, so a resume could not tell the answer apart from Run once.
  const folder = offered && !(ruleSet.guardFolders ?? []).some(f => guardFolderKey(f) === guardFolderKey(offered)) ? offered : undefined
  const message = approvalPromptText(tool.name, { type: 'guardOverride' })
  return {
    decision: 'ask',
    requestedInput: verdict.updatedInput,
    message,
    metadata: {
      summary: command,
      reason: 'guardOverride',
      allowRulesOffered: false,
      guard: {
        unconfinedReason: request.reason,
        ...(refused ? { refused: [...refused] } : {}),
        ...(folder ? { folder } : {}),
      },
    },
    safety: false,
    resume: { stage: 'guard', ruleSet, ...(folder ? { guardFolder: folder } : {}) },
    reason: message,
  }
}

/**
 * How an allowed ask runs. A `guard` ask whose folder the answer added to
 * the session runs guarded; every other allowed ask runs as the person
 * approved it, unguarded.
 */
export function resumeAdmission(after: PermissionAskResume, callContext: ToolCallContext): ShellAdmission {
  if (after.stage !== 'guard' || !after.guardFolder) return 'personApproved'
  const key = guardFolderKey(after.guardFolder)
  const has = (folders: readonly string[] | undefined) => (folders ?? []).some(folder => guardFolderKey(folder) === key)
  const now = callContext.readAppState().permissionRules.guardFolders
  return has(now) && !has(after.ruleSet.guardFolders) ? 'guardAutoRun' : 'personApproved'
}
