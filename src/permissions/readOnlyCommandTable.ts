/**
 * Contract: the per-command half of the read-only shell classifier (F-13).
 * `commandIsReadOnly(name, args, shell)` answers for one command whose name
 * is a plain lowercase word and whose arguments are the words after it.
 * Every command with an argument rule needs literal arguments: a variable or
 * a glob could expand into an option the rule refuses.
 * Security: deny by default — an unknown command, an unknown subcommand, or
 * any option or operand listed as writing or executing makes it not read-only.
 */
import type { ShellKind, Word } from '../utils/shellWords'

/** How one command's options are read. */
type OptionSyntax = {
  /** Options that take the next word (or the rest of a short cluster) as value. */
  values?: readonly string[]
  /** Options that write or execute: present → not read-only. */
  refused?: readonly string[]
  /** The tool accepts any unambiguous prefix of a long option (GNU getopt). */
  longPrefixes?: boolean
  /** Short options never cluster (`-cols 8` is one option). */
  wholeWords?: boolean
  /** A value letter in a short cluster takes the next word and the cluster
   *  goes on (`tree -Po '*' out`: `-P '*'`, then `-o out`). */
  clusterValuesFollow?: boolean
  /** At most this many operands; more name an output file or a new value. */
  maxOperands?: number
  /** Every operand must satisfy this. */
  operand?: (text: string) => boolean
}

type Parsed = { options: string[]; operands: string[] }

function parseOptions(args: readonly string[], syntax: OptionSyntax): Parsed {
  const values = new Set(syntax.values ?? [])
  const options: string[] = []
  const operands: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--') {
      operands.push(...args.slice(i + 1))
      break
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      const name = eq === -1 ? arg : arg.slice(0, eq)
      options.push(name)
      if (eq === -1 && values.has(name)) i++
      continue
    }
    if (arg.startsWith('-') && arg.length > 1) {
      if (syntax.wholeWords) {
        options.push(arg)
        if (values.has(arg)) i++
        continue
      }
      for (let c = 1; c < arg.length; c++) {
        const name = `-${arg[c]}`
        options.push(name)
        if (!values.has(name)) continue
        if (syntax.clusterValuesFollow) {
          i++
          continue
        }
        if (c === arg.length - 1) i++
        break
      }
      continue
    }
    operands.push(arg)
  }
  return { options, operands }
}

function optionRefused(option: string, syntax: OptionSyntax): boolean {
  const refused = syntax.refused ?? []
  if (refused.includes(option)) return true
  return (
    syntax.longPrefixes === true &&
    option.startsWith('--') &&
    option.length >= 3 &&
    refused.some(r => r.startsWith('--') && r.startsWith(option))
  )
}

function satisfiesSyntax(args: readonly string[], syntax: OptionSyntax): boolean {
  const parsed = parseOptions(args, syntax)
  if (parsed.options.some(o => optionRefused(o, syntax))) return false
  if (syntax.maxOperands !== undefined && parsed.operands.length > syntax.maxOperands) return false
  if (syntax.operand && !parsed.operands.every(syntax.operand)) return false
  return true
}

// ---------------------------------------------------------------------------
// Commands read-only with any arguments
// ---------------------------------------------------------------------------

/** Reads and printers with no option that writes or runs anything. */
const ANY_ARGUMENTS_SHARED: readonly string[] = [
  'ls', 'cat', 'head', 'tail', 'wc', 'echo', 'which', 'type', 'stat',
  'basename', 'dirname', 'realpath', 'readlink', 'printenv', 'uname', 'df', 'du',
  'grep', 'egrep', 'fgrep', 'cut', 'column', 'nl', 'tac', 'rev', 'fold', 'paste',
  'comm', 'cmp', 'diff', 'tr', 'od', 'hexdump', 'strings', 'base64', 'cksum',
  'md5sum', 'sha1sum', 'sha256sum', 'id', 'groups', 'ps', 'seq', 'true', 'false',
  'dir', 'sleep', 'exit',
]

/** PowerShell cmdlets and aliases that only read or format. */
const ANY_ARGUMENTS_POWERSHELL: readonly string[] = [
  'get-childitem', 'gci', 'get-content', 'gc', 'get-location', 'gl', 'get-item',
  'gi', 'get-itemproperty', 'gp', 'test-path', 'resolve-path', 'select-string',
  'sls', 'get-command', 'gcm', 'get-member', 'gm', 'measure-object', 'measure',
  'select-object', 'select', 'where-object', 'where', 'sort-object',
  'format-list', 'fl', 'format-table', 'ft', 'get-process', 'get-date',
  'write-output', 'write-host', 'get-help', 'help', 'get-alias', 'get-variable',
  'out-string', 'out-null', 'start-sleep',
]

