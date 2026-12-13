/**
 * Contract: what the sandbox means for one shell call (F-44). `planShellCall`
 * turns the call's admission into one of three plans: run unconfined, run
 * confined with the policy the host is handed, or do not run. `finishShellCall`
 * adds the confinement facts to the result and, after a sandbox denial, the
 * note the model reads.
 * Security: fails closed. A call the policy confines never runs unconfined:
 * a missing backend, a host that does not take a policy, a workspace that is
 * not ready and a missing session each refuse the call.
 */
import type { BridgeConfinementPolicy } from '../browser/bridge/protocol/confinement'
import type { ConfinementBackend, ConfinementLevel } from '../permissions/confinementBackend'
import {
  decideConfinement,
  isShellToolOffered,
  type ConfinementDecision,
  type ShellAdmission,
} from '../permissions/confinementPolicy'
import { classifySandboxDenial, sandboxDenialNote } from '../permissions/sandboxDenial'
import { UNCONFINED_ARG, UNCONFINED_REASON_ARG } from '../permissions/unconfinedRequest'
import type { ShellKind } from '../utils/shellWords'
import { currentShellSandboxService } from './shellSandboxHolder'
import type { WorkspaceWait } from './ShellSandboxService'

/** What a shell result records about its confinement. */
export type ConfinementFacts = {
  level: ConfinementLevel
  /** The sandbox stopped an operation of the command. */
  denied: boolean
  /** The sandbox could not be set up, so the command did not run. */
  setupFailed: boolean
}

/** The setting and the backend, as a call reads them. */
export type SandboxView = {
  enabled: boolean
  backend: ConfinementBackend | undefined
  whenReady(root: string, signal?: AbortSignal, sessionId?: string): Promise<WorkspaceWait>
}

const SANDBOX_OFF: SandboxView = {
  enabled: false,
  backend: undefined,
  whenReady: async () => ({ ready: false, reason: 'unavailable' }),
}

/** The realm's sandbox; off where no service is installed. */
export function currentSandboxView(): SandboxView {
  const service = currentShellSandboxService()
  if (!service) return SANDBOX_OFF
  return {
    enabled: service.isEnabled(),
    backend: service.backendDescription(),
    whenReady: (root, signal, sessionId) => service.whenReady(root, signal, sessionId),
  }
}

const SHELL_OF_TOOL: Readonly<Record<string, ShellKind>> = { Bash: 'bash', PowerShell: 'powershell' }

/** The shell a shell tool runs its calls through, or undefined for any other tool. */
export function shellOfTool(toolName: string): ShellKind | undefined {
  return SHELL_OF_TOOL[toolName]
}

/**
 * The host's shell name as the prompt's environment may state it: the name of
 * the shell the Bash tool runs. Withheld while the setting is on and that
 * tool is hidden, so the prompt names only a shell the model can use.
 */
export function promptShellUnderSandbox(
  shell: string | undefined,
  view: Pick<SandboxView, 'enabled' | 'backend'> = currentSandboxView(),
): string | undefined {
  if (!view.enabled) return shell
  return isShellToolOffered({ enabled: true, backend: view.backend, shell: 'bash' }) ? shell : undefined
}

/** The level decision for an allowed call of `toolName`, admitted as `admission`. */
export function decideShellCall(
  view: Pick<SandboxView, 'enabled' | 'backend'>,
  toolName: string,
  mode: string | undefined,
  admission: ShellAdmission,
): ConfinementDecision {
  const shell = shellOfTool(toolName)
  if (!shell) return { kind: 'run', level: 'none' }
  return decideConfinement({ enabled: view.enabled, mode, admission, shell, backend: view.backend })
}

export type ShellCallPlan =
  /** Run as without the feature. `facts` is absent while the setting is off. */
  | { kind: 'unconfined'; facts?: ConfinementFacts }
  | { kind: 'confined'; policy: BridgeConfinementPolicy; facts: ConfinementFacts }
  /** Do not run; `text` is the result the model reads. */
  | { kind: 'refused'; text: string; facts: ConfinementFacts }

export type ShellCallQuery = {
  toolName: string
  mode: string | undefined
  /** Absent: nothing recorded how the call was admitted. */
  admission: ShellAdmission | undefined
  sessionId: string | undefined
  /** The session's project root, host-native. */
  workspaceRoot: string | undefined
  /** Whether the host takes a policy on the call about to be made. */
  hostTakesPolicy: boolean
  signal?: AbortSignal
}

const SETUP_FAILED: ConfinementFacts = { level: 'workspace-write', denied: false, setupFailed: true }

const REFUSAL_CAUSE: Readonly<Record<string, string>> = {
  'backend-unavailable': 'this machine has no sandbox that can confine a command',
  'level-unsupported': 'the sandbox on this machine cannot hold a command to the workspace',
  'shell-not-confined': 'the sandbox on this machine cannot confine this shell',
  'host-cannot-confine': 'this version of the app cannot start a confined command',
  'no-session': 'the call belongs to no session',
  'no-workspace': 'the session has no project folder',
  stopped: 'the wait for the workspace to be prepared was stopped',
}

