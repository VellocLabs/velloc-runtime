/**
 * Contract: what the sandbox means for one shell call (F-44). `planShellCall`
 * turns the call's admission into one of three plans: run unconfined, run
 * confined with the policy the host is handed, or do not run. `finishShellCall`
 * adds the confinement facts to the result and, after a sandbox denial, the
 * note the model reads.
 * Where the sandbox is not in effect for the call's project
 * (`sandboxInEffect`) the call runs as with the setting off.
 * Security: a call admitted as confined never runs unconfined: a host that
 * does not take the policy, a workspace that does not become ready and a
 * missing session each refuse it, and a call the auto-run admitted is refused
 * wherever the sandbox is not in effect.
 */
import type { BridgeConfinementPolicy, BridgeConfinementShape } from '../browser/bridge/protocol/confinement'
import type { ConfinementBackend, ConfinementLevel } from '../permissions/confinementBackend'
import { EXEC_CONFINEMENT_PRIMITIVE } from '../browser/bridge/protocol/confinement'
import { hostServesPrimitive } from '../models/drivers/hostPrimitives'
import {
  decideConfinement,
  type ConfinementDecision,
  type ShellAdmission,
} from '../permissions/confinementPolicy'
import { classifySandboxDenial, sandboxDenialNote } from '../permissions/sandboxDenial'
import { UNCONFINED_ARG, UNCONFINED_REASON_ARG } from '../permissions/unconfinedRequest'
import { nativizeForHost } from '../utils/hostPathForm'
import type { ShellKind } from '../utils/shellWords'
import { currentShellSandboxService } from './shellSandboxHolder'
import type { WorkspaceStanding, WorkspaceWait } from './ShellSandboxService'

/** What a shell result records about its confinement. */
export type ConfinementFacts = {
  level: ConfinementLevel
  /** The sandbox stopped an operation of the command. */
  denied: boolean
  /** The sandbox could not be set up, so the command did not run. */
  setupFailed: boolean
}

/** The setting, the backend and the workspaces, as a call reads them. */
export type SandboxView = {
  /** The setting. */
  enabled: boolean
  backend: ConfinementBackend | undefined
  /** Whether the host takes a policy on a shell call. */
  hostConfines: boolean
  standing(root: string): WorkspaceStanding
  whenReady(root: string, signal?: AbortSignal, sessionId?: string): Promise<WorkspaceWait>
  /** The shape a confined call asks for; undefined for a host that lists no shapes. */
  callShape(): BridgeConfinementShape | undefined
  /** Prepares `root` again after the host refused a call on it as not prepared for the call's shape. */
  reprepare(root: string, signal?: AbortSignal, sessionId?: string): Promise<WorkspaceWait>
}

/** What deciding, as opposed to running, a call reads of the view. */
export type SandboxScope = Pick<SandboxView, 'enabled' | 'backend' | 'hostConfines' | 'standing'>

const SANDBOX_OFF: SandboxView = {
  enabled: false,
  backend: undefined,
  hostConfines: false,
  standing: () => 'unknown',
  whenReady: async () => ({ ready: false, reason: 'unavailable' }),
  callShape: () => undefined,
  reprepare: async () => ({ ready: false, reason: 'unavailable' }),
}

/** The realm's sandbox; off where no service is installed. */
export function currentSandboxView(): SandboxView {
  const service = currentShellSandboxService()
  if (!service) return SANDBOX_OFF
  return {
    enabled: service.isEnabled(),
    backend: service.backendDescription(),
    hostConfines: hostServesPrimitive(EXEC_CONFINEMENT_PRIMITIVE),
    standing: root => service.standing(root),
    whenReady: (root, signal, sessionId) => service.whenReady(root, signal, sessionId),
    callShape: () => service.confinementRequest().shape,
    reprepare: (root, signal, sessionId) => service.reprepare(root, signal, sessionId),
  }
}

/** A session's project folder in the host's form, as the sandbox names a workspace; undefined without one. */
export function sessionWorkspaceRoot(options: { projectRoot?: string | null; cwd: string }): string | undefined {
  return options.projectRoot ? nativizeForHost(options.projectRoot, options.cwd) : undefined
}