// ---------------------------------------------------------------------------
// Commands read-only only with some arguments
// ---------------------------------------------------------------------------

type ArgumentRule = (args: readonly string[]) => boolean

const syntaxRule = (syntax: OptionSyntax): ArgumentRule => args => satisfiesSyntax(args, syntax)
const noArguments: ArgumentRule = args => args.length === 0
const onlyArguments =
  (...allowed: string[]): ArgumentRule =>
  args =>
    args.length === 1 && allowed.includes(args[0]!)

const RIPGREP: OptionSyntax = { refused: ['--pre', '--hostname-bin'] }

const ARGUMENT_RULES_SHARED: Record<string, ArgumentRule> = {
  // `sort -o out` writes; `--compress-program` runs a program.
  sort: syntaxRule({
    values: ['-k', '--key', '-t', '--field-separator', '-S', '--buffer-size', '-T',
      '--temporary-directory', '--parallel', '--files0-from', '--batch-size',
      '--random-source', '--sort'],
    refused: ['-o', '--output', '--compress-program'],
    longPrefixes: true,
  }),
  // `uniq in out` writes its second operand.
  uniq: syntaxRule({
    values: ['-f', '--skip-fields', '-s', '--skip-chars', '-w', '--check-chars'],
    maxOperands: 1,
  }),
  // `xxd in out` writes its second operand.
  xxd: syntaxRule({
    values: ['-c', '-cols', '-g', '-groupsize', '-l', '-len', '-s', '-seek', '-o',
      '-offset', '-n', '-name'],
    wholeWords: true,
    maxOperands: 1,
  }),
  // `tree -o file` writes; `-R` writes an HTML page in every directory.
  tree: syntaxRule({
    values: ['-L', '-P', '-I', '-H', '-T', '--charset', '--filelimit', '--timefmt', '--sort'],
    refused: ['-o', '-R'],
    clusterValuesFollow: true,
  }),
  // `date -s` and a bare `MMDDhhmm` operand set the clock; `+FORMAT` prints.
  date: syntaxRule({
    values: ['-d', '--date', '-r', '--reference', '-f', '--file'],
    refused: ['-s', '--set'],
    longPrefixes: true,
    operand: text => text.startsWith('+'),
  }),
  // `hostname name` and `hostname -F file` set the host name.
  hostname: syntaxRule({ refused: ['-F', '--file', '-b', '--boot'], longPrefixes: true, maxOperands: 0 }),
  rg: syntaxRule(RIPGREP),
  ripgrep: syntaxRule(RIPGREP),
  // `file -C` compiles a magic file next to it.
  file: syntaxRule({ values: ['-m', '--magic-file', '-F', '--separator', '-e', '--exclude', '-P', '--parameter'],
    refused: ['-C', '--compile'], longPrefixes: true }),
  pwd: noArguments,
  whoami: noArguments,
  env: noArguments,
  sed: sedPrintsOnly,
  git: gitReadOnly,
  gh: ghReadOnly,
  // Version queries: exactly one version flag, nothing else.
  node: onlyArguments('-v', '--version'),
  python: onlyArguments('-V', '--version'),
  python3: onlyArguments('-V', '--version'),
  py: onlyArguments('-V', '--version'),
  pip: onlyArguments('-V', '--version'),
  pip3: onlyArguments('-V', '--version'),
  npm: onlyArguments('-v', '--version'),
  deno: onlyArguments('-V', '--version'),
  bun: onlyArguments('-v', '--version'),
  rustc: onlyArguments('-V', '--version'),
  cargo: onlyArguments('-V', '--version'),
  java: onlyArguments('-version', '--version'),
  dotnet: onlyArguments('--version'),
  // A directory change to the current directory changes nothing.
  cd: onlyArguments('.', './', '.\\'),
  chdir: onlyArguments('.', './', '.\\'),
}

/** `find` actions that delete, write a file or run a program. */
const FIND_ACTIONS: ReadonlySet<string> = new Set([
  '-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls',
])

