/**
 * Contract: the default verdict for a Bash or PowerShell call that no rule
 * settled (F-13): allow or ask, never "no opinion" — the gate takes a tool's
 * answer that is neither deny nor ask as an allow. In order:
 *   1. a line that does not split into plain commands, more than one
 *      directory change, or `git` after a change away from the current
 *      directory → ask (`cd .` changes nothing); in acceptEdits that `git`
 *      case goes on to step 2 when `pathsInsideWorkingDirs` holds;
 *   2. a script file run (`node x.js`, `./x`, `. ./x.ps1`) → ask;
 *   3. a `sed` that writes, runs or reads files beyond its operands → ask;
 *   4. PowerShell: a `#requires` directive, the call or background operator
 *      `&` (both read off the whole line, before step 1), a `using`
 *      statement, a background job, a non-filesystem provider path → ask;
 *   5. acceptEdits, every command a write command of the table below or
 *      neutral, and every path it names inside the working directories → allow;
 *   6. every command neutral (read-only, or a plain directory change) → allow;
 *   7. ask.
 * Write commands: `mkdir touch rm rmdir mv cp sed`; PowerShell
 * `Set-Content Add-Content Remove-Item Clear-Content` and their aliases, and
 * `mkdir`. `mv` and `cp` with any option are not write commands here.
 * Pure but for `pathsStayInside` (asked only in step 5) and
 * `pathsInsideWorkingDirs` (asked only in step 1).
 */
import { SHELL_TOOL_ID } from '../prompting/processToolNames'
import { commandName, commandWords, tokenizePowerShell, type ShellKind, type Word } from '../utils/shellWords'
import { isNeutralSegment, shellSegments, type ShellSegment } from './shellSegments'

export type ShellDefaultQuery = {
  command: string
  dialect: ShellKind
  /** The session's permission mode. */
  mode: string | undefined
  /** Whether every path the line names lies inside the working directories,
   *  none written is sensitive, and nothing is written after a directory change. */
  pathsStayInside: () => Promise<boolean>
  /** As `pathsStayInside`, but every path, each directory change included, lies
   *  inside the working directories themselves (no read rule or internal path
   *  counts), and `git` run in a folder the line enters finds its repository
   *  only through a `.git` entry. */
  pathsInsideWorkingDirs: () => Promise<boolean>
}

/** The ask reason the dialog explains and offers no allow rule for. */
export const REPOSITORY_CONFIG_REASON = 'repository-config'

/** `repositoryConfig`: the ask is `git` run after a directory change, which may load
 *  hooks or configuration from the repository there; no allow rule is offered for it. */
export type ShellDefaultVerdict =
  /** `acceptEditsWrite`: allowed by step 5, on a line holding a write command. */
  | { behavior: 'allow'; acceptEditsWrite?: true }
  | { behavior: 'ask'; reason: string; repositoryConfig?: true }

const DIRECTORY_CHANGES: ReadonlySet<string> = new Set([
  'cd', 'chdir', 'pushd', 'popd', 'sl', 'set-location', 'push-location', 'pop-location',
])
const CURRENT_DIRECTORY: ReadonlySet<string> = new Set(['.', './', '.\\'])

const WRITE_COMMANDS: Record<ShellKind, ReadonlySet<string>> = {
  bash: new Set(['mkdir', 'touch', 'rm', 'rmdir', 'mv', 'cp', 'sed']),
  powershell: new Set([
    'set-content', 'add-content', 'ac', 'remove-item', 'rm', 'ri', 'del', 'erase', 'rd', 'rmdir',
    'clear-content', 'clc', 'mkdir', 'md',
  ]),
}
const OPTION_FREE_WRITES: ReadonlySet<string> = new Set(['mv', 'cp'])

/** Interpreters whose first plain operand is a script file they run. */
const SCRIPT_RUNNERS: ReadonlySet<string> = new Set([
  'node', 'deno', 'bun', 'tsx', 'ts-node', 'python', 'python3', 'py', 'ruby', 'perl', 'php',
  'bash', 'sh', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'source', '.',
])