const USABLE_STANDINGS: ReadonlySet<WorkspaceStanding> = new Set(['ready', 'preparing', 'pending'])

/**
 * Whether the sandbox is in effect for a session whose project is
 * `workspaceRoot`: the setting is on, the backend can hold a command to a
 * workspace, the host takes the policy, and the project is prepared, being
 * prepared or about to be. Where it is not, the session behaves as with the
 * setting off.
 */
export function sandboxInEffect(view: SandboxScope, workspaceRoot: string | undefined): boolean {
  if (!view.enabled || !view.hostConfines || !workspaceRoot) return false
  if (!view.backend?.available || !view.backend.levels.includes('workspace-write')) return false
  return USABLE_STANDINGS.has(view.standing(workspaceRoot))
}

const SHELL_OF_TOOL: Readonly<Record<string, ShellKind>> = { Bash: 'bash', PowerShell: 'powershell' }

/** The shell a shell tool runs its calls through, or undefined for any other tool. */
export function shellOfTool(toolName: string): ShellKind | undefined {
  return SHELL_OF_TOOL[toolName]
}

/** Whether `tool` is a shell tool as a session built with the sandbox in effect has it: with the escalation arguments. */
export function isSandboxedShellTool(tool: { name: string; argsSchema?: { properties?: Record<string, unknown> } }): boolean {
  return shellOfTool(tool.name) !== undefined && tool.argsSchema?.properties?.[UNCONFINED_ARG] !== undefined
}

/**
 * The host's shell name as the prompt's environment may state it: the name of
 * the shell the Bash tool runs. Withheld from a session the sandbox withdrew
 * that tool from, one whose shell tools are sandboxed and include no Bash, so
 * the prompt names only a shell the model can use.
 */
export function promptShellUnderSandbox(
  shell: string | undefined,
  tools: ReadonlyArray<{ name: string; argsSchema?: { properties?: Record<string, unknown> } }>,
): string | undefined {
  const withdrawn = tools.some(isSandboxedShellTool) && !tools.some(tool => shellOfTool(tool.name) === 'bash')
  return withdrawn ? undefined : shell
}

/**
 * The level decision for an allowed call of `toolName`, admitted as
 * `admission`, in a session whose project is `workspaceRoot`.
 */
export function decideShellCall(
  view: SandboxScope,
  toolName: string,
  mode: string | undefined,
  admission: ShellAdmission,
  workspaceRoot: string | undefined,
): ConfinementDecision {
  const shell = shellOfTool(toolName)
  if (!shell) return { kind: 'run', level: 'none' }
  return decideConfinement({
    inEffect: sandboxInEffect(view, workspaceRoot),
    mode,
    admission,
    shell,
    backend: view.backend,
  })
}

export type ShellCallPlan =
  /** Run as without the feature. `facts` is absent while the sandbox is not in effect. */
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
  /** The host refused this call's first start as not prepared for its shape: prepare the root again first. */
  reprepare?: boolean
}

const SETUP_FAILED: ConfinementFacts = { level: 'workspace-write', denied: false, setupFailed: true }

