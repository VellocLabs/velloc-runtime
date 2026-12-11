/**
 * Contract: what "Always allow" may offer on an ask (F-13). It offers a rule
 * only when that rule, once kept, would stop the same call asking: never on a
 * safety ask (no allow rule lifts one), an ask an ask rule made (an ask rule
 * outranks every allow rule) or an ask under managed rules only (a kept rule
 * is dropped). An ask with no `suggestedRule` shows no "Always allow". Pure.
 */
import type { ToolPermissionVerdict, ToolUseConfirmMetadata } from '../toolkit/run/toolPermissionGate'

type AskVerdict = Extract<ToolPermissionVerdict, { decision: 'ask' }>

/** `metadata` with no rule of any kind offered (`allowRulesOffered: false`). */
export function withoutRuleOffer(metadata: ToolUseConfirmMetadata | undefined): ToolUseConfirmMetadata {
  const { suggestedRule: _rule, suggestedRules: _rules, ...rest } = metadata ?? {}
  return { ...rest, allowRulesOffered: false }
}

/** Whether a kept allow rule could settle `ask`. */
export function ruleCanSettle(ask: AskVerdict, managedRulesOnly: boolean): boolean {
  return !ask.safety && !managedRulesOnly && ask.resume.stage !== 'rule'
}

/** The ask's metadata, its rule offer dropped when no kept rule could settle it. */
export function offerOnlySettlingRules(ask: AskVerdict, managedRulesOnly: boolean): ToolUseConfirmMetadata {
  return ruleCanSettle(ask, managedRulesOnly) ? (ask.metadata ?? {}) : withoutRuleOffer(ask.metadata)
}
