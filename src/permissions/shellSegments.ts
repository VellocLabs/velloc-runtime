/**
 * Contract: the top-level commands of a one-line `Bash` / `PowerShell` call
 * and how shell allow rules apply to them (F-13). A line splits at `&&`, `||`,
 * `;`, `|` and `&`; a line with a line break, a nested line (substitution,
 * script block) or a subshell does not split. A prefix or wildcard allow rule
 * covers one command, so a line of several commands is allowed by rules only
 * when each of its commands is covered by an allow rule or is a plain
 * directory change or a read-only command, at least one is covered, and none
 * matches a deny or ask rule. Pure: no filesystem, no expansion.
 */
import { SHELL_TOOL_ID } from '../prompting/processToolNames'
import { tokenizeBash, tokenizePowerShell, type ShellKind, type Tokenized, type Word } from '../utils/shellWords'
import { commandFitsPattern, compileCommandPattern } from './commandPattern'
import { isReadOnlyShellCommand } from './readOnlyShellCommand'
import { formatRuleText, parseRuleText } from './ruleText'

const PWSH_TOOL_ID = 'PowerShell'

export type ShellSegment = {
  /** The command as written, trimmed. */
  text: string
  /** Offsets of `text` in the line. */
  start: number
  end: number
  /** The command's words up to its first redirection. */
  words: Word[]
}

const SPLITTERS: ReadonlySet<string> = new Set(['&&', '||', ';', '|', '&'])

const DIRECTORY_CHANGES: ReadonlySet<string> = new Set([
  'cd', 'chdir', 'pushd', 'popd', 'sl', 'set-location', 'push-location', 'pop-location',
])

/** Commands that run the command after them; never neutral on their own. */
const WRAPPERS: ReadonlySet<string> = new Set(['env', 'xargs', 'timeout', 'nice', 'nohup', 'time', 'sudo'])

/** Commands whose second word names what they run (`node <script>`,
 *  `git <subcommand>`), so a rule for the first two words is a useful grant. */
const LAUNCHERS: ReadonlySet<string> = new Set([
  'node', 'deno', 'bun', 'tsx', 'ts-node', 'python', 'python3', 'py', 'uv', 'pip', 'pip3',
  'npm', 'npx', 'pnpm', 'yarn', 'git', 'gh', 'cargo', 'go', 'dotnet', 'make', 'docker',
  'kubectl', 'bash', 'sh', 'pwsh', 'powershell', 'ruby', 'java', 'mvn', 'gradle',
])

export function isShellTool(toolName: string): boolean {
  return toolName === SHELL_TOOL_ID || toolName === PWSH_TOOL_ID
}

/** The line's top-level commands, or null when it does not split plainly. */
export function shellSegments(command: string, toolName: string): ShellSegment[] | null {
  if (!isShellTool(toolName) || /[\r\n]/.test(command)) return null
  let tokenized: Tokenized
  try {
    tokenized = toolName === SHELL_TOOL_ID ? tokenizeBash(command) : tokenizePowerShell(command)
  } catch {
    return null
  }
  if (tokenized.nested.length > 0) return null
  const segments: ShellSegment[] = []
  let from = 0
  let words: Word[] = []
  let redirected = false
  const close = (to: number): boolean => {
    const raw = command.slice(from, to)
    const text = raw.trim()
    if (text.length === 0) return false
    const start = from + raw.indexOf(text)
    segments.push({ text, start, end: start + text.length, words })
    return true
  }
  for (const token of tokenized.tokens) {
    if (token.kind === 'word') {
      if (!redirected) words.push(token)
      continue
    }
    if (token.kind === 'redirect') {
      redirected = true
      continue
    }
    if (!SPLITTERS.has(token.text)) return null
    if (!close(token.at)) return null
    from = token.at + token.text.length
    words = []
    redirected = false
  }
  const trailing = command.slice(from).trim()
  if (trailing.length > 0) close(command.length)
  else if (segments.length === 0) return null
  return segments
}

/** A command that needs no rule of its own: a directory change with at most
 *  one plain operand, or a read-only command. Its paths are still checked. */
export function isNeutralSegment(segment: ShellSegment, toolName: string): boolean {
  const [head, ...rest] = segment.words
  const name = head?.text.toLowerCase() ?? ''
  if (DIRECTORY_CHANGES.has(name)) return rest.length <= 1
  return !WRAPPERS.has(name) && isReadOnlyShellCommand(segment.text, shellKindOf(toolName))
}