const PS_JOB_COMMANDS: ReadonlySet<string> = new Set(['start-job', 'sajb', 'start-threadjob'])
/** A path on a provider other than the file system (`HKLM:\…`, `Env:FOO`, `Registry::…`). */
const PS_PROVIDER_PATH = /^(?:(?:env|hkcu|hklm|hkcr|hku|hkcc|cert|function|variable|alias|wsman):|[^'"\s]*::)/i

const ask = (reason: string): ShellDefaultVerdict => ({ behavior: 'ask', reason })

/** The default verdict for `query.command`; the reason completes "<tool> …". */
export async function shellDefaultVerdict(query: ShellDefaultQuery): Promise<ShellDefaultVerdict> {
  const { command, dialect } = query
  const toolName = dialect === 'bash' ? SHELL_TOOL_ID : 'PowerShell'
  if (dialect === 'powershell') {
    const problem = powerShellLineProblem(command)
    if (problem) return ask(problem)
  }
  const segments = shellSegments(command, toolName)
  if (segments === null) return ask('runs a line that does not split into plain commands')

  const changeProblem = directoryChangeProblem(segments)
  if (changeProblem) {
    const settled =
      changeProblem.behavior === 'ask' &&
      changeProblem.repositoryConfig === true &&
      query.mode === 'acceptEdits' &&
      (await query.pathsInsideWorkingDirs())
    if (!settled) return changeProblem
  }

  for (const segment of segments) {
    const script = scriptRun(segment, dialect)
    if (script) return ask(`runs a script: ${script}`)
    if (headName(segment) === 'sed' && !sedStaysPut(segment.words.slice(1))) {
      return ask(`runs a sed script that writes, runs or reads other files: ${segment.text}`)
    }
  }

  if (dialect === 'powershell') {
    const problem = powerShellCommandProblem(segments)
    if (problem) return ask(problem)
  }

  const neutral = segments.map(s => isNeutralSegment(s, toolName))
  if (query.mode === 'acceptEdits') {
    const writes = segments.filter((s, i) => !neutral[i])
    if (writes.length > 0 && writes.every(s => isWriteCommand(s, dialect)) && (await query.pathsStayInside())) {
      return { behavior: 'allow', acceptEditsWrite: true }
    }
  }
  if (neutral.every(Boolean)) return { behavior: 'allow' }
  const others = segments.filter((s, i) => !neutral[i]).map(s => s.text)
  return ask(`runs a command that is not read-only: ${others.join(', ')}`)
}

function headName(segment: ShellSegment): string {
  const head = segment.words[0]
  return head ? commandName(head) : ''
}

/** More than one directory change, or `git` after a change away from the current directory. */
function directoryChangeProblem(segments: readonly ShellSegment[]): ShellDefaultVerdict | undefined {
  let changes = 0
  for (const segment of segments) {
    const name = headName(segment)
    if (DIRECTORY_CHANGES.has(name)) {
      const operands = segment.words.slice(1)
      const stays = operands.length === 1 && operands[0]!.literal && CURRENT_DIRECTORY.has(operands[0]!.text)
      if (!stays) changes++
      if (changes > 1) return ask('changes directory more than once')
    } else if (changes > 0 && name === 'git') {
      return { behavior: 'ask', reason: `runs git after changing directory: ${segment.text}`, repositoryConfig: true }
    }
  }
  return undefined
}

/** The script a command runs, as written, or undefined. */
function scriptRun(segment: ShellSegment, dialect: ShellKind): string | undefined {
  const words = (dialect === 'bash' ? commandWords(segment.words) : segment.words) ?? []
  const head = words[0]
  if (!head) return undefined
  if (head.text !== '.' && /[\\/]/.test(head.text)) return head.text
  if (!SCRIPT_RUNNERS.has(commandName(head))) return undefined
  // Inline code (`bash -c`, `node -e`, `pwsh -Command`) is named by its flag.
  const inline = words.slice(1).find(w => INLINE_CODE_FLAGS.has(w.text.toLowerCase()))
  if (inline) return `${head.text} ${inline.text}`
  // A flag's value counts as the operand: the call asks either way, only the reason differs.
  const operand = words.slice(1).find(w => !w.text.startsWith('-'))
  return operand === undefined ? undefined : `${head.text} ${operand.text}`
}

const INLINE_CODE_FLAGS: ReadonlySet<string> = new Set([
  '-c', '-e', '-p', '--eval', '--print', '-command', '-encodedcommand',
])

function isWriteCommand(segment: ShellSegment, dialect: ShellKind): boolean {
  const head = segment.words[0]
  if (!head?.literal || !/^[A-Za-z][A-Za-z0-9-]*$/.test(head.text)) return false
  const name = head.text.toLowerCase()
  if (!WRITE_COMMANDS[dialect].has(name)) return false
  if (dialect === 'bash' && OPTION_FREE_WRITES.has(name)) {
    return segment.words.slice(1).every(w => !w.text.startsWith('-'))
  }
  return true
}

/** A directive, or the call or background operator, anywhere on the line. */
function powerShellLineProblem(command: string): string | undefined {
  let tokenized: ReturnType<typeof tokenizePowerShell>
  try {
    tokenized = tokenizePowerShell(command)
  } catch {
    return undefined
  }
  if (tokenized.directives) return `carries a directive: ${tokenized.directives.join(', ')}`
  if (tokenized.tokens.some(t => t.kind === 'op' && t.text === '&')) return 'uses the call or background operator &'
  return undefined
}

function powerShellCommandProblem(segments: readonly ShellSegment[]): string | undefined {
  for (const segment of segments) {
    const name = headName(segment)
    if (name === 'using') return `runs a using statement: ${segment.text}`
    if (PS_JOB_COMMANDS.has(name) || segment.words.some(w => w.text.toLowerCase() === '-asjob')) {
      return `starts a background job: ${segment.text}`
    }
    const provider = segment.words.slice(1).find(w => PS_PROVIDER_PATH.test(w.text))
    if (provider) return `names a path outside the file system: ${provider.text}`
  }
  return undefined
}

// --- sed -------------------------------------------------------------------

/** Whether a `sed` run only edits its own operands: no script file, and every
 *  script free of the commands that write (`w`, `W`), run (`e`) or read (`r`,
 *  `R`) other files, and of the `s` flags `e` and `w`. */
function sedStaysPut(args: readonly Word[]): boolean {
  const scripts: Word[] = []
  let sawScriptFlag = false
  for (let i = 0; i < args.length; i++) {
    const text = args[i]!.text
    if (text === '-f' || text === '--file' || text.startsWith('--file=') || /^-[a-zA-Z]*f/.test(text)) return false
    if (text === '-e' || text === '--expression') {
      sawScriptFlag = true
      if (args[i + 1]) scripts.push(args[++i]!)
    } else if (text.startsWith('--expression=')) {
      sawScriptFlag = true
      scripts.push({ ...args[i]!, text: text.slice('--expression='.length) })
    } else if (!sawScriptFlag && !text.startsWith('-') && scripts.length === 0) {
      scripts.push(args[i]!)
    }
  }
  return scripts.length > 0 && scripts.every(s => s.literal && sedScriptStaysPut(s.text))
}

const SED_SIMPLE_COMMANDS = 'dDpPnNgGhHxlz=qQF{}'
const SED_LABEL_COMMANDS = 'btT:'
const SED_TEXT_COMMANDS = 'aic'

/** A conservative scan of one sed script; an unknown construct counts as unsafe. */
export function sedScriptStaysPut(script: string): boolean {
  let i = 0
  const n = script.length
  const skipAddress = (): void => {
    for (;;) {
      while (i < n && /\s/.test(script[i]!)) i++
      if (/[0-9$~+]/.test(script[i] ?? '')) {
        while (i < n && /[0-9$~+]/.test(script[i]!)) i++
      } else if (script[i] === '/' || script[i] === '\\') {
        const delim = script[i] === '\\' ? script[i + 1] : '/'
        i += script[i] === '\\' ? 2 : 1
        while (i < n && script[i] !== delim) i += script[i] === '\\' ? 2 : 1
        i++
        while (i < n && /[IM]/.test(script[i]!)) i++
      } else {
        break
      }
      while (i < n && /\s/.test(script[i]!)) i++
      if (script[i] === ',') {
        i++
        continue
      }
      break
    }
    while (i < n && /[\s!]/.test(script[i]!)) i++
  }
  /** Steps over one delimited part; false when it does not close. */
  const part = (delim: string): boolean => {
    while (i < n && script[i] !== delim) {
      if (script[i] === '\n') return false
      i += script[i] === '\\' ? 2 : 1
    }
    if (i >= n) return false
    i++
    return true
  }
  while (i < n) {
    while (i < n && /[\s;]/.test(script[i]!)) i++
    if (i >= n) break
    skipAddress()
    const c = script[i]
    if (c === undefined) return false
    i++
    if (c === 's' || c === 'y') {
      const delim = script[i]
      if (delim === undefined || delim === '\n' || delim === '\\') return false
      i++
      if (!part(delim) || !part(delim)) return false
      if (c === 's') {
        const flags = /^[A-Za-z0-9]*/.exec(script.slice(i))![0]
        if (/[ew]/.test(flags)) return false
        i += flags.length
      }
    } else if (SED_SIMPLE_COMMANDS.includes(c)) {
      while (i < n && /[0-9]/.test(script[i]!)) i++
    } else if (SED_LABEL_COMMANDS.includes(c) || SED_TEXT_COMMANDS.includes(c)) {
      while (i < n && script[i] !== '\n' && (SED_TEXT_COMMANDS.includes(c) || script[i] !== ';')) i++
    } else {
      return false
    }
  }
  return true
}
