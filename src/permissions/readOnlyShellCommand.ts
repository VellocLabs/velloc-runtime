/**
 * Contract: whether a one-line Bash or PowerShell command only reads (F-13).
 * Plan mode, acceptEdits and the shell rule composition trust it never to
 * pass a command that writes or runs something else; it may refuse a
 * harmless one. The line is read with the shell's own tokenizer: it must
 * split at `&&`, `||`, `;` and `|` only, carry no nested line (substitution,
 * script block, parenthesised expression), redirect only to the null device,
 * carry no PowerShell directive (`#requires`), and every command must be
 * read-only per readOnlyCommandTable.ts.
 * Security: no wrapper (`env cmd`, `timeout`), no leading assignment
 * (`VAR=x cmd`) and no command named by a path or a variable is read-only.
 */
import { tokenizeBash, tokenizePowerShell, type ShellKind, type Token, type Word } from '../utils/shellWords'
import { commandIsReadOnly } from './readOnlyCommandTable'

/** Operators between commands that each run on their own. */
const COMMAND_SEPARATORS: ReadonlySet<string> = new Set(['&&', '||', ';', '|'])

type Redirection = { op: string; target: Word | undefined }
type CommandParts = { words: Word[]; redirections: Redirection[] }

/** The line's commands, or null when an operator other than a separator
 *  (background `&`, a subshell bracket, `;;`) or an empty command appears. */
function splitCommands(tokens: readonly Token[]): CommandParts[] | null {
  const commands: CommandParts[] = []
  let current: CommandParts = { words: [], redirections: [] }
  const close = (): boolean => {
    if (current.words.length === 0 && current.redirections.length === 0) return false
    commands.push(current)
    current = { words: [], redirections: [] }
    return true
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.kind === 'word') {
      current.words.push(token)
    } else if (token.kind === 'redirect') {
      const next = tokens[i + 1]
      const target = next?.kind === 'word' ? next : undefined
      if (target) i++
      current.redirections.push({ op: token.op, target })
    } else if (!COMMAND_SEPARATORS.has(token.text) || !close()) {
      return null
    }
  }
  return close() ? commands : null
}

/** Output thrown away or merged into another stream: the null device, or a
 *  descriptor duplicate (`2>&1`, `2>&-`). */
function redirectionDiscards({ op, target }: Redirection, shell: ShellKind): boolean {
  if (target === undefined) return false
  if (shell === 'powershell') {
    if (op !== '>' && op !== '>>') return false
    if (target.text === '' && target.leadingVariable?.toLowerCase() === 'null') return true
    return target.literal && (/^&[1-6]$/.test(target.text) || target.text.toLowerCase() === 'nul')
  }
  if (!target.literal) return false
  if (op === '>&') return /^(?:\d|-)$/.test(target.text) || target.text === '/dev/null'
  return ['>', '>>', '>|', '&>', '&>>'].includes(op) && target.text === '/dev/null'
}

/** Bash: a `${…}` expansion other than a plain name can hold a substitution
 *  the tokenizer steps over (`${x:-$(cmd)}`); `$'…'` quoting lets a
 *  backslash escape a single quote; an unquoted brace expansion (`{a,b}`,
 *  `{1..3}`) turns one word into several, so `{-o,out}` hides an option.
 *  The tokenizer models none of these. Single-quoted text is literal. */
function bashBeyondTokenizer(line: string): boolean {
  const { unquoted, outsideStrings } = bashQuoteViews(line)
  if (/\$\{(?![A-Za-z_][A-Za-z0-9_]*\})/.test(unquoted) || unquoted.includes("$'")) return true
  return /\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(outsideStrings)
}

/** One left-to-right pass over bash quoting: `unquoted` blanks single-quoted
 *  text (expansions stay live in double quotes), `outsideStrings` blanks every
 *  quoted span. A backslash outside single quotes escapes the next character. */
function bashQuoteViews(line: string): { unquoted: string; outsideStrings: string } {
  let unquoted = ''
  let outsideStrings = ''
  let quote: "'" | '"' | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quote === "'") {
      if (ch === "'") quote = null
      unquoted += ch === "'" ? ch : ' '
      outsideStrings += ch === "'" ? ch : ' '
    } else if (ch === '\\' && i + 1 < line.length) {
      unquoted += ch + line[i + 1]!
      outsideStrings += quote === null ? ch + line[i + 1]! : '  '
      i++
    } else if (ch === "'" && quote === null) {
      quote = "'"
      unquoted += ch
      outsideStrings += ch
    } else if (ch === '"') {
      quote = quote === '"' ? null : '"'
      unquoted += ch
      outsideStrings += ch
    } else {
      unquoted += ch
      outsideStrings += quote === null ? ch : ' '
    }
  }
  return { unquoted, outsideStrings }
}

/** Typographic quotes PowerShell takes as quote characters. */
const POWERSHELL_TYPOGRAPHIC_QUOTES = /[\u2018-\u201E]/

/** PowerShell: a bracket or brace outside a string opens an expression, a
 *  method call or a script block; a lone `&` calls a command or runs the line
 *  before it in the background; `@name` splats a variable into arguments.
 *  Typographic quotes are refused outright, as the tokenizer reads only
 *  ASCII quotes. */
function powerShellBeyondTokenizer(line: string): boolean {
  if (POWERSHELL_TYPOGRAPHIC_QUOTES.test(line)) return true
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '&') {
      if (line[i + 1] === '&') i++
      else if (line[i - 1] !== '>') return true
    } else if (ch === '`') {
      i++
    } else if (ch === "'") {
      i++
      while (i < line.length && !(line[i] === "'" && line[i + 1] !== "'")) i += line[i] === "'" ? 2 : 1
    } else if (ch === '"') {
      i++
      while (i < line.length && line[i] !== '"') i += line[i] === '`' ? 2 : 1
    } else if (ch === '(' || ch === '{' || ch === '@') {
      return true
    }
  }
  return false
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const PLAIN_COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/

function commandOnlyReads(parts: CommandParts, shell: ShellKind): boolean {
  if (!parts.redirections.every(r => redirectionDiscards(r, shell))) return false
  const [head, ...args] = parts.words
  if (head === undefined || !head.literal || head.continues) return false
  if (ASSIGNMENT.test(head.text) || !PLAIN_COMMAND_NAME.test(head.text)) return false
  return commandIsReadOnly(head.text.toLowerCase(), args, shell)
}

/**
 * True iff `command`, run by `shell`, only reads. Not a string, empty, more
 * than one line, unparseable, or any part outside the rules above → false.
 */
export function isReadOnlyShellCommand(command: unknown, shell: ShellKind): boolean {
  if (typeof command !== 'string') return false
  const line = command.trim()
  if (line.length === 0 || /[\r\n]/.test(line)) return false
  if (shell === 'bash' ? bashBeyondTokenizer(line) : powerShellBeyondTokenizer(line)) return false
  let tokens: Token[]
  try {
    const tokenized = shell === 'bash' ? tokenizeBash(line) : tokenizePowerShell(line)
    if (tokenized.nested.length > 0 || tokenized.directives) return false
    tokens = tokenized.tokens
  } catch {
    return false
  }
  const commands = splitCommands(tokens)
  return commands !== null && commands.every(c => commandOnlyReads(c, shell))
}
