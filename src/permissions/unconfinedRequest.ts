/**
 * Contract: the two arguments by which a shell call asks to run unconfined,
 * and the check made on them before anything runs (F-44). With the setting
 * off they are ignored. `unconfined: true` and a non-blank `unconfined_reason`
 * travel together; one without the other is an invalid call that runs
 * nothing and asks nobody. A valid request on a call that runs at `none`
 * anyway asks nothing. Pure.
 */
import type { ConfinementDecision } from './confinementPolicy'

/** The boolean argument that asks for an unconfined run. */
export const UNCONFINED_ARG = 'unconfined'
/** The argument holding the one-sentence reason shown to the person. */
export const UNCONFINED_REASON_ARG = 'unconfined_reason'

export type UnconfinedRequest =
  /** No request: an ordinary call. */
  | { kind: 'absent' }
  /** Malformed; `message` is the tool result the model reads. */
  | { kind: 'invalid'; message: string }
  /** Well-formed, but the call runs unconfined anyway: run it as decided. */
  | { kind: 'noop' }
  /** Well-formed: ask the person, showing `reason` on one line. */
  | { kind: 'ask'; reason: string }

const TOGETHER =
  `\`${UNCONFINED_ARG}\` and \`${UNCONFINED_REASON_ARG}\` go together: ` +
  `set \`${UNCONFINED_ARG}\` to true and give \`${UNCONFINED_REASON_ARG}\` one sentence saying why ` +
  `the command has to write where it is not allowed. The command did not run.`

const invalid = (problem: string): UnconfinedRequest => ({ kind: 'invalid', message: `${problem} ${TOGETHER}` })

/**
 * Reads the request off a shell call's input. `decision` is what the call
 * would get without it.
 * Security: the reason is model-written text shown to the person, so it is
 * folded onto one line.
 */
export function readUnconfinedRequest(
  input: Readonly<Record<string, unknown>>,
  options: { enabled: boolean; decision: ConfinementDecision },
): UnconfinedRequest {
  if (!options.enabled) return { kind: 'absent' }
  const flag = input[UNCONFINED_ARG]
  const reason = input[UNCONFINED_REASON_ARG]
  const flagGiven = flag !== undefined && flag !== null
  const blankReason = typeof reason === 'string' && reason.trim() === ''
  // A blank reason beside a flag that is not true is an unused field, not a request.
  const reasonGiven = reason !== undefined && reason !== null && !(blankReason && flag !== true)

  if (!flagGiven && !reasonGiven) return { kind: 'absent' }
  if (flagGiven && typeof flag !== 'boolean') return invalid(`\`${UNCONFINED_ARG}\` must be true or false.`)
  if (reasonGiven && typeof reason !== 'string') return invalid(`\`${UNCONFINED_REASON_ARG}\` must be text.`)
  if (flag !== true) {
    if (!reasonGiven) return { kind: 'absent' }
    return invalid(`\`${UNCONFINED_REASON_ARG}\` was given without \`${UNCONFINED_ARG}\` set to true.`)
  }
  const oneLine = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim() : ''
  if (oneLine === '') {
    return invalid(`\`${UNCONFINED_ARG}\` was set without a reason in \`${UNCONFINED_REASON_ARG}\`.`)
  }
  const { decision } = options
  if (decision.kind === 'run' && decision.level === 'none') return { kind: 'noop' }
  return { kind: 'ask', reason: oneLine }
}
