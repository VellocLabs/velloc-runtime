/**
 * Contract: the allow rules "Always allow" offers for a one-line `Bash` /
 * `PowerShell` call (F-13). One rule per command that needs one, at most
 * five; a command that runs code it names (an interpreter, a script named by
 * path, a wrapper, a launcher's run form) makes the offer the exact line
 * instead. Offering rules changes no verdict. Pure.
 */
import { formatRuleText } from './ruleText'
import { isNeutralSegment, shellSegments, TEXT_RUNNERS, WRAPPERS, type ShellSegment } from './shellSegments'

/** The most rules one ask offers; a line needing more is offered exactly. */
const MAX_SUGGESTED_SHELL_RULES = 5

/** Tools whose second word names what they do (`git push`, `cargo build`),
 *  so a rule for the first two words is a useful grant. */
const LAUNCHERS: ReadonlySet<string> = new Set([
  'npm', 'pnpm', 'yarn', 'bun', 'uv', 'pip', 'pip3', 'git', 'gh', 'cargo', 'go',
  'dotnet', 'make', 'docker', 'kubectl', 'mvn', 'gradle',
])

/** Launchers whose `run <script>` runs a script named in the project
 *  manifest; the grant keeps the script name. */
const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const SCRIPT_RUN_WORDS: ReadonlySet<string> = new Set(['run', 'run-script'])

/** A launcher's second words that run arbitrary code (`cargo run`, `npm exec`, `go tool`). */
const RUN_FORMS: ReadonlySet<string> = new Set(['run', 'run-script', 'exec', 'x', 'dlx', 'foreach', 'tool'])

/** Third words that run arbitrary code (`docker compose run`, `git submodule foreach`). */
const NESTED_RUN_FORMS: ReadonlySet<string> = new Set(['run', 'exec', 'foreach'])

/** A package manager's second words that run a package or a file (`npm create`, `yarn node`). */
const PACKAGE_RUN_FORMS: ReadonlySet<string> = new Set(['create', 'init', 'node'])

/** Commands that run the program, script or text given to them. */
const INTERPRETERS: ReadonlySet<string> = new Set([
  'node', 'nodejs', 'deno', 'tsx', 'ts-node', 'python', 'python3', 'py', 'pythonw',
  'ruby', 'perl', 'php', 'java', 'lua', 'bash', 'sh', 'zsh', 'dash', 'fish',
  'pwsh', 'powershell', 'cmd', 'osascript',
])

/** Commands that run the command after them, beyond the shared wrapper list. */
const MORE_WRAPPERS: ReadonlySet<string> = new Set([
  'npx', 'pnpx', 'bunx', 'uvx', 'pipx', 'command', 'builtin', 'exec',
  'invoke-expression', 'iex', 'start-process', 'invoke-command', 'icm', '&',
])

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const PLAIN_WORD = /^[^-\s][^\s]*$/
/** A word naming a file: a path or a name with an extension. */
const FILE_LIKE = /[\\/]|\.[A-Za-z0-9]+$/

/** `bun`'s own subcommands; any other second word runs a file of that name. */
const BUN_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'add', 'install', 'i', 'remove', 'rm', 'update', 'link', 'unlink', 'run', 'test',
  'x', 'exec', 'create', 'init', 'publish', 'build', 'patch', 'pm', 'outdated', 'why',
  'repl', 'upgrade', 'help',
])

type Offer = { rule: string } | 'exact-line'

function bareName(text: string): string {
  return text.toLowerCase().replace(/\.exe$/, '')
}

/** The rule one command needs, or `exact-line` when it runs code it names. */
function offerForCommand(toolName: string, segment: ShellSegment): Offer {
  const exact: Offer = { rule: formatRuleText({ toolName, ruleContent: segment.text }) }
  const [head, second, third] = segment.words
  if (!head) return exact
  if (/[\\/]/.test(head.text) || ASSIGNMENT.test(head.text)) return 'exact-line'
  const name = bareName(head.text)
  if (INTERPRETERS.has(name) || WRAPPERS.has(name) || MORE_WRAPPERS.has(name) || TEXT_RUNNERS.has(name)) {
    return 'exact-line'
  }
  if (!LAUNCHERS.has(name) || !second?.literal || !PLAIN_WORD.test(second.text)) return exact
  const sub = second.text.toLowerCase()
  // `bun <name>` runs a file; only its own subcommands are grants.
  if (name === 'bun' && !BUN_SUBCOMMANDS.has(sub)) return 'exact-line'
  if (PACKAGE_MANAGERS.has(name) && SCRIPT_RUN_WORDS.has(sub)) {
    if (!third?.literal || !PLAIN_WORD.test(third.text)) return 'exact-line'
    return prefixRule(toolName, segment, [head.text, second.text, third.text]) ?? 'exact-line'
  }
  if (RUN_FORMS.has(sub) || FILE_LIKE.test(second.text) || /^\+|^exec:/.test(sub)) return 'exact-line'
  if (PACKAGE_MANAGERS.has(name) && PACKAGE_RUN_FORMS.has(sub)) return 'exact-line'
  if (third && NESTED_RUN_FORMS.has(third.text.toLowerCase())) return 'exact-line'
  return prefixRule(toolName, segment, [head.text, second.text]) ?? exact
}

/** `<words>:*` when the command is written as those words then more. */
function prefixRule(toolName: string, segment: ShellSegment, words: string[]): Offer | null {
  const lead = words.join(' ')
  if (!segment.text.startsWith(lead)) return null
  return { rule: formatRuleText({ toolName, ruleContent: `${lead}:*` }) }
}

/**
 * The allow rules "Always allow" adds for a shell line: one per command that
 * is not a plain directory change or a read-only command. The exact line when
 * the line does not split, all its commands are neutral, a command needing a
 * rule runs code it names, or it needs more than five rules.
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
