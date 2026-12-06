/**
 * Model-facing denial texts for permission refusals.
 *
 * These are the strings the MODEL sees as the `tool_result` when a permission
 * check refuses a call, so their wording is load-bearing: the workaround
 * guidance is what keeps the model from either giving up silently or brute
 * -forcing around the denial.
 */

export const REFUSAL_NEXT_STEP_HINT =
  `IMPORTANT: You *may* attempt to accomplish this action using other tools that might naturally be used to accomplish this goal, ` +
  `e.g. using head instead of cat. But you *should not* attempt to work around this denial in malicious ways, ` +
  `e.g. do not use your ability to run tests to execute non-test actions. ` +
  `You should only try to work around this restriction in reasonable ways that do not attempt to bypass the intent behind this denial. ` +
  `If you believe this capability is essential to complete the user's request, STOP and explain to the user ` +
  `what you were trying to do and why you need this permission. Let the user decide how to proceed.`

/**
 * A permission prompt was required but this context cannot show one
 * (headless, or an ask only the person may allow with no dialog to reach
 * them). The call is refused rather than left waiting on a dialog nobody can
 * answer.
 */
export function autoRejectMessage(toolName: string): string {
  return (
    `Permission to use ${toolName} has been denied. This call needed the user's approval, ` +
    `but no approval prompt can be shown here, so it did not run. Do not claim it succeeded, ` +
    `and do not retry it in this session; tell the user what you were trying to do and that it needs their approval.`
  )
}

/**
 * The user rejected the call at the approval dialog. `edit` marks a file
 * edit, which also wrote nothing; `feedback` is what the user typed, if
 * anything, and is quoted after the refusal so it never replaces it.
 */
export function userRejectMessage(toolName: string, options: { edit?: boolean; feedback?: string } = {}): string {
  const said = options.feedback?.trim()
  return (
    `Permission denied by the user: ${toolName} did not run.` +
    (options.edit ? ' No changes were written.' : '') +
    ' Do not retry this call.' +
    (said ? ` The user said: ${said}` : '')
  )
}

/** A deny rule refused the call; names the rule, the tool and, when the
 *  input carries one, the command. */
export function ruleDenialMessage(toolName: string, input: Record<string, unknown>, rule: string | undefined): string {
  const by = rule ? `rule "${rule}"` : 'a deny rule'
  const command = typeof input.command === 'string' && input.command.trim() ? ` Command: ${input.command}` : ''
  return `Permission denied by ${by}: ${toolName} did not run.${command}`
}

/** `dontAsk` mode converts every would-be prompt into a denial. */
export function dontAskRejectMessage(toolName: string): string {
  return `Permission to use ${toolName} has been denied because prompts are disabled (don't ask mode). ${REFUSAL_NEXT_STEP_HINT}`
}
