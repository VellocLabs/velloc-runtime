/**
 * Contract: the top-level commands of a one-line `Bash` / `PowerShell` call
 * and how shell allow rules apply to them (F-13). A line splits at `&&`, `||`,
 * `;`, `|` and `&`; a line with a line break, a nested line (substitution,
 * script block), a subshell or a Bash command group does not split. A prefix
 * or wildcard allow rule covers one command, so a line of several commands is
 * allowed by rules only when each of its commands is covered by an allow rule
 * or is a plain directory change or a read-only command, at least one is
 * covered, and none matches a deny or ask rule. A deny or ask rule matches any
 * one command, as written or from its real command on. Pure: no filesystem,
 * no expansion.
 */
import { SHELL_TOOL_ID } from '../prompting/processToolNames'
import {
  commandName,
  commandWords,
  NESTED_SHELLS,
  nestedScript,
  tokenizeBash,
  tokenizePowerShell,
  type ShellKind,
  type Tokenized,
  type Word,
} from '../utils/shellWords'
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
  /** Every word of the command except redirection targets. */
  operands: Word[]
}

const SPLITTERS: ReadonlySet<string> = new Set(['&&', '||', ';', '|', '&'])

/** Bash words that open or close a command group at the head of a command. */
const GROUP_WORDS: ReadonlySet<string> = new Set(['{', '}'])

/** How deep deny and ask rules follow `bash -c '…'` and the like. */
const MAX_NESTED_SHELLS = 4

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
  let operands: Word[] = []
  let redirected = false
  let target = false
  const close = (to: number): boolean => {
    const raw = command.slice(from, to)
    const text = raw.trim()
    if (text.length === 0) return false
    const start = from + raw.indexOf(text)
    segments.push({ text, start, end: start + text.length, words, operands })
    return true
  }
  for (const token of tokenized.tokens) {
    if (token.kind === 'word') {
      if (!redirected) words.push(token)
      if (!target) operands.push(token)
      target = false
      continue
    }
    if (token.kind === 'redirect') {
      redirected = true
      target = true
      continue
    }
    if (!SPLITTERS.has(token.text)) return null
    if (!close(token.at)) return null
    from = token.at + token.text.length
    words = []
    operands = []
    redirected = false
    target = false
  }
  const trailing = command.slice(from).trim()
  if (trailing.length > 0) close(command.length)
  else if (segments.length === 0) return null
  if (toolName === SHELL_TOOL_ID && segments.some(s => s.operands[0] && GROUP_WORDS.has(s.operands[0].text))) return null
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

/** The command's words from the real command on, joined by spaces, the
 *  command named without its directory (`/bin/rm` → `rm`): Bash assignments,
 *  compound-command openers and wrappers stepped over. Null for PowerShell
 *  and for a command with nothing left to run. */
function runText(segment: ShellSegment, toolName: string): { words: Word[]; text: string } | null {
  if (toolName !== SHELL_TOOL_ID) return null
  const words = commandWords(segment.operands)
  if (words === null || words.length === 0) return null
  const [head, ...rest] = words.map(w => w.text)
  return { words, text: [head!.replace(/^.*\//, ''), ...rest].join(' ') }
}

/** Bash commands that run a line given as text, never followed. */
const TEXT_RUNNERS: ReadonlySet<string> = new Set(['eval', 'source', '.'])

type NestedLine = { line: string } | 'unfollowed' | null

/** The script a nested shell command runs, when it is one known line of the
 *  same dialect; `unfollowed` for a nested shell this matching does not read
 *  (another dialect, `cmd`, a script known only at run time, flags other than
 *  a lone script flag such as `bash -lc`, input from a pipe or a file, `eval`,
 *  `source`). */
function nestedLine(segment: ShellSegment, toolName: string): NestedLine {
  const words = runText(segment, toolName)?.words ?? segment.words
  const head = words[0]
  if (!head) return null
  const name = commandName(head)
  if (toolName === SHELL_TOOL_ID && TEXT_RUNNERS.has(name)) return 'unfollowed'
  const nested = nestedScript(name, words.slice(1))
  if (nested === null) return name in NESTED_SHELLS ? 'unfollowed' : null
  const script = nested.words[0]!
  if (name === 'cmd' || nested.shell !== shellKindOf(toolName) || script.expanded) return 'unfollowed'
  return { line: script.text }
}

/** Whether a deny or ask `rule` matches one command of the line: as written,
 *  from its real command on, or inside a nested shell of the same dialect. */
export function ruleMatchesSomeCommand(rule: string, command: string, toolName: string, depth = 0): boolean {
  const segments = shellSegments(command, toolName)
  if (segments === null) return false
  return segments.some(segment => {
    if (ruleCoversCommand(rule, toolName, segment.text)) return true
    const run = runText(segment, toolName)
    if (run !== null && ruleCoversCommand(rule, toolName, run.text)) return true
    if (depth >= MAX_NESTED_SHELLS) return false
    const nested = nestedLine(segment, toolName)
    return nested !== null && nested !== 'unfollowed' && ruleMatchesSomeCommand(rule, nested.line, toolName, depth + 1)
  })
}

/** Whether some command of the line cannot be matched one at a time: the line
 *  does not split, or runs a nested shell that is not followed. */
function lineHidesCommands(command: string, toolName: string, depth: number): boolean {
  const segments = shellSegments(command, toolName)
  if (segments === null) return true
  return segments.some(segment => {
    const nested = nestedLine(segment, toolName)
    if (nested === null) return false
    if (nested === 'unfollowed' || depth >= MAX_NESTED_SHELLS) return true
    return lineHidesCommands(nested.line, toolName, depth + 1)
  })
}

/** Runs of white space read as one space. */
const collapseSpace = (text: string): string => text.replace(/\s+/g, ' ')

/** The fixed text a rule pattern starts with: up to its first wildcard,
 *  white space collapsed; empty when the pattern starts with a wildcard. */
function ruleLeadingText(content: string): string {
  const pattern = compileCommandPattern(content)
  const text = pattern.kind === 'leading' ? pattern.head : pattern.kind === 'literal' ? pattern.text : pattern.glob
  return collapseSpace(text.split('*')[0]!.trim())
}

/** Characters after which a word starts. */
const WORD_START = /[\s;&|(){}`$'"=\\/<>]/

/**
 * Whether a deny or ask `rule` may match a command the line hides from
 * command-by-command matching: the line hides one, and the rule's leading
 * text starts at a word of the line. Such a line asks (F-13).
 */
export function ruleMayHideInLine(rule: string, command: string, toolName: string): boolean {
  const spec = parseRuleText(rule)
  if (!isShellTool(toolName) || command.trim().length === 0) return false
  if (spec.toolName !== toolName || spec.ruleContent === undefined) return false
  if (!lineHidesCommands(command, toolName, 0)) return false
  const lead = ruleLeadingText(spec.ruleContent)
  if (lead.length === 0) return true
  const line = collapseSpace(command)
  for (let at = line.indexOf(lead); at !== -1; at = line.indexOf(lead, at + 1)) {
    if (at === 0 || WORD_START.test(line[at - 1]!)) return true
  }
  return false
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
    if (blocking.some(rule => ruleMatchesSomeCommand(rule, segment.text, toolName))) return undefined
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
