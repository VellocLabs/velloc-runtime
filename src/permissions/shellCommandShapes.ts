/**
 * Contract: what one simple shell command does with the paths it names (F-13):
 * the words it reads, creates or changes, the directory it enters, or the
 * nested command line it runs. `words` start at the real command (wrappers
 * already stepped over). Static: nothing is expanded or looked up. A command
 * not listed here has no shape.
 */
import { commandName, type ShellKind, type Word } from '../utils/shellWords'

export type PathOp = 'read' | 'create' | 'change'

export type PathOperand = {
  word: Word
  op: PathOp
  /** The command walks or lists the path as a directory. */
  walks: boolean
  /** The command deletes what the path names. */
  removes?: true
  /** The command walks the directory's whole tree, not only its entries. */
  deep?: true
}

export type CommandShape = {
  operands: PathOperand[]
  /** The directory the command moves the shell into. */
  enter?: Word | 'home' | 'previous'
  /** The interpreter and flag of a nested command line it runs. */
  nested?: string
  /** The command creates, changes or removes the paths it names, even when it names none here. */
  writes?: true
}

export const CURRENT_DIR: Word = { kind: 'word', text: '.', literal: true }

type SplitArgs = { positional: Word[]; values: Map<string, Word[]>; flags: string[] }

function splitArgs(args: Word[], valueFlags: readonly string[]): SplitArgs {
  const takesValue = new Set(valueFlags)
  const positional: Word[] = []
  const values = new Map<string, Word[]>()
  const flags: string[] = []
  const keep = (name: string, word: Word) => values.set(name, [...(values.get(name) ?? []), word])
  let afterDashes = false
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!
    const text = word.text
    if (afterDashes || !text.startsWith('-') || text === '-') {
      positional.push(word)
    } else if (text === '--') {
      afterDashes = true
    } else {
      const eq = text.startsWith('--') ? text.indexOf('=') : -1
      const name = eq === -1 ? text : text.slice(0, eq)
      flags.push(name)
      if (eq !== -1) keep(name, { ...word, text: text.slice(eq + 1) })
      else if (takesValue.has(name) && i + 1 < args.length) keep(name, args[++i]!)
    }
  }
  return { positional, values, flags }
}

const operand = (op: PathOp, walks: boolean) => (word: Word): PathOperand => ({ word, op, walks })
const deepWalk = (word: Word): PathOperand => ({ word, op: 'read', walks: true, deep: true })
const valuesOf = (split: SplitArgs, ...names: string[]) => names.flatMap(n => split.values.get(n) ?? [])

/** Commands that read the files they name; each maps to its flags that take a value. */
const FILE_READERS: Record<string, readonly string[]> = {
  cat: [],
  head: ['-n', '-c', '--lines', '--bytes'],
  tail: ['-n', '-c', '-s', '--lines', '--bytes', '--sleep-interval', '--pid'],
  sort: ['-k', '-t', '-S', '-T', '-o', '--key', '--field-separator', '--buffer-size', '--temporary-directory', '--output'],
  uniq: ['-f', '-s', '-w'],
  wc: [],
  cut: ['-d', '-f', '-c', '-b', '--delimiter', '--fields', '--characters', '--bytes', '--output-delimiter'],
  paste: ['-d', '--delimiters'],
  column: ['-s', '-c', '-o', '-N', '-W', '-l', '--separator', '--output-separator', '--table-columns'],
  file: ['-m', '-f', '-F'],
  stat: ['-c', '--format', '--printf'],
  diff: ['-U', '-C', '-L', '-I', '-x', '-X', '--label', '--exclude', '--ignore-matching-lines'],
  cmp: ['-i', '-n', '--ignore-initial', '--bytes'],
  comm: ['--output-delimiter'],
  strings: ['-n', '-t', '-e', '--bytes', '--radix', '--encoding'],
  hexdump: ['-n', '-s', '-e', '-f'],
  od: ['-A', '-t', '-N', '-j', '-w', '--address-radix', '--format', '--read-bytes', '--skip-bytes'],
  base64: ['-w', '--wrap'],
  nl: ['-b', '-s', '-w', '-v', '-i', '-n', '-d', '-f', '-h', '-l'],
  tac: ['-s', '--separator'],
  rev: [],
  fold: ['-w', '--width'],
  expand: ['-t', '--tabs'],
  unexpand: ['-t', '--tabs'],
  fmt: ['-w', '-p', '-g', '--width', '--prefix', '--goal'],
  pr: ['-w', '-l', '-h', '-o', '-N', '-W', '--width', '--length', '--header'],
  numfmt: ['-d', '--field', '--format', '--from', '--to', '--padding', '--suffix', '--delimiter', '--from-unit', '--to-unit', '--round', '--invalid', '--header'],
  tsort: [],
  sha1sum: [],
  sha256sum: [],
  sha512sum: [],
  md5sum: [],
}