const REFUSAL_CAUSE: Readonly<Record<string, string>> = {
  'not-in-effect': 'the sandbox is no longer in use for this project',
  declined: 'the sandbox is no longer in use for this project',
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
    `If the command is needed, call this tool again with the same command: it is then decided afresh, and the user may be asked. ` +
    `If it is refused in the same way, add \`${UNCONFINED_ARG}\` set to true and ` +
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
  const decision = decideShellCall(view, query.toolName, query.mode, query.admission ?? 'other', query.workspaceRoot)
  if (decision.kind === 'refuse') return refused(decision.reason, view.backend?.unavailableReason)
  if (decision.level === 'none') {
    return sandboxInEffect(view, query.workspaceRoot)
      ? { kind: 'unconfined', facts: { level: 'none', denied: false, setupFailed: false } }
      : { kind: 'unconfined' }
  }
  if (!query.hostTakesPolicy) return refused('host-cannot-confine')
  if (!query.sessionId) return refused('no-session')
  if (!query.workspaceRoot) return refused('no-workspace')
  const wait = query.reprepare
    ? await view.reprepare(query.workspaceRoot, query.signal, query.sessionId)
    : await view.whenReady(query.workspaceRoot, query.signal, query.sessionId)
  if (!wait.ready) return refused(wait.reason)
  // Read after the wait: a shape changed while it lasted is the one the root was prepared for.
  const shape = view.callShape()
  return {
    kind: 'confined',
    policy: {
      level: decision.level,
      workspace_root: query.workspaceRoot,
      session_id: query.sessionId,
      ...(shape ? { shape } : {}),
    },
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
const HOST_SETUP_FAILURE =
  /\b(CONFINEMENT_SETUP_FAILED|CONFINEMENT_UNAVAILABLE|WORKSPACE_NOT_PREPARED|WORKSPACE_SHAPE_MISMATCH)\b/

/**
 * The codes of a start refused because the root is not prepared for the
 * call's shape: prepared in another shape, or its entries moved by another
 * tool. The runtime prepares the root again and starts the call once more.
 */
const REPREPARE_CODES: ReadonlySet<string> = new Set(['WORKSPACE_NOT_PREPARED', 'WORKSPACE_SHAPE_MISMATCH'])

/** Whether a host refusal code asks for the root to be prepared again. */
export function refusalNeedsReprepare(code: string | undefined): boolean {
  return code !== undefined && REPREPARE_CODES.has(code)
}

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
  /** The denial named a path under the workspace root. */
  insideWorkspace?: true
}

/** The facts of a finished call and, for a sandbox-denied one, its note. */
export function finishShellCall(
  plan: { kind: ShellCallPlan['kind']; facts: ConfinementFacts; policy?: { workspace_root: string } },
  backend: ConfinementBackend | undefined,
  run: FinishedShellCall | undefined,
): FinishedConfinement {
  if (plan.kind !== 'confined' || !backend || !run) return { facts: plan.facts }
  const denial = classifySandboxDenial(
    { exitCode: run.exitCode, stderr: run.errorOutput, level: plan.facts.level, workspaceRoot: plan.policy?.workspace_root },
    backend,
  )
  if (!denial.denied) return { facts: plan.facts }
  return {
    facts: { ...plan.facts, denied: true },
    note: sandboxDenialNote(denial),
    deniedLine: denial.line,
    ...(denial.insideWorkspace ? { insideWorkspace: true as const } : {}),
  }
}

const DENIALS_KEPT = 200
const deniedLines = new Map<string, string>()
/** The remembered denials that named a path under the workspace root. */
const deniedInsideWorkspace = new Set<string>()
const denialKey = (sessionId: string, command: string): string => `${sessionId}\u0000${command}`

/** Remembers the denied line of a sandbox-denied command; the oldest entry goes first. */
export function rememberSandboxDenial(
  sessionId: string | undefined,
  command: string,
  line: string,
  insideWorkspace = false,
): void {
  if (!sessionId || !command) return
  const key = denialKey(sessionId, command)
  deniedLines.delete(key)
  deniedLines.set(key, line)
  if (insideWorkspace) deniedInsideWorkspace.add(key)
  else deniedInsideWorkspace.delete(key)
  if (deniedLines.size > DENIALS_KEPT) {
    const oldest = deniedLines.keys().next().value as string
    deniedLines.delete(oldest)
    deniedInsideWorkspace.delete(oldest)
  }
}

/** Whether the remembered denial of `command` named a path under the workspace root. */
export function recalledDenialInsideWorkspace(sessionId: string | undefined, command: string): boolean {
  return sessionId !== undefined && deniedInsideWorkspace.has(denialKey(sessionId, command))
}

/** The denied line of the last sandbox-denied run of `command` in the session, if any. */
export function recalledSandboxDenial(sessionId: string | undefined, command: string): string | undefined {
  return sessionId ? deniedLines.get(denialKey(sessionId, command)) : undefined
}

/** Test seam: forget every remembered denial. */
export function forgetSandboxDenialsForTesting(): void {
  deniedLines.clear()
  deniedInsideWorkspace.clear()
}