/**
 * The result of a call the sandbox could not be set up for. Model-facing;
 * worded apart from a sandbox denial and from a permission refusal.
 */
export function sandboxSetupFailedText(cause: string, detail?: string): string {
  const why = REFUSAL_CAUSE[cause] ?? `the workspace could not be prepared (${cause})`
  return (
    `[sandbox] The command was not run. It would have run inside the sandbox, and the sandbox could not be set up: ${why}` +
    `${detail ? ` (${detail})` : ''}. Nothing was started and nothing was changed. ` +
    `If the command is needed, call this tool again with the same command, \`${UNCONFINED_ARG}\` set to true and ` +
    `\`${UNCONFINED_REASON_ARG}\` set to one sentence saying why. That asks the user; the command runs outside the sandbox only if they approve.`
  )
}

const refused = (cause: string, detail?: string): ShellCallPlan => ({
  kind: 'refused',
  text: sandboxSetupFailedText(cause, detail),
  facts: SETUP_FAILED,
})

/** The plan for one allowed shell call. Waits for the workspace when the call is confined. */
export async function planShellCall(view: SandboxView, query: ShellCallQuery): Promise<ShellCallPlan> {
  if (!view.enabled) return { kind: 'unconfined' }
  const decision = decideShellCall(view, query.toolName, query.mode, query.admission ?? 'other')
  if (decision.kind === 'refuse') return refused(decision.reason, view.backend?.unavailableReason)
  if (decision.level === 'none') {
    return { kind: 'unconfined', facts: { level: 'none', denied: false, setupFailed: false } }
  }
  if (!query.hostTakesPolicy) return refused('host-cannot-confine')
  if (!query.sessionId) return refused('no-session')
  if (!query.workspaceRoot) return refused('no-workspace')
  const wait = await view.whenReady(query.workspaceRoot, query.signal, query.sessionId)
  if (!wait.ready) return refused(wait.reason)
  return {
    kind: 'confined',
    policy: { level: decision.level, workspace_root: query.workspaceRoot, session_id: query.sessionId },
    facts: { level: decision.level, denied: false, setupFailed: false },
  }
}

/** A shell call's input without the two escalation arguments, which never reach the host. */
export function withoutUnconfinedArgs<T extends Record<string, unknown>>(input: T): T {
  if (!(UNCONFINED_ARG in input) && !(UNCONFINED_REASON_ARG in input)) return input
  const { [UNCONFINED_ARG]: _flag, [UNCONFINED_REASON_ARG]: _reason, ...rest } = input
  return rest as T
}

/** The host's codes for a confined start it refused. */
const HOST_SETUP_FAILURE = /\b(CONFINEMENT_SETUP_FAILED|CONFINEMENT_UNAVAILABLE|WORKSPACE_NOT_PREPARED)\b/

/** The host code in `text` that says a confined start was refused, or undefined. */
export function hostSetupFailureCode(text: string): string | undefined {
  return HOST_SETUP_FAILURE.exec(text)?.[1]
}

/** A finished run, as far as the denial check reads it. */
export type FinishedShellCall = {
  exitCode: number | null | undefined
  /** The error stream, or the whole output where the streams are one. */
  errorOutput: string
}

export type FinishedConfinement = {
  facts: ConfinementFacts
  /** The note to append to the model's result, when the run was sandbox-denied. */
  note?: string
  /** The denied line, kept for a later escalation ask. */
  deniedLine?: string
}

/** The facts of a finished call and, for a sandbox-denied one, its note. */
export function finishShellCall(
  plan: { kind: ShellCallPlan['kind']; facts: ConfinementFacts },
  backend: ConfinementBackend | undefined,
  run: FinishedShellCall | undefined,
): FinishedConfinement {
  if (plan.kind !== 'confined' || !backend || !run) return { facts: plan.facts }
  const denial = classifySandboxDenial(
    { exitCode: run.exitCode, stderr: run.errorOutput, level: plan.facts.level },
    backend,
  )
  if (!denial.denied) return { facts: plan.facts }
  return { facts: { ...plan.facts, denied: true }, note: sandboxDenialNote(denial), deniedLine: denial.line }
}

const DENIALS_KEPT = 200
const deniedLines = new Map<string, string>()
const denialKey = (sessionId: string, command: string): string => `${sessionId}\u0000${command}`

/** Remembers the denied line of a sandbox-denied command; the oldest entry goes first. */
export function rememberSandboxDenial(sessionId: string | undefined, command: string, line: string): void {
  if (!sessionId || !command) return
  const key = denialKey(sessionId, command)
  deniedLines.delete(key)
  deniedLines.set(key, line)
  if (deniedLines.size > DENIALS_KEPT) deniedLines.delete(deniedLines.keys().next().value as string)
}

/** The denied line of the last sandbox-denied run of `command` in the session, if any. */
export function recalledSandboxDenial(sessionId: string | undefined, command: string): string | undefined {
  return sessionId ? deniedLines.get(denialKey(sessionId, command)) : undefined
}

/** Test seam: forget every remembered denial. */
export function forgetSandboxDenialsForTesting(): void {
  deniedLines.clear()
}
