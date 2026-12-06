/**
 * Contract: the paths a shell line reads, creates or changes (F-13), from the
 * command table in `shellCommandShapes`, each resolved against the directory
 * the line is in at that point, following the line's own directory changes and
 * reading its command substitutions. A path known only at run time is reported
 * with `path: null`. A nested command line (`bash -c`, `python -c`, …) is
 * named, never read. Static: nothing is expanded or looked up.
 */
import { isNativeWindowsAbsolute, shellPathToWindows } from '../utils/hostPathForm'
import { normalizeRuntimePath, pathCompareKey, resolveRuntimePath } from '../utils/runtimePaths'
import {
  commandName,
  commandWords,
  splitSimple,
  tokenizeBash,
  tokenizePowerShell,
  type ShellKind,
  type Simple,
  type Token,
  type Word,
} from '../utils/shellWords'
import { commandShape, type PathOp, type PathOperand } from './shellCommandShapes'

export type ShellDialect = ShellKind
export type { PathOp } from './shellCommandShapes'

/**
 * One path a line names. `path`: absolute, or null when only known at run time.
 * `foreign`: a Bash path with no Windows spelling on a Windows host (Git Bash's
 * own `/`, `/tmp`, `/mnt/c`) — outside every directory.
 */
export type ShellReach = {
  word: string
  path: string | null
  foreign: boolean
  op: PathOp
  /** The command walks or lists the path as a directory. */
  walks: boolean
  /** The command walks the directory's whole tree. */
  deep?: true
  /** Removes a filesystem root, a drive root or the home directory, or everything directly in one. */
  dangerous?: true
  /** A relative path named after the line changed directory. */
  afterChange?: true
  /** A read pattern resolved to an absolute pattern, for matching rules. */
  pattern?: string
}

export type ShellLineReading = {
  reach: ShellReach[]
  /** The nested command lines the line runs, as `<interpreter> <flag>`. */
  nested: string[]
  /** How many directory changes the line makes. */
  changes: number
  /** The target of a plainly written directory change the line opens with. */
  leadingChange?: string
  /** Set when the rest of the line may run without the opening change (it is
   *  joined by `;`, `||` or `&` too): the rest's paths read from the starting
   *  directory. */
  withoutChange?: ShellReach[]
}

export type ShellReachBase = {
  /** Where the line starts. */
  cwd: string
  /** The session's host cwd; its spelling says whether the host is Windows. */
  hostCwd: string
  homeDir?: string
}

type Walk = ShellReachBase & { dialect: ShellDialect; windows: boolean; out: ShellLineReading }

const MAX_NESTING = 4
/** Directories a substitution is read from before it is read as from an unknown one. */
const MAX_SUBSTITUTION_CWDS = 4
const BRACE_EXPANSION = /\{[^{}]*(?:,|\.\.)[^{}]*\}/
const NOT_A_PATH = /^(?:-|\/dev\/(?:null|stdin|stdout|stderr|tty)|nul|\$null)$/i
const PLAIN_CHANGE_TARGET = /^(?:[\\/]|[A-Za-z]:[\\/]|\.{1,2}(?:[\\/]|$))/
const LEADING_CHANGE_COMMANDS: Record<ShellDialect, ReadonlySet<string>> = {
  bash: new Set(['cd']),
  powershell: new Set(['cd', 'chdir', 'sl', 'set-location']),
}

/** PowerShell: the words from the command on, past a call operator. */
function powershellWords(simpleWords: Word[]): Word[] | null {
  let words = simpleWords.filter(w => w.text.length > 0 || !w.literal)
  while (words.length > 0 && (words[0]!.text === '&' || words[0]!.text === '.' || words[0]!.text === '')) {
    words = words.slice(1)
  }
  const head = words[0]
  return head && !head.text.startsWith('-') ? words : null
}