/** Commands that list the directories they name (the current one when none). */
const DIRECTORY_LISTERS: Record<string, readonly string[]> = {
  ls: ['-I', '-w', '-T', '--ignore', '--hide', '--width', '--tabsize', '--format', '--sort', '--time-style'],
  dir: ['-I', '-w', '-T', '--ignore', '--hide', '--width', '--tabsize', '--format', '--sort', '--time-style'],
  tree: ['-L', '-P', '-I', '-o', '-H', '-T', '--filelimit', '--charset'],
  du: ['-d', '-B', '-t', '-X', '--max-depth', '--block-size', '--threshold', '--exclude', '--time-style'],
}

const GREP_VALUES = [
  '-e', '-f', '-m', '-A', '-B', '-C', '-d', '-D', '--regexp', '--file', '--max-count', '--after-context',
  '--before-context', '--context', '--include', '--exclude', '--exclude-dir', '--label', '--binary-files',
  '--devices', '--directories',
]
const RG_VALUES = [
  '-e', '-f', '-g', '-t', '-T', '-m', '-A', '-B', '-C', '-j', '-M', '-E', '-r', '-d', '--regexp', '--file',
  '--glob', '--iglob', '--type', '--type-not', '--max-count', '--after-context', '--before-context', '--context',
  '--threads', '--max-columns', '--encoding', '--sort', '--sortr', '--max-depth', '--type-add', '--colors',
  '--path-separator', '--pre', '--replace', '--max-filesize',
]
const FIND_LEADING_OPTION = /^-(?:H|L|P|O\d*)$/
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

function searchShape(args: Word[], rg: boolean): CommandShape {
  const split = splitArgs(args, rg ? RG_VALUES : GREP_VALUES)
  const patternGiven = valuesOf(split, '-e', '--regexp', '-f', '--file').length > 0 || split.flags.includes('--files')
  const paths = patternGiven ? split.positional : split.positional.slice(1)
  const recursive = rg || split.flags.some(f => /^-[a-zA-Z]*[rR]/.test(f) || f === '--recursive' || f === '--dereference-recursive')
  const operands = [
    ...valuesOf(split, '-f', '--file').map(operand('read', false)),
    ...(paths.length > 0 ? paths : recursive ? [CURRENT_DIR] : []).map(recursive ? deepWalk : operand('read', false)),
  ]
  return { operands }
}

function awkShape(args: Word[]): CommandShape {
  const split = splitArgs(args, ['-f', '-v', '-F', '--file', '--assign', '--field-separator'])
  const programFiles = valuesOf(split, '-f', '--file')
  const files = (programFiles.length > 0 ? split.positional : split.positional.slice(1)).filter(w => !ASSIGNMENT.test(w.text))
  return { operands: [...programFiles, ...files].map(operand('read', false)) }
}

function jqShape(args: Word[]): CommandShape {
  const read: Word[] = []
  const positional: Word[] = []
  let fromFile = false
  for (let i = 0; i < args.length; i++) {
    const text = args[i]!.text
    if (text === '--arg' || text === '--argjson') i += 2
    else if (text === '--slurpfile' || text === '--rawfile') {
      if (args[i + 2]) read.push(args[i + 2]!)
      i += 2
    } else if (text === '-f' || text === '--from-file') {
      fromFile = true
      if (args[i + 1]) read.push(args[++i]!)
    } else if (text === '--indent' || text === '-L') i++
    else if (!text.startsWith('-') || text === '-') positional.push(args[i]!)
  }
  return { operands: [...read, ...(fromFile ? positional : positional.slice(1))].map(operand('read', false)) }
}

function sedShape(args: Word[]): CommandShape {
  const split = splitArgs(args, ['-e', '-f', '-l', '--expression', '--file', '--line-length'])
  const inPlace = split.flags.some(f => /^-[a-zA-Z]*i/.test(f) || f === '--in-place')
  const scripts = valuesOf(split, '-f', '--file')
  const scriptGiven = scripts.length > 0 || valuesOf(split, '-e', '--expression').length > 0
  const files = scriptGiven ? split.positional : split.positional.slice(1)
  return {
    operands: [...scripts.map(operand('read', false)), ...files.map(operand(inPlace ? 'change' : 'read', false))],
  }
}

