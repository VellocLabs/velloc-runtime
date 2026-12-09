/**
 * Contract: the allow rules "Always allow" offers for a one-line `Bash` /
 * `PowerShell` call (F-13). One `<command> [<subcommand>]:*` rule per
 * command that needs one, at most five; a command named by path or one that
 * runs another command makes the offer the exact line instead. Offering
 * rules changes no verdict. Pure.
 */
import { formatRuleText, parseRuleText } from './ruleText'
import { SHELL_TOOL_ID } from '../prompting/processToolNames'
import { isNeutralSegment, isShellTool, shellSegments, TEXT_RUNNERS, WRAPPERS, type ShellSegment } from './shellSegments'

/** The most rules one ask offers; a line needing more is offered exactly. */
const MAX_SUGGESTED_SHELL_RULES = 5

/** Commands that hand their arguments to another command or shell; a prefix
 *  rule for them would grant whatever runs next, so they are offered exactly. */
const COMMAND_RUNNERS: ReadonlySet<string> = new Set([
  'bash', 'sh', 'zsh', 'dash', 'fish', 'ksh', 'csh', 'tcsh', 'cmd', 'pwsh', 'powershell',
  'doas', 'su', 'runuser', 'pkexec', 'command', 'builtin', 'exec', 'stdbuf', 'chroot',
  'invoke-expression', 'iex', 'start-process', 'invoke-command', 'icm', '&',
])

/** Variables a leading `NAME=value` may set and still get a prefix rule. */
const HARMLESS_VARIABLES: ReadonlySet<string> = new Set([
  'NODE_ENV', 'CI', 'DEBUG', 'TZ', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'TERM',
  'NO_COLOR', 'FORCE_COLOR', 'COLUMNS', 'GOOS', 'GOARCH', 'CGO_ENABLED',
  'RUST_LOG', 'RUST_BACKTRACE', 'PYTHONUNBUFFERED', 'PYTHONDONTWRITEBYTECODE',
])

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s
/** A second word that names a subcommand: lowercase, dash-separated. */
const SUBCOMMAND_WORD = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/

type Offer = { rule: string } | 'exact-line'

function bareName(text: string): string {
  return text.toLowerCase().replace(/\.exe$/, '')
}

/** How many leading words are harmless `NAME=value` settings (Bash only);
 *  null when a leading setting is not one of them. */
function harmlessSettingCount(toolName: string, words: ShellSegment['words']): number | null {
  if (toolName !== SHELL_TOOL_ID) return 0
  let count = 0
  for (const word of words) {
    const match = ASSIGNMENT.exec(word.text)
    if (!match) break
    if (!word.literal || !HARMLESS_VARIABLES.has(match[1]!) || /[\\/]/.test(match[2]!)) return null
    count++
  }
  return count
}

/**
 * The rule one command needs: `<command> <subcommand>:*` when its second word
 * names a subcommand, else `<command>:*`, led by any harmless settings as
 * written. The exact line when the command is named by path, runs another
 * command, is preceded by a setting outside the harmless list, is `git` with an
 * option before its subcommand, or is not written as its words joined by single spaces.
 */
function offerForCommand(toolName: string, segment: ShellSegment): Offer {
  const skip = harmlessSettingCount(toolName, segment.words)
  if (skip === null) return 'exact-line'
  const [head, second] = segment.words.slice(skip)
  if (!head || !head.literal) return 'exact-line'
  if (/[\\/]/.test(head.text) || ASSIGNMENT.test(head.text)) return 'exact-line'
  const name = bareName(head.text)
  if (COMMAND_RUNNERS.has(name) || WRAPPERS.has(name) || TEXT_RUNNERS.has(name)) return 'exact-line'
  // A git option before the subcommand (`git -C <dir>`, `-c k=v`) changes what any later word means.
  if (name === 'git' && second && /^-/.test(second.text)) return 'exact-line'
  const kept = second?.literal && SUBCOMMAND_WORD.test(second.text) ? skip + 2 : skip + 1
  // The rule is matched against the command as written, so it must start the same way.
  const lead = segment.words.slice(0, kept).map(w => w.text).join(' ')
  if (!segment.text.startsWith(lead)) return 'exact-line'
  return { rule: formatRuleText({ toolName, ruleContent: `${lead}:*` }) }
}

/**
 * The allow rules "Always allow" adds for a shell line: one per command that
 * is not a plain directory change or a read-only command. The exact line when
 * the line does not split, all its commands are neutral, a command needing a
 * rule is offered exactly, or it needs more than five rules.
 */
export function suggestShellRules(toolName: string, command: string): string[] {
  const exact = [formatRuleText({ toolName, ruleContent: command })]
  const segments = shellSegments(command, toolName)
  if (segments === null) return exact
  const needed = segments.length === 1 ? segments : segments.filter(s => !isNeutralSegment(s, toolName))
  if (needed.length === 0) return exact
  const rules = new Set<string>()
  for (const segment of needed) {
    const offer = offerForCommand(toolName, segment)
    if (offer === 'exact-line') return exact
    rules.add(offer.rule)
  }
  return rules.size > MAX_SUGGESTED_SHELL_RULES ? exact : [...rules]
}

/** What a shell ask's "Always allow" grants, as the user reads it: each
 *  rule's command text, a prefix shown as `<words> *`, joined by commas.
 *  Null for a rule that is not a shell content rule. */
export function shellRulesLabel(rules: readonly string[]): string | null {
  const parts: string[] = []
  for (const rule of rules) {
    const { toolName, ruleContent } = parseRuleText(rule)
    if (!isShellTool(toolName) || ruleContent === undefined) return null
    parts.push(ruleContent.replace(/:\*$/, ' *'))
  }
  return parts.length > 0 ? parts.join(', ') : null
}