const ARGUMENT_RULES_BASH: Record<string, ArgumentRule> = {
  // A search that only lists; PowerShell's `find` is a different program.
  find: args => !args.some(arg => FIND_ACTIONS.has(arg)),
}

const ARGUMENT_RULES_POWERSHELL: Record<string, ArgumentRule> = {
  'set-location': onlyArguments('.', './', '.\\'),
  sl: onlyArguments('.', './', '.\\'),
}

// ---------------------------------------------------------------------------
// sed: print-only scripts under -n
// ---------------------------------------------------------------------------

const SED_ADDRESS = String.raw`(?:\d+(?:~\d+)?|\$|/(?:[^/\\]|\\.)*/[IM]?)`
const SED_SECOND_ADDRESS = String.raw`(?:${SED_ADDRESS}|[+~]\d+)`
const SED_PRINT_COMMAND = new RegExp(
  String.raw`^(?:${SED_ADDRESS}(?:\s*,\s*${SED_SECOND_ADDRESS})?)?\s*!?\s*(?:p|=|[qQ]\s*\d*)$`,
)

function sedScriptPrintsOnly(script: string): boolean {
  const commands = script.split(';').map(c => c.trim())
  return commands.some(c => c.length > 0) && commands.every(c => c.length === 0 || SED_PRINT_COMMAND.test(c))
}

/** `sed -n` with scripts that only print lines, quit or print line numbers. */
function sedPrintsOnly(args: readonly string[]): boolean {
  let quiet = false
  let scriptFromOption = false
  const scripts: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '-e' || arg === '--expression') {
      const script = args[++i]
      if (script === undefined) return false
      scripts.push(script)
      scriptFromOption = true
    } else if (arg.startsWith('--expression=')) {
      scripts.push(arg.slice('--expression='.length))
      scriptFromOption = true
    } else if (['--quiet', '--silent'].includes(arg)) {
      quiet = true
    } else if (['--regexp-extended', '--separate', '--unbuffered', '--null-data', '--posix'].includes(arg)) {
      continue
    } else if (arg.startsWith('-') && arg !== '-') {
      if (!/^-[nErsuz]+$/.test(arg)) return false
      if (arg.includes('n')) quiet = true
    } else if (!scriptFromOption && scripts.length === 0) {
      scripts.push(arg)
    }
  }
  return quiet && scripts.length > 0 && scripts.every(sedScriptPrintsOnly)
}

// ---------------------------------------------------------------------------
// git
// ---------------------------------------------------------------------------

/** Valueless global options that change no target. `-C`, `-c`, `--git-dir`,
 *  `--work-tree` and `--exec-path` are absent: they move or reconfigure git. */
const GIT_PLAIN_GLOBALS: ReadonlySet<string> = new Set([
  '--no-pager', '-P', '-p', '--paginate', '--no-optional-locks', '--literal-pathspecs',
  '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--no-replace-objects',
])

/** Subcommands that only read, before their own option checks. */
const GIT_READING_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status', 'log', 'diff', 'show', 'rev-parse', 'describe', 'blame', 'ls-files',
  'ls-tree', 'cat-file', 'shortlog', 'reflog', 'whatchanged', 'version',
])

type ListingSubcommand = 'branch' | 'tag' | 'remote'

/** The options a list form of branch, tag and remote may carry, by exact
 *  name: git also takes a prefix of a long option, so a prefix of a
 *  ref-changing option (`--set-upstream-t=x`) must not match. */
const GIT_LIST_OPTIONS: Record<ListingSubcommand, { long: ReadonlySet<string>; letters: string }> = {
  branch: {
    long: new Set(['--list', '--all', '--remotes', '--verbose', '--show-current', '--contains',
      '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format', '--color',
      '--no-color', '--column', '--no-column', '--ignore-case', '--abbrev', '--no-abbrev']),
    letters: 'arlvi',
  },
  tag: {
    long: new Set(['--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at',
      '--sort', '--format', '--color', '--column', '--no-column', '--ignore-case']),
    letters: 'lni0123456789',
  },
  remote: { long: new Set(['--verbose']), letters: 'v' },
}

/** Whether one word is a listing option of `sub`: a long option by its name
 *  before `=`, a short cluster when every letter lists. */