function gitShape(args: Word[]): CommandShape | null {
  const operands: PathOperand[] = []
  for (let i = 0; i < args.length && args[i]!.text.startsWith('-'); i++) {
    const text = args[i]!.text
    if (text === '-C' && args[i + 1]) operands.push(operand('read', true)(args[++i]!))
    else if (text === '-c') i++
  }
  return operands.length > 0 ? { operands } : null
}

function copyShape(args: Word[], move: boolean): CommandShape {
  const split = splitArgs(args, ['-t', '-S', '--target-directory', '--suffix'])
  const target = valuesOf(split, '-t', '--target-directory')
  const sources = target.length > 0 || split.positional.length < 2 ? split.positional : split.positional.slice(0, -1)
  const destination = target.length > 0 ? target : split.positional.length < 2 ? [] : split.positional.slice(-1)
  return {
    operands: [
      ...sources.map(w => (move ? { word: w, op: 'change' as const, walks: false, removes: true as const } : operand('read', false)(w))),
      ...destination.map(operand('change', false)),
    ],
  }
}

function findShape(args: Word[]): CommandShape {
  let j = 0
  while (j < args.length && (FIND_LEADING_OPTION.test(args[j]!.text) || args[j]!.text === '-D')) {
    j += args[j]!.text === '-D' ? 2 : 1
  }
  const paths: Word[] = []
  for (; j < args.length && !/^[-(!]/.test(args[j]!.text); j++) paths.push(args[j]!)
  return { operands: (paths.length > 0 ? paths : [CURRENT_DIR]).map(deepWalk) }
}

const SHELL_RUNNER_FLAG = /^-[a-zA-Z]*c$/
/** Interpreters that run a command line given inline, and the flag that carries it. */
const NESTED_RUNNERS: Record<string, (flag: string) => boolean> = {
  bash: f => SHELL_RUNNER_FLAG.test(f),
  sh: f => SHELL_RUNNER_FLAG.test(f),
  zsh: f => SHELL_RUNNER_FLAG.test(f),
  dash: f => SHELL_RUNNER_FLAG.test(f),
  ksh: f => SHELL_RUNNER_FLAG.test(f),
  cmd: f => /^\/{1,2}[ck]$/i.test(f),
  pwsh: powershellScriptFlag,
  powershell: powershellScriptFlag,
  python: f => SHELL_RUNNER_FLAG.test(f),
  python3: f => SHELL_RUNNER_FLAG.test(f),
  py: f => SHELL_RUNNER_FLAG.test(f),
  node: f => f === '-e' || f === '-p' || f === '--eval' || f === '--print',
  perl: f => /^-[a-zA-Z]*[eE]$/.test(f),
  ruby: f => /^-[a-zA-Z]*e$/.test(f),
}

function powershellScriptFlag(flag: string): boolean {
  const f = flag.toLowerCase()
  if (f === '-c' || f === '-e' || f === '-ec') return true
  return f.length >= 3 && ('-command'.startsWith(f) || '-encodedcommand'.startsWith(f))
}

/** Options of a shell that take the next word as their value. */
const SHELL_VALUE_OPTIONS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file'])

function nestedShape(name: string, args: Word[]): CommandShape | null {
  if (name === 'eval' || name === 'iex' || name === 'invoke-expression') return { operands: [], nested: name }
  const isFlag = NESTED_RUNNERS[name]
  if (!isFlag) return null
  const powershell = name === 'pwsh' || name === 'powershell'
  const optionMark = name === 'cmd' ? '/' : '-'
  // Options end at the script or file the interpreter runs.
  for (let i = 0; i < args.length; i++) {
    const text = args[i]!.text
    if (isFlag(text)) return { operands: [], nested: `${name} ${text}` }
    if (!text.startsWith(optionMark) && !(name !== 'cmd' && text.startsWith('+'))) {
      // PowerShell runs a bare first operand as a command unless it names a script.
      return powershell && !/\.ps1$/i.test(text) ? { operands: [], nested: `${name} ${text}` } : null
    }
    if (powershell && /^-f(?:i(?:le?)?)?$/i.test(text)) return null
    if (SHELL_VALUE_OPTIONS.has(text) || (powershell && /^-(?:executionpolicy|ex|ep|workingdirectory|wd|configurationname|outputformat|inputformat|settingsfile|windowstyle)$/i.test(text))) i++
  }
  return null
}

function bashShape(words: Word[]): CommandShape | null {
  const name = commandName(words[0]!)
  const args = words.slice(1)
  if (name === 'cd' || name === 'pushd') {
    const target = args.find(w => !/^-[LPe@]+$/.test(w.text) && w.text !== '--')
    if (target === undefined) return { operands: [], enter: 'home' }
    return { operands: [], enter: target.text === '-' ? 'previous' : target }
  }
  if (name === 'popd') return { operands: [], enter: 'previous' }
  if (name === 'find') return findShape(args)
  const lister = DIRECTORY_LISTERS[name]
  if (lister) {
    const split = splitArgs(args, lister)
    const output = name === 'tree' ? valuesOf(split, '-o').map(operand('change', false)) : []
    const paths = split.positional.length > 0 ? split.positional : [CURRENT_DIR]
    const deep = name === 'tree' || name === 'du' || split.flags.some(f => /^-[a-zA-Z]*R/.test(f) || f === '--recursive')
    return { operands: [...paths.map(deep ? deepWalk : operand('read', true)), ...output] }
  }
  const reader = FILE_READERS[name]
  if (reader) {
    const split = splitArgs(args, reader)
    const output = name === 'sort' ? valuesOf(split, '-o', '--output').map(operand('change', false)) : []
    return { operands: [...split.positional.map(operand('read', false)), ...output] }
  }
  switch (name) {
    case 'grep':
    case 'egrep':
    case 'fgrep':
      return searchShape(args, false)
    case 'rg':
      return searchShape(args, true)
    case 'awk':
    case 'gawk':
    case 'mawk':
    case 'nawk':
      return awkShape(args)
    case 'jq':
      return jqShape(args)
    case 'sed':
      return sedShape(args)
    case 'git':
      return gitShape(args)
    case 'mkdir':
      return { operands: splitArgs(args, ['-m', '--mode', '--context']).positional.map(operand('create', false)), writes: true }
    case 'touch': {
      const split = splitArgs(args, ['-d', '-t', '-r', '--date', '--reference'])
      return {
        operands: [
          ...valuesOf(split, '-r', '--reference').map(operand('read', false)),
          ...split.positional.map(operand('create', false)),
        ],
        writes: true,
      }
    }
    case 'rm':
    case 'rmdir':
      return {
        operands: splitArgs(args, []).positional.map(word => ({ word, op: 'change' as const, walks: false, removes: true as const })),
        writes: true,
      }
    case 'cp':
      return { ...copyShape(args, false), writes: true }
    case 'mv':
      return { ...copyShape(args, true), writes: true }
    case 'tee':
      return { operands: splitArgs(args, []).positional.map(operand('change', false)), writes: true }
  }
  return nestedShape(name, args)
}

// --- PowerShell ------------------------------------------------------------

const PS_ENTER = new Set(['cd', 'chdir', 'sl', 'set-location', 'pushd', 'push-location'])
const PS_LEAVE = new Set(['popd', 'pop-location'])
const PS_LIST = new Set(['gci', 'ls', 'dir', 'get-childitem'])
const PS_READ = new Set([
  'gc', 'cat', 'type', 'get-content', 'gi', 'get-item', 'gp', 'get-itemproperty', 'test-path', 'rvpa',
  'resolve-path', 'get-filehash', 'fhx', 'format-hex', 'ipcsv', 'import-csv',
])
const PS_SEARCH = new Set(['sls', 'select-string'])
const PS_CREATE = new Set(['ni', 'md', 'mkdir', 'new-item'])
const PS_REMOVE = new Set(['rm', 'ri', 'del', 'erase', 'rd', 'rmdir', 'remove-item'])
const PS_MOVE = new Set(['mi', 'mv', 'move', 'move-item'])
const PS_COPY = new Set(['cp', 'cpi', 'copy', 'copy-item'])
const PS_CHANGE = new Set([
  'ren', 'rni', 'rename-item', 'sc', 'set-content', 'ac', 'add-content', 'clc', 'clear-content', 'out-file',
  'epcsv', 'export-csv',
])

const PS_PATH_PARAMS = new Set(['-path', '-literalpath', '-lp', '-pspath', '-filepath', '-fullname'])
/** Parameters of the listed cmdlets, and common ones, that take no value. */
const PS_SWITCHES = new Set([
  '-recurse', '-r', '-force', '-file', '-directory', '-hidden', '-system', '-readonly', '-followsymlink', '-name',
  '-raw', '-wait', '-passthru', '-whatif', '-confirm', '-append', '-nonewline', '-noclobber', '-asbytestream',
  '-simplematch', '-casesensitive', '-list', '-quiet', '-notmatch', '-allmatches', '-isvalid', '-relative',
  '-container', '-leaf', '-verbose', '-debug', '-notypeinformation', '-usequotes', '-includetypeinformation',
])
const PS_VALUE_PARAMS = new Set([
  '-destination', '-filter', '-include', '-exclude', '-depth', '-attributes', '-stackname', '-value',
  '-encoding', '-pattern', '-itemtype', '-type', '-name', '-newname', '-algorithm', '-inputobject', '-tail',
  '-totalcount', '-head', '-first', '-last', '-readcount', '-delimiter', '-context', '-width', '-credential',
  '-stream', '-header',
])

type PsArgs = { path: Word[] | undefined; named: Map<string, Word[]>; positional: Word[][] }

/** Groups PowerShell arguments: `-Name value` (or `-Name:value`), lists joined
 *  by commas, and positional values. */
function psArgs(args: Word[]): PsArgs {
  const named = new Map<string, Word[]>()
  const positional: Word[][] = []
  let path: Word[] | undefined
  const list = (j: number, first: Word): [Word[], number] => {
    const out = [first]
    while (args[j + 1]?.continues) out.push(args[++j]!)
    return [out, j]
  }
  for (let j = 0; j < args.length; j++) {
    const word = args[j]!
    const param = /^(-[A-Za-z]+)(?::(.*))?$/.exec(word.text)
    if (!param) {
      const [values, end] = list(j, word)
      positional.push(values)
      j = end
      continue
    }
    const name = param[1]!.toLowerCase()
    if (!PS_PATH_PARAMS.has(name) && !PS_VALUE_PARAMS.has(name)) {
      // An unknown parameter takes the next word unless it is a known switch.
      if (!PS_SWITCHES.has(name) && args[j + 1] && param[2] === undefined && !/^-[A-Za-z]/.test(args[j + 1]!.text)) {
        j = list(j + 1, args[j + 1]!)[1]
      }
      continue
    }
    let values: Word[] = []
    if (param[2] !== undefined) [values, j] = list(j, { ...word, text: param[2] })
    else if (args[j + 1]) [values, j] = list(j + 1, args[j + 1]!)
    if (PS_PATH_PARAMS.has(name)) path = values
    else named.set(name, values)
  }
  return { path, named, positional }
}

function powershellShape(words: Word[]): CommandShape | null {
  const name = commandName(words[0]!)
  const args = words.slice(1)
  const parsed = psArgs(args)
  const first = parsed.path ?? parsed.positional[0] ?? []
  if (PS_ENTER.has(name)) {
    const target = first[0]
    if (target === undefined) return { operands: [] }
    return { operands: [], enter: target.text === '-' ? 'previous' : target }
  }
  if (PS_LEAVE.has(name)) return { operands: [], enter: 'previous' }
  if (PS_LIST.has(name)) {
    const deep = args.some(w => /^-(?:recurse|r|depth)(?::.*)?$/i.test(w.text))
    return { operands: (first.length > 0 ? first : [CURRENT_DIR]).map(deep ? deepWalk : operand('read', true)) }
  }
  if (PS_READ.has(name)) return { operands: first.map(operand('read', false)) }
  if (PS_SEARCH.has(name)) {
    const paths = parsed.path ?? parsed.positional[parsed.named.has('-pattern') ? 0 : 1] ?? []
    return { operands: paths.map(operand('read', false)) }
  }
  if (PS_CREATE.has(name)) return { operands: first.map(operand('create', parsed.named.has('-name'))), writes: true }
  if (PS_REMOVE.has(name)) {
    return { operands: first.map(word => ({ word, op: 'change' as const, walks: false, removes: true as const })), writes: true }
  }
  if (PS_MOVE.has(name) || PS_COPY.has(name)) {
    const destination = parsed.named.get('-destination') ?? (parsed.path ? parsed.positional[0] : parsed.positional[1]) ?? []
    const move = PS_MOVE.has(name)
    return {
      operands: [
        ...first.map(word => (move ? { word, op: 'change' as const, walks: false, removes: true as const } : operand('read', false)(word))),
        ...destination.map(operand('change', false)),
      ],
      writes: true,
    }
  }
  if (PS_CHANGE.has(name)) return { operands: first.map(operand('change', false)), writes: true }
  return nestedShape(name, args)
}

/** The shape of one simple command, from its real command word on. */
export function commandShape(words: Word[], dialect: ShellKind): CommandShape | null {
  if (words.length === 0) return null
  return dialect === 'bash' ? bashShape(words) : powershellShape(words)
}