/** The index of the first wildcard or brace expansion in `text`, or -1. */
function firstPattern(text: string, dialect: ShellDialect): number {
  const wildcard = text.search(/[*?[]/)
  const brace = dialect === 'bash' ? text.search(BRACE_EXPANSION) : -1
  if (wildcard === -1) return brace
  return brace === -1 ? wildcard : Math.min(wildcard, brace)
}

/** The directory part of a pattern word: `src/*.ts` walks `src`. Null when a
 *  `..` follows the pattern, since the climb's end is not known. */
function patternBase(text: string, first: number): string | null {
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(text.slice(first))) return null
  const head = text.slice(0, first)
  const cut = Math.max(head.lastIndexOf('/'), head.lastIndexOf('\\'))
  if (cut === -1) return '.'
  return cut === 0 ? head.slice(0, 1) : head.slice(0, cut)
}

const UNKNOWN = { path: null, foreign: false }

/** Resolves a path text against `base` (null: unknown at this point). */
function resolveText(text: string, base: string | null, walk: Walk): { path: string | null; foreign: boolean } {
  let w = text
  if (walk.dialect === 'powershell') w = w.replace(/^(?:Microsoft\.PowerShell\.Core\\)?FileSystem::/i, '')
  if (w === '~' || /^~[\\/]/.test(w)) {
    if (!walk.homeDir) return UNKNOWN
    w = walk.homeDir + w.slice(1)
  } else if (w.startsWith('~')) {
    return UNKNOWN
  }
  if (/^[\\/]{2}[^\\/]/.test(w)) return UNKNOWN
  if (!walk.windows) {
    if (w.startsWith('/')) return { path: normalizeRuntimePath(w), foreign: false }
    return base === null ? UNKNOWN : { path: resolveRuntimePath(base, w), foreign: false }
  }
  if (/^[A-Za-z]:$/.test(w)) return { path: `${w.toUpperCase()}\\`, foreign: false }
  if (/^[A-Za-z]:[\\/]/.test(w)) return { path: normalizeRuntimePath(w.replace(/\//g, '\\')), foreign: false }
  if (walk.dialect === 'bash' && /^\/(?:cygdrive\/)?[A-Za-z](?:\/|$)/.test(w)) {
    return { path: normalizeRuntimePath(shellPathToWindows(w)), foreign: false }
  }
  if (/^[\\/]/.test(w)) {
    if (walk.dialect === 'bash') return { path: normalizeRuntimePath(w), foreign: true }
    if (base === null || !/^[A-Za-z]:/.test(base)) return UNKNOWN
    return { path: normalizeRuntimePath(base.slice(0, 2) + w.replace(/\//g, '\\')), foreign: false }
  }
  if (base === null) return UNKNOWN
  return { path: resolveRuntimePath(base, w.replace(/\//g, '\\')), foreign: false }
}

/** Resolves one operand: a read pattern walks the directory before it; a
 *  create or change target with a pattern is unknown. */
function resolveOperand(word: Word, op: PathOp, base: string | null, walk: Walk) {
  if (word.expanded) return UNKNOWN
  const first = firstPattern(word.text, walk.dialect)
  if (first === -1) return resolveText(word.text, base, walk)
  if (op !== 'read') return UNKNOWN
  const dir = patternBase(word.text, first)
  return dir === null ? UNKNOWN : resolveText(dir, base, walk)
}

/** `text`'s absolute spelling with its wildcards kept: `*.env` from `D:\p` is `D:\p\*.env`. */
function resolvePattern(text: string, base: string | null, walk: Walk): string | undefined {
  const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  const dir = cut === -1 ? '.' : cut === 0 ? text.slice(0, 1) : text.slice(0, cut)
  if (firstPattern(dir, walk.dialect) !== -1) return undefined
  const { path, foreign } = resolveText(dir, base, walk)
  if (path === null || foreign) return undefined
  return `${path.replace(/[\\/]+$/, '')}${walk.windows ? '\\' : '/'}${text.slice(cut + 1)}`
}

function isRootOrHome(path: string, foreign: boolean, homeDir: string | undefined): boolean {
  if (foreign) return path === '/'
  if (path === '/' || /^[A-Za-z]:\\?$/.test(path)) return true
  return homeDir !== undefined && pathCompareKey(path) === pathCompareKey(normalizeRuntimePath(homeDir))
}

/** Removing these reaches the home directory at run time. */
const HOME_EXPANSION = /^(?:\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME|~)(?:[\\/]\.?\*?)?[\\/]?$/i
const HOME_VARIABLE = /^(?:HOME|env:USERPROFILE|env:HOME)$/i

/** Whether removing `word` removes a root or the home directory, or everything directly in one. */
function isDangerousRemoval(word: Word, base: string | null, walk: Walk): boolean {
  if (HOME_EXPANSION.test(word.text)) return true
  if (word.leadingVariable !== undefined && HOME_VARIABLE.test(word.leadingVariable) && /^(?:[\\/]\.?\*?)?[\\/]?$/.test(word.text)) return true
  if (word.expanded) return false
  let text = word.text.replace(/[\\/]+$/, '') || word.text.slice(0, 1)
  if (text === '*' || text === '.*') text = '.'
  else if (/[\\/]\.?\*$/.test(text)) text = text.replace(/[\\/]\.?\*$/, '') || word.text.slice(0, 1)
  if (firstPattern(text, walk.dialect) !== -1) return false
  const { path, foreign } = resolveText(text, base, walk)
  return path !== null && isRootOrHome(path, foreign, walk.homeDir)
}

const isRelative = (text: string) => !/^(?:[\\/~]|[A-Za-z]:)/.test(text)

function record(operand: PathOperand, cwd: string | null, changed: boolean, walk: Walk): void {
  const { word, op } = operand
  if (NOT_A_PATH.test(word.text)) return
  const resolved = resolveOperand(word, op, cwd, walk)
  const patterned = op === 'read' && !word.expanded && firstPattern(word.text, walk.dialect) !== -1
  const pattern = patterned && resolved.path !== null && !resolved.foreign ? resolvePattern(word.text, cwd, walk) : undefined
  walk.out.reach.push({
    word: word.text,
    ...resolved,
    op,
    walks: operand.walks || patterned,
    ...(operand.deep ? { deep: true as const } : {}),
    ...(pattern ? { pattern } : {}),
    ...(operand.removes && isDangerousRemoval(word, cwd, walk) ? { dangerous: true as const } : {}),
    ...(changed && isRelative(word.text) ? { afterChange: true as const } : {}),
  })
}

type PlacedCommand = { simple: Simple; depth: number; endsPipe: boolean; afterPipe: boolean }

/** The simple commands of a token list, each with the subshell depth it runs
 *  at; Bash `( … )` and every pipeline stage but the last run in a subshell.
 *  `afterPipe`: the command reads the previous stage's output. */
function commandsWithDepth(tokens: Token[], dialect: ShellDialect): PlacedCommand[] {
  const out: PlacedCommand[] = []
  let depth = 0
  let run: Token[] = []
  let afterPipe = false
  const flush = (endsPipe: boolean) => {
    for (const simple of splitSimple(run, () => true)) out.push({ simple, depth, endsPipe, afterPipe })
    run = []
    afterPipe = endsPipe
  }
  for (const token of tokens) {
    if (token.kind === 'op' && dialect === 'bash' && (token.text === '(' || token.text === ')')) {
      flush(false)
      depth += token.text === '(' ? 1 : -1
      continue
    }
    if (token.kind === 'op') flush(token.text === '|')
    else run.push(token)
  }
  flush(false)
  return out
}

const WRITE_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>', '>&'])

/** The files a command's redirections write (`> f`, `>> f`, `&> f`) or read (`< f`). */
function redirectOperands(simple: Simple): PathOperand[] {
  const out: PathOperand[] = []
  for (const { op, target } of simple.redirects) {
    if (!target) continue
    if (op === '>&' && /^\d+$|^-$/.test(target.text)) continue
    if (WRITE_REDIRECTS.has(op)) out.push({ word: target, op: 'change', walks: false })
    else if (op === '<') out.push({ word: target, op: 'read', walks: false })
  }
  return out
}

/** Commands a wrapper runs in another directory or with words read from input. */
function wrapperEffect(simpleWords: Word[]): { chdir?: Word; unknownInput?: true } {
  const head = simpleWords.find(w => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text))
  if (!head) return {}
  const name = commandName(head)
  const at = simpleWords.indexOf(head)
  if (name === 'env') {
    for (let i = at + 1; i < simpleWords.length; i++) {
      const text = simpleWords[i]!.text
      if (text === '-C' || text === '--chdir') return simpleWords[i + 1] ? { chdir: simpleWords[i + 1] } : {}
      const eq = /^--chdir=(.+)$/.exec(text)
      if (eq) return { chdir: { ...simpleWords[i]!, text: eq[1]! } }
      if (!text.startsWith('-') && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(text)) break
    }
  }
  if (name === 'xargs') return { unknownInput: true }
  return {}
}

function walkLine(command: string, startCwd: string | null, changedAtStart: boolean, depth: number, walk: Walk): void {
  if (depth > MAX_NESTING) return
  const { tokens, nested } = walk.dialect === 'bash' ? tokenizeBash(command) : tokenizePowerShell(command)
  let cwd = startCwd
  let changed = changedAtStart
  const cwdsSeen = new Set<string | null>([cwd])
  // The cwd and change flag to return to when a subshell ends.
  const saved: Array<{ cwd: string | null; changed: boolean }> = []
  let atDepth = 0
  for (const { simple, depth: level, endsPipe, afterPipe } of commandsWithDepth(tokens, walk.dialect)) {
    while (atDepth < level) {
      saved.push({ cwd, changed })
      atDepth++
    }
    while (atDepth > level) {
      ;({ cwd, changed } = saved.pop()!)
      atDepth--
    }
    const restore = endsPipe ? { cwd, changed } : null
    walkSimple(simple, afterPipe)
    if (restore) ({ cwd, changed } = restore)
  }
  function walkSimple(simple: Simple, afterPipe: boolean): void {
    const effect = walk.dialect === 'bash' ? wrapperEffect(simple.words) : {}
    let at = cwd
    if (effect.chdir) {
      const entered = resolveOperand(effect.chdir, 'read', cwd, walk)
      walk.out.reach.push({ word: effect.chdir.text, ...entered, op: 'read', walks: true })
      at = entered.foreign ? null : entered.path
    }
    for (const operand of redirectOperands(simple)) record(operand, at, changed || at !== cwd, walk)
    const words = walk.dialect === 'bash' ? commandWords(simple.words) : powershellWords(simple.words)
    const shape = words ? commandShape(words, walk.dialect) : null
    if (!shape) return
    if (effect.unknownInput && (shape.writes || shape.operands.some(o => o.op !== 'read'))) {
      walk.out.reach.push({ word: 'xargs', path: null, foreign: false, op: 'change', walks: false })
    }
    // A PowerShell write that names no target takes it from pipeline input: known only at run time.
    if (walk.dialect === 'powershell' && afterPipe && shape.writes && shape.operands.every(o => o.op === 'read')) {
      walk.out.reach.push({ word: `| ${words![0]!.text}`, path: null, foreign: false, op: 'change', walks: false })
    }
    if (at !== cwd) {
      for (const operand of shape.operands) record(operand, at, true, walk)
      return
    }
    walkShape(shape)
  }
  function walkShape(shape: NonNullable<ReturnType<typeof commandShape>>): void {
    if (shape.nested) walk.out.nested.push(shape.nested)
    for (const operand of shape.operands) record(operand, cwd, changed, walk)
    const enter = shape.enter
    if (enter === undefined) return
    walk.out.changes++
    if (enter === 'previous') {
      walk.out.reach.push({ word: '-', path: null, foreign: false, op: 'read', walks: true })
      cwd = null
    } else {
      const word = enter === 'home' ? { kind: 'word' as const, text: '~', literal: true } : enter
      const entered = resolveOperand(word, 'read', cwd, walk)
      walk.out.reach.push({
        word: word.text,
        ...entered,
        op: 'read',
        walks: true,
        ...(changed && isRelative(word.text) ? { afterChange: true as const } : {}),
      })
      cwd = entered.foreign ? null : entered.path
    }
    changed = true
    cwdsSeen.add(cwd)
  }
  // A substitution's place on the line is not kept, so it is read from every
  // directory the line passes through.
  const substitutionCwds = cwdsSeen.size > MAX_SUBSTITUTION_CWDS ? [startCwd, null] : [...cwdsSeen]
  for (const inner of nested) {
    for (const at of substitutionCwds) walkLine(inner, at, changed, depth + 1, walk)
  }
}

type OpeningChange = { target: string; joinedPlainly: boolean; restFrom: number }

const OPENING_JOINERS: ReadonlySet<string> = new Set(['&&', ';', '||'])

/** The line's opening `cd <path>` when it is written plainly and followed by
 *  `&&`, `;` or `||`. `joinedPlainly`: the whole line is joined by `&&` and `|`
 *  only, so nothing after it runs unless the change held. */
function openingChange(command: string, walk: Walk): OpeningChange | undefined {
  const { tokens } = walk.dialect === 'bash' ? tokenizeBash(command) : tokenizePowerShell(command)
  const firstOp = tokens.findIndex(t => t.kind !== 'word')
  const joiner = tokens[firstOp]
  if (firstOp !== 2 || joiner?.kind !== 'op' || !OPENING_JOINERS.has(joiner.text)) return undefined
  const [head, target] = tokens as Word[]
  if (!LEADING_CHANGE_COMMANDS[walk.dialect].has(commandName(head!))) return undefined
  const text = target!.text
  if (target!.expanded || !target!.literal || !PLAIN_CHANGE_TARGET.test(text) || firstPattern(text, walk.dialect) !== -1) {
    return undefined
  }
  const segments = text.split(/[\\/]+/)
  const named = segments.findIndex(s => s !== '' && s !== '.' && s !== '..' && !/^[A-Za-z]:$/.test(s))
  if (named !== -1 && segments.slice(named).includes('..')) return undefined
  const { path, foreign } = resolveText(text, walk.cwd, walk)
  if (path === null || foreign) return undefined
  const joinedPlainly =
    joiner.text === '&&' && tokens.every(t => t.kind !== 'op' || t.text === '&&' || t.text === '|')
  return { target: path, joinedPlainly, restFrom: joiner.at + joiner.text.length }
}

/** Every path `command` names, in order, and its directory changes and nested
 *  lines. Never throws: a line it cannot read is one unknown path. */
export function readShellLine(command: string, dialect: ShellDialect, start: ShellReachBase): ShellLineReading {
  const out: ShellLineReading = { reach: [], nested: [], changes: 0 }
  const walk: Walk = { ...start, dialect, windows: isNativeWindowsAbsolute(start.hostCwd), out }
  try {
    walkLine(command, start.cwd, false, 0, walk)
    if (out.changes === 1) {
      const opening = openingChange(command, walk)
      if (opening?.joinedPlainly) {
        out.leadingChange = opening.target
      } else if (opening) {
        const rest = readShellLine(command.slice(opening.restFrom), dialect, start)
        if (rest.changes === 0 && rest.nested.length === 0) {
          out.leadingChange = opening.target
          out.withoutChange = rest.reach
        }
      }
    }
  } catch {
    out.reach.push({ word: command, path: null, foreign: false, op: 'change', walks: false })
  }
  return out
}
