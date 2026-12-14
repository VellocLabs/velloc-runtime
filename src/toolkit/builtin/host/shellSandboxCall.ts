/**
 * The sandbox around one Bash / PowerShell call (F-44): the plan the call
 * runs under, and its result with the confinement facts and, after a sandbox
 * denial, the note. With the setting off nothing here changes a call or a
 * result.
 */
import {
  EXEC_CONFINEMENT_PRIMITIVE,
  SPAWN_CONFINEMENT_PRIMITIVE,
  type BridgeConfinementPolicy,
} from '../../../browser/bridge/protocol/confinement'
import { hostServesPrimitive } from '../../../models/drivers/hostPrimitives'
import type { ShellAdmission } from '../../../permissions/confinementPolicy'
import {
  finishShellCall,
  hostSetupFailureCode,
  planShellCall,
  refusalNeedsReprepare,
  rememberSandboxDenial,
  sandboxSetupFailedText,
  type ConfinementFacts,
  type FinishedShellCall,
  type SandboxView,
  type ShellCallPlan,
} from '../../../shellSandbox/shellCallConfinement'
import { readShellStreams } from './resultText'

export type ShellSandboxCall = {
  view: SandboxView
  toolName: string
  mode: string | undefined
  admission: ShellAdmission | undefined
  sessionId: string | undefined
  /** The session's project root, host-native. */
  workspaceRoot: string | undefined
  /** The call goes out as a persistent spawn, not through the host's shell tool. */
  viaSpawn: boolean
  signal?: AbortSignal
  hostServes?: (primitive: string) => boolean
  /** Prepare the workspace again before planning: the host refused the call as not prepared for its shape. */
  reprepare?: boolean
}

/** The plan for the call; a confined one has waited for its workspace. */
export function planHostShellCall(call: ShellSandboxCall): Promise<ShellCallPlan> {
  const serves = call.hostServes ?? hostServesPrimitive
  return planShellCall(call.view, {
    toolName: call.toolName,
    mode: call.mode,
    admission: call.admission,
    sessionId: call.sessionId,
    workspaceRoot: call.workspaceRoot,
    hostTakesPolicy: serves(call.viaSpawn ? SPAWN_CONFINEMENT_PRIMITIVE : EXEC_CONFINEMENT_PRIMITIVE),
    signal: call.signal,
    ...(call.reprepare ? { reprepare: true } : {}),
  })
}

/** A started call: the plan it ran under and the host's answer; or the result of a call that did not run. */
export type ShellCallStart<T> = { plan: ShellCallPlan | null; raw: T } | { refused: Record<string, unknown> }

/**
 * Starts a planned call with `start`. When the host refuses a confined start
 * because the root is not prepared for the call's shape, the root is prepared
 * again (with the progress and waiting of any preparation) and the call
 * started once more under a fresh plan. Security: a call admitted as confined
 * is never started without a policy here; a root that cannot be prepared
 * ends the call refused. A thrown failure that is not such a refusal is
 * rethrown for the caller to read against the plan it planned.
 */
export async function startShellCall<T>(
  call: ShellSandboxCall,
  plan: ShellCallPlan | null,
  start: (policy: BridgeConfinementPolicy | undefined) => Promise<T>,
  answerOf: (raw: T) => unknown,
): Promise<ShellCallStart<T>> {
  const policyOf = (planned: ShellCallPlan | null) => (planned?.kind === 'confined' ? planned.policy : undefined)
  const attempt = async (planned: ShellCallPlan | null): Promise<{ raw: T } | { error: unknown }> => {
    try {
      return { raw: await start(policyOf(planned)) }
    } catch (error) {
      return { error }
    }
  }
  const first = await attempt(plan)
  const firstFailure = 'error' in first ? first.error : answerOf(first.raw)
  const code = plan?.kind === 'confined' ? hostSetupFailureCode(failureCodes(firstFailure)) : undefined
  if (plan?.kind !== 'confined' || !refusalNeedsReprepare(code)) {
    if ('error' in first) throw first.error
    return { plan, raw: first.raw }
  }
  const again = await planHostShellCall({ ...call, reprepare: true })
  if (again.kind !== 'confined') {
    const text = again.kind === 'refused' ? again.text : sandboxSetupFailedText(code as string)
    return { refused: setupFailedResult(text, { ...plan.facts, setupFailed: true }) }
  }
  const second = await attempt(again)
  if ('error' in second) {
    const refusedAgain = hostRefusedStart(again, second.error)
    if (refusedAgain) return { refused: refusedAgain }
    throw second.error
  }
  return { plan: again, raw: second.raw }
}