function shellKindOf(toolName: string): ShellKind {
  return toolName === SHELL_TOOL_ID ? 'bash' : 'powershell'
}

/** Whether `rule` (rule text) covers this one command of a `toolName` call. */
function ruleCoversCommand(rule: string, toolName: string, command: string): boolean {
  const spec = parseRuleText(rule)
  if (spec.toolName !== toolName || spec.ruleContent === undefined) return false
  return commandFitsPattern(compileCommandPattern(spec.ruleContent), command)
}

/** Whether a content rule may match the call's whole line: an exact rule
 *  always may, a prefix or wildcard rule only on a line of one command. */
export function ruleMayMatchWholeLine(rule: string, command: string, toolName: string): boolean {
  const content = parseRuleText(rule).ruleContent
  if (content === undefined || compileCommandPattern(content).kind === 'literal') return true
  if (/[\r\n]/.test(command)) return false
  try {
    const { tokens } = toolName === SHELL_TOOL_ID ? tokenizeBash(command) : tokenizePowerShell(command)
    return tokens.every(t => t.kind !== 'op')
  } catch {
    return false
  }
}

/** Whether `rule` itself matches the whole line, as opposed to one command of
 *  it: a tool-wide rule, or a content rule that fits the line and may match it whole. */
export function ruleCoversLine(rule: string, command: string, toolName: string): boolean {
  const content = parseRuleText(rule).ruleContent
  if (content === undefined) return true
  return ruleMayMatchWholeLine(rule, command, toolName) && commandFitsPattern(compileCommandPattern(content), command)
}

/**
 * The allow rule that admits a line of several commands one command at a
 * time, or undefined. `blocking` are the deny and ask rules: a command one of
 * them matches stops the composition.
 */
export function allowRuleBySegments(
  toolName: string,
  command: string,
  allow: readonly string[],
  blocking: readonly string[],
): string | undefined {
  const segments = shellSegments(command, toolName)
  if (segments === null || segments.length < 2) return undefined
  let first: string | undefined
  for (const segment of segments) {
    if (blocking.some(rule => ruleCoversCommand(rule, toolName, segment.text))) return undefined
    const covering = allow.find(rule => ruleCoversCommand(rule, toolName, segment.text))
    if (covering !== undefined) first ??= covering
    else if (!isNeutralSegment(segment, toolName)) return undefined
  }
  return first
}

/** The line with every command an allow rule covers replaced by a bare
 *  `echo`, so what remains can be checked as usual. */
export function lineWithoutCoveredCommands(
  toolName: string,
  command: string,
  allow: readonly string[],
): string {
  const segments = shellSegments(command, toolName)
  if (segments === null) return command
  let out = ''
  let from = 0
  for (const segment of segments) {
    if (!allow.some(rule => ruleCoversCommand(rule, toolName, segment.text))) continue
    out += `${command.slice(from, segment.start)}echo`
    from = segment.end
  }
  return out + command.slice(from)
}

/** The rule "Always allow" offers for one command: `<launcher> <target>:*`
 *  for a launcher and the plain word it runs, else the exact command. */
function ruleForCommand(toolName: string, segment: ShellSegment): string {
  const [head, target] = segment.words
  if (
    head?.literal &&
    target?.literal &&
    LAUNCHERS.has(head.text.toLowerCase()) &&
    /^[^-\s][^\s]*$/.test(target.text) &&
    segment.text.startsWith(`${head.text} ${target.text}`)
  ) {
    return formatRuleText({ toolName, ruleContent: `${head.text} ${target.text}:*` })
  }
  return formatRuleText({ toolName, ruleContent: segment.text })
}

/**
 * The allow rules "Always allow" adds for a shell line: one per command that
 * is not a plain directory change or a read-only command, else the exact line.
 */
export function suggestShellRules(toolName: string, command: string): string[] {
  const exact = [formatRuleText({ toolName, ruleContent: command })]
  const segments = shellSegments(command, toolName)
  if (segments === null) return exact
  const needed = segments.length === 1 ? segments : segments.filter(s => !isNeutralSegment(s, toolName))
  if (needed.length === 0) return exact
  return [...new Set(needed.map(s => ruleForCommand(toolName, s)))]
}
