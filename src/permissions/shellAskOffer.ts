/**
 * Contract: what a shell ask offers as its one "stop asking" choice (F-13).
 * One suggested rule becomes an editable prefix, pre-filled with that rule's
 * content; two or more become an apply-all choice that saves every one. No
 * rule, or no rule this tool can keep, offers neither. Pure.
 */
import { formatRuleText, parseRuleText } from './ruleText'

export type ShellDontAskOffer =
  | { kind: 'editable'; prefill: string }
  | { kind: 'apply-all'; rules: string[] }
  | { kind: 'none' }

/** A rule's content, when the rule belongs to this tool and has some. */
function contentOfRule(toolName: string, rule: string): string | null {
  const { toolName: ruleTool, ruleContent } = parseRuleText(rule)
  if (ruleTool !== toolName || ruleContent === undefined) return null
  return ruleContent.trim().length > 0 ? ruleContent : null
}

/**
 * The "don't ask again" offer for a shell ask, given the allow rules the
 * verdict suggested. `offered` is false when no kept rule could settle the
 * ask (managed rules only, a safety ask), which hides the choice entirely.
 */
export function shellDontAskOffer(
  toolName: string,
  suggestedRules: readonly string[] | undefined,
  offered: boolean,
): ShellDontAskOffer {
  const rules = suggestedRules ?? []
  if (!offered || rules.length === 0) return { kind: 'none' }
  if (rules.length === 1) {
    const prefill = contentOfRule(toolName, rules[0]!)
    if (prefill !== null) return { kind: 'editable', prefill }
    return { kind: 'none' }
  }
  for (const rule of rules) {
    if (contentOfRule(toolName, rule) === null) return { kind: 'none' }
  }
  return { kind: 'apply-all', rules: [...rules] }
}

/**
 * The rule text an edited shell prefix keeps. Text already written as this
 * tool's rule stands; anything else is the rule's content. `Bash` alone is
 * the tool-wide rule.
 */
export function shellRuleFromText(toolName: string, text: string): string {
  const trimmed = text.trim()
  const { toolName: parsedTool } = parseRuleText(trimmed)
  if (parsedTool === toolName) return trimmed
  return formatRuleText({ toolName, ruleContent: trimmed })
}