/**
 * A shell call's host args with the plan's policy. Args that name no policy
 * and get none are returned as they came. Security: a `confinement` in the
 * model's own args is dropped, with the setting on or off; only the plan
 * sets it.
 */
export function withConfinement(
  args: Record<string, unknown>,
  policy: BridgeConfinementPolicy | undefined,
): Record<string, unknown> {
  if (!('confinement' in args) && !policy) return args
  const { confinement: _fromModel, ...rest } = args
  return policy ? { ...rest, confinement: policy } : rest
}

/** The result of a call that did not run because the sandbox could not be set up. */
export function setupFailedResult(text: string, facts: ConfinementFacts): Record<string, unknown> {
  return { output: text, exit_code: 1, confinement: facts }
}

/**
 * The setup-failed result for a confined start the host refused with one of
 * its codes, or undefined. `failure` is a thrown error or the host's
 * structured answer; only its code fields are read, never the command's output.
 */
export function hostRefusedStart(plan: ShellCallPlan | null, failure: unknown): Record<string, unknown> | undefined {
  if (plan?.kind !== 'confined') return undefined
  const code = hostSetupFailureCode(failureCodes(failure))
  if (!code) return undefined
  return setupFailedResult(sandboxSetupFailedText(code), { ...plan.facts, setupFailed: true })
}

const CODE_FIELDS = ['code', 'service_code'] as const

/** The code a failure names: an error's `code` or the `<CODE>:` its message opens with, or an answer's code fields. */
function failureCodes(failure: unknown): string {
  if (failure instanceof Error) {
    const code = (failure as { code?: unknown }).code
    return `${typeof code === 'string' ? code : ''} ${failure.message.split(':', 1)[0] ?? ''}`
  }
  if (!isRecord(failure)) return ''
  const error = isRecord(failure.error) ? failure.error : undefined
  const holders = [failure, error, failure.params, error?.params].filter(isRecord)
  return holders
    .flatMap(holder => CODE_FIELDS.map(field => holder[field]))
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * `data` (the result the tool returns) with the plan's confinement facts,
 * and with the denial note after the command's own output when the run was
 * sandbox-denied. `raw` is the host's structured answer, when there is one.
 * A plan without facts (the setting is off) returns `data` itself.
 */
export function withConfinementResult(
  data: unknown,
  raw: unknown,
  plan: ShellCallPlan | null,
  view: Pick<SandboxView, 'backend'>,
  record: { sessionId: string | undefined; command: unknown },
): unknown {
  if (!plan || plan.kind === 'refused' || !plan.facts) return data
  let run: FinishedShellCall | undefined
  if (isRecord(data) && typeof data.exit_code === 'number' && typeof data.output === 'string') {
    run = { exitCode: data.exit_code, errorOutput: data.output }
  } else {
    const streams = readShellStreams(raw)
    if (streams) run = { exitCode: streams.exitCode, errorOutput: streams.stderr }
  }
  const finished = finishShellCall(
    { kind: plan.kind, facts: plan.facts, ...(plan.kind === 'confined' ? { policy: plan.policy } : {}) },
    view.backend,
    run,
  )
  if (finished.deniedLine && typeof record.command === 'string') {
    rememberSandboxDenial(record.sessionId, record.command, finished.deniedLine, finished.insideWorkspace === true)
  }
  if (typeof data === 'string') return finished.note ? `${data}\n\n${finished.note}` : data
  if (!isRecord(data)) return data
  return {
    ...data,
    ...(finished.note && typeof data.output === 'string' ? { output: `${data.output}\n\n${finished.note}` } : {}),
    confinement: finished.facts,
  }
}
