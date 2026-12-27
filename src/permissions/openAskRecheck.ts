/**
 * An ask still waiting for an answer is judged again when the session's rules
 * or workspace folders change, and is allowed when the same call would now run
 * without asking (F-13).
 */

import type { ToolUseConfirmDecision, WorkingState } from '../runtime/RuntimeTypes'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import { traceLine } from '../utils/debugLog'

type RuleSet = WorkingState['permissionRules']

export type OpenAskRecheck = {
  /** The rule set the ask was made under. */
  judgedUnder: RuleSet
  /** Judges the call afresh under the rules as they are now; true: it would run unasked. */
  allowedNow: () => Promise<boolean>
}

/** Same rules and folders? A mode change alone is not a rule change. */
function sameGrants(a: RuleSet, b: RuleSet): boolean {
  return a.ruleLists === b.ruleLists && a.extraWorkspaceRoots === b.extraWorkspaceRoots
}

/** One judgement; one that fails allows nothing. */
async function judge(recheck: OpenAskRecheck): Promise<boolean> {
  try {
    return await recheck.allowedNow()
  } catch (error) {
    traceLine(
      `[permissions] an open ask could not be judged again: ${error instanceof Error ? error.message : String(error)}`,
      { level: 'warn' },
    )
    return false
  }
}

/**
 * Contract: calls `settle` at most once, with an allow marked `decidedBy: 'rule'`,
 * when a rule or folder change lets the asked call through. It never denies, and
 * a judgement that fails leaves the ask open. Returns the function that stops it.
 */
export function watchOpenAsk(
  context: Pick<ToolCallContext, 'readAppState' | 'watchAppState'>,
  recheck: OpenAskRecheck,
  settle: (decision: ToolUseConfirmDecision) => void,
): () => void {
  if (!context.watchAppState) return () => {}
  let judged: RuleSet | undefined = recheck.judgedUnder
  let judging = false
  let stopped = false
  const look = async (): Promise<void> => {
    if (judging || stopped) return
    judging = true
    for (;;) {
      const rules = context.readAppState().permissionRules
      if (stopped || (judged && sameGrants(rules, judged))) break
      judged = rules
      const allowed = await judge(recheck)
      if (stopped || !allowed) continue
      // Security: an allow holds only for the rules and the mode it was judged under.
      const now = context.readAppState().permissionRules
      if (now.mode !== rules.mode || !sameGrants(now, rules)) {
        judged = undefined
        continue
      }
      stop()
      settle({ behavior: 'allow', decidedBy: 'rule' })
    }
    judging = false
  }
  const unwatch = context.watchAppState(() => void look())
  const stop = (): void => {
    stopped = true
    unwatch()
  }
  // The rules may have changed between the verdict and the ask.
  void look()
  return stop
}