function listsOnly(sub: ListingSubcommand, arg: string): boolean {
  const { long, letters } = GIT_LIST_OPTIONS[sub]
  if (arg.startsWith('--')) return long.has(arg.split('=')[0]!)
  return arg.length > 1 && arg.startsWith('-') && [...arg.slice(1)].every(letter => letters.includes(letter))
}

const GIT_CONFIG_READS: ReadonlySet<string> = new Set(['--get', '--get-all', '--get-regexp', '--list', '-l'])
const GIT_CONFIG_WRITES: ReadonlySet<string> = new Set([
  '--add', '--unset', '--unset-all', '--replace-all', '--rename-section',
  '--remove-section', '-e', '--edit',
])

/** `reflog` actions that drop entries. */
const GIT_REFLOG_CHANGES: ReadonlySet<string> = new Set(['expire', 'delete', 'drop'])

function gitReadOnly(args: readonly string[]): boolean {
  if (args.length === 1 && args[0] === '--version') return true
  let at = 0
  while (at < args.length && args[at]!.startsWith('-')) {
    if (!GIT_PLAIN_GLOBALS.has(args[at]!)) return false
    at++
  }
  const sub = args[at]
  const rest = args.slice(at + 1)
  if (sub === undefined) return false
  if (GIT_READING_SUBCOMMANDS.has(sub)) {
    // Diff options shared by log/diff/show: `--output` (any unambiguous
    // prefix) writes a file, `--ext-diff` runs the configured diff program.
    if (rest.some(a => a.startsWith('--ou') || a === '--ext-diff')) return false
    if (sub === 'reflog') {
      const action = rest.find(a => !a.startsWith('-'))
      if (action !== undefined && GIT_REFLOG_CHANGES.has(action)) return false
    }
    return true
  }
  if (sub === 'branch' || sub === 'tag' || sub === 'remote') {
    return rest.every(a => listsOnly(sub, a))
  }
  if (sub === 'config') {
    if (rest.some(a => GIT_CONFIG_WRITES.has(a))) return false
    if (rest.some(a => GIT_CONFIG_READS.has(a))) return true
    const action = rest.find(a => !a.startsWith('-'))
    return action === 'get' || action === 'list'
  }
  return false
}

// ---------------------------------------------------------------------------
// gh
// ---------------------------------------------------------------------------

/** Built-in nouns: a user alias may not shadow them, so `gh <noun>` is gh's own. */
const GH_NOUNS: ReadonlySet<string> = new Set([
  'pr', 'issue', 'run', 'repo', 'release', 'workflow', 'label', 'gist', 'cache',
  'secret', 'variable', 'ruleset', 'org', 'project',
])
const GH_READING_VERBS: ReadonlySet<string> = new Set(['view', 'list', 'status', 'diff'])

/** `gh <noun> <verb> …` with the noun and verb as the first two words, so an
 *  option's value is never taken for either. */
function ghReadOnly(args: readonly string[]): boolean {
  const [noun, verb] = args
  return noun !== undefined && verb !== undefined && GH_NOUNS.has(noun) && GH_READING_VERBS.has(verb)
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

const ANY_ARGUMENTS: Record<ShellKind, ReadonlySet<string>> = {
  bash: new Set(ANY_ARGUMENTS_SHARED),
  powershell: new Set([...ANY_ARGUMENTS_SHARED, ...ANY_ARGUMENTS_POWERSHELL]),
}

const ARGUMENT_RULES: Record<ShellKind, Record<string, ArgumentRule>> = {
  bash: { ...ARGUMENT_RULES_SHARED, ...ARGUMENT_RULES_BASH },
  powershell: { ...ARGUMENT_RULES_SHARED, ...ARGUMENT_RULES_POWERSHELL },
}

/** Whether the command `name` (lowercase) run with `args` only reads. */
export function commandIsReadOnly(name: string, args: readonly Word[], shell: ShellKind): boolean {
  if (ANY_ARGUMENTS[shell].has(name)) return true
  // Bash `printf -v 'a[$(cmd)]'` evaluates the subscript; any other first
  // word is the format and the rest only fill it.
  if (name === 'printf') return args.length === 0 || (args[0]!.literal && !args[0]!.text.startsWith('-'))
  const rule = Object.prototype.hasOwnProperty.call(ARGUMENT_RULES[shell], name) ? ARGUMENT_RULES[shell][name] : undefined
  if (rule === undefined) return false
  if (!args.every(a => a.literal)) return false
  return rule(args.map(a => a.text))
}
