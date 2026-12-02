/**
 * Contract: the directories a shell line reaches (F-13). Reads the commands that
 * enter or walk a directory — Bash `cd`, `pushd`, `find`, `ls`, `tree`, `du`;
 * PowerShell `Set-Location`, `Push-Location`, `Get-ChildItem` and their aliases —
 * also inside `bash -c` / `pwsh -Command` lines and command substitutions, and
 * resolves each path against the directory the line is in at that point,
 * following the line's own `cd`s. A path known only at run time (a variable, a
 * substitution, a `cd` into one) is reported with `path: null`.
 */
import { isNativeWindowsAbsolute, shellPathToWindows } from '../utils/hostPathForm'
import { normalizeRuntimePath, resolveRuntimePath } from '../utils/runtimePaths'
import {
  commandName,
  commandWords,
  nestedScript,
  splitSimple,
  tokenizeBash,
  tokenizePowerShell,
  type ShellKind,
  type Word,
} from '../utils/shellWords'

export type ShellDialect = ShellKind

/**
 * One path a line reaches. `path`: absolute, or null when only known at run
 * time. `foreign`: a Bash path with no Windows spelling on a Windows host (Git
 * Bash's own `/`, `/tmp`, `/mnt/c`) — outside every directory.
 */
export type ShellReach = { word: string; path: string | null; foreign: boolean }

export type ShellReachBase = {
  /** Where the line starts. */
  cwd: string
  /** The session's host cwd; its spelling says whether the host is Windows. */
  hostCwd: string
  homeDir?: string
}

const MAX_NESTING = 4
/** Directories a substitution is read from before it is read as from an unknown one. */
const MAX_SUBSTITUTION_CWDS = 4
const BRACE_EXPANSION = /\{[^{}]*(?:,|\.\.)[^{}]*\}/
const CMD_VARIABLE = /%[^%\s]+%|![^!\s]+!/

const BASH_ENTER = new Set(['cd', 'pushd'])
const BASH_LIST = new Set(['ls', 'tree', 'du', 'dir'])
const FIND_LEADING_OPTION = /^-(?:H|L|P|O\d*)$/

const PS_ENTER = new Set(['cd', 'chdir', 'sl', 'set-location', 'pushd', 'push-location'])
const PS_LIST = new Set(['gci', 'ls', 'dir', 'get-childitem'])
const PS_PATH_PARAM = /^-(?:path|literalpath|lp|pspath)(?::(.*))?$/i
const PS_VALUE_PARAMS = new Set(['-filter', '-include', '-exclude', '-depth', '-attributes', '-stackname'])

/** What one simple command does to directories: the words it walks, the word
 *  it enters, or a nested line it runs. */
type Targets = {
  paths: Word[]
  enter?: Word | 'home' | 'previous'
  nested?: { line: string; dialect: ShellDialect } | { unknown: string }
}

const DOT: Word = { kind: 'word', text: '.', literal: true }

function nestedLine(name: string, args: Word[]): Targets['nested'] | undefined {
  const script = nestedScript(name, args)
  if (!script) return undefined
  const expanded = script.words.find(w => w.expanded)
  if (expanded) return { unknown: expanded.text }
  const line =
    script.words.length === 1
      ? script.words[0]!.text
      : script.words.map(w => (/\s/.test(w.text) ? `"${w.text}"` : w.text)).join(' ')
  if (name !== 'cmd') return { line, dialect: script.shell }
  // cmd: `&` separates commands, `%x%` / `!x!` expand, and a backslash is a
  // path separator — doubled so the Bash reading keeps it.
  const variable = CMD_VARIABLE.exec(line)
  if (variable) return { unknown: variable[0] }
  return { line: line.replace(/\\/g, '\\\\'), dialect: 'bash' }
}

function bashTargets(simpleWords: Word[]): Targets | null {
  const words = commandWords(simpleWords)
  if (!words) return null
  const name = commandName(words[0]!)
  const args = words.slice(1)
  if (BASH_ENTER.has(name)) {
    const target = args.find(w => !/^-[LPe@]+$/.test(w.text))
    if (target === undefined) return { paths: [], enter: 'home' }
    return { paths: [], enter: target.text === '-' ? 'previous' : target }
  }
  if (name === 'find') {
    let j = 0
    while (j < args.length && (FIND_LEADING_OPTION.test(args[j]!.text) || args[j]!.text === '-D')) {
      j += args[j]!.text === '-D' ? 2 : 1
    }
    const paths: Word[] = []
    for (; j < args.length && !/^[-(!]/.test(args[j]!.text); j++) paths.push(args[j]!)
    return { paths: paths.length > 0 ? paths : [DOT] }
  }
  if (BASH_LIST.has(name)) {
    const paths: Word[] = []
    let afterDashes = false
    for (const word of args) {
      if (!afterDashes && word.text === '--') afterDashes = true
      else if (afterDashes || !word.text.startsWith('-')) paths.push(word)
    }
    return { paths: paths.length > 0 ? paths : [DOT] }
  }
  const nested = nestedLine(name, args)
  return nested ? { paths: [], nested } : null
}

function powershellTargets(simpleWords: Word[]): Targets | null {
  let words = simpleWords.filter(w => w.text.length > 0 || !w.literal)
  while (words.length > 0 && (words[0]!.text === '&' || words[0]!.text === '.' || words[0]!.text === '')) {
    words = words.slice(1)
  }
  const head = words[0]
  if (!head || head.text.startsWith('-')) return null
  const name = commandName(head)
  const args = words.slice(1)
  const isEnter = PS_ENTER.has(name)
  if (!isEnter && !PS_LIST.has(name)) {
    const nested = nestedLine(name, args)
    return nested ? { paths: [], nested } : null
  }
  let named: Word[] | undefined
  let positional: Word[] | undefined
  for (let j = 0; j < args.length; j++) {
    const word = args[j]!
    const param = PS_PATH_PARAM.exec(word.text)
    if (param) {
      named = param[1] ? [{ ...word, text: param[1] }] : args[j + 1] ? [args[++j]!] : []
      while (args[j + 1]?.continues) named.push(args[++j]!)
    } else if (word.text.startsWith('-')) {
      if (PS_VALUE_PARAMS.has(word.text.toLowerCase())) j++
      while (args[j + 1]?.continues) j++
    } else if (positional === undefined) {
      positional = [word]
      while (args[j + 1]?.continues) positional.push(args[++j]!)
    }
  }
  const targets = named ?? positional ?? []
  if (isEnter) {
    const target = targets[0]
    if (target === undefined) return { paths: [] }
    return { paths: [], enter: target.text === '-' ? 'previous' : target }
  }
  return { paths: targets.length > 0 ? targets : [DOT] }
}

/** The directory part of a glob word: `src/*.ts` walks `src`. Null when a
 *  `..` follows the first wildcard, since the climb's end is not known. */
function globBase(text: string): string | null {
  const first = text.search(/[*?[]/)
  if (first === -1) return text
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(text.slice(first))) return null
  const head = text.slice(0, first)
  const cut = Math.max(head.lastIndexOf('/'), head.lastIndexOf('\\'))
  if (cut === -1) return '.'
  return cut === 0 ? head.slice(0, 1) : head.slice(0, cut)
}

/** Resolves one path word against `base` (null: unknown at this point). */
function resolveWord(
  word: Word,
  base: string | null,
  dialect: ShellDialect,
  windows: boolean,
  homeDir: string | undefined,
): { path: string | null; foreign: boolean } {
  const unknown = { path: null, foreign: false }
  if (word.expanded) return unknown
  if (dialect === 'bash' && BRACE_EXPANSION.test(word.text)) return unknown
  let w = word.literal ? word.text : globBase(word.text)
  if (w === null) return unknown
  if (dialect === 'powershell') w = w.replace(/^(?:Microsoft\.PowerShell\.Core\\)?FileSystem::/i, '')
  if (w === '~' || /^~[\\/]/.test(w)) {
    if (!homeDir) return unknown
    w = homeDir + w.slice(1)
  } else if (w.startsWith('~')) {
    return unknown
  }
  if (!windows) {
    if (w.startsWith('/')) return { path: normalizeRuntimePath(w), foreign: false }
    return base === null ? unknown : { path: resolveRuntimePath(base, w), foreign: false }
  }
  if (/^[A-Za-z]:$/.test(w)) return { path: `${w.toUpperCase()}\\`, foreign: false }
  if (/^[A-Za-z]:[\\/]/.test(w)) return { path: normalizeRuntimePath(w.replace(/\//g, '\\')), foreign: false }
  if (/^[\\/]{2}[^\\/]/.test(w)) return { path: normalizeRuntimePath(w.replace(/\//g, '\\')), foreign: false }
  if (dialect === 'bash' && /^\/(?:cygdrive\/)?[A-Za-z](?:\/|$)/.test(w)) {
    return { path: normalizeRuntimePath(shellPathToWindows(w)), foreign: false }
  }
  if (/^[\\/]/.test(w)) {
    if (dialect === 'bash') return { path: w, foreign: true }
    if (base === null || !/^[A-Za-z]:/.test(base)) return unknown
    return { path: normalizeRuntimePath(base.slice(0, 2) + w.replace(/\//g, '\\')), foreign: false }
  }
  if (base === null) return unknown
  return { path: resolveRuntimePath(base, w.replace(/\//g, '\\')), foreign: false }
}

function walk(
  command: string,
  dialect: ShellDialect,
  startCwd: string | null,
  start: ShellReachBase,
  windows: boolean,
  depth: number,
  reached: ShellReach[],
): void {
  if (depth > MAX_NESTING) return
  const { tokens, nested } = dialect === 'bash' ? tokenizeBash(command) : tokenizePowerShell(command)
  let cwd = startCwd
  const cwdsSeen = new Set<string | null>([cwd])
  for (const simple of splitSimple(tokens, () => true)) {
    const targets = dialect === 'bash' ? bashTargets(simple.words) : powershellTargets(simple.words)
    if (!targets) continue
    for (const word of targets.paths) {
      reached.push({ word: word.text, ...resolveWord(word, cwd, dialect, windows, start.homeDir) })
    }
    if (targets.nested && 'unknown' in targets.nested) {
      reached.push({ word: targets.nested.unknown, path: null, foreign: false })
    } else if (targets.nested) {
      walk(targets.nested.line, targets.nested.dialect, cwd, start, windows, depth + 1, reached)
    }
    const enter = targets.enter
    if (enter === undefined) continue
    if (enter === 'previous') {
      reached.push({ word: '-', path: null, foreign: false })
      cwd = null
      cwdsSeen.add(cwd)
      continue
    }
    const word = enter === 'home' ? { kind: 'word' as const, text: '~', literal: true } : enter
    const entered = resolveWord(word, cwd, dialect, windows, start.homeDir)
    reached.push({ word: word.text, ...entered })
    cwd = entered.foreign ? null : entered.path
    cwdsSeen.add(cwd)
  }
  // A substitution's place on the line is not kept, so it is read from every
  // directory the line passes through.
  const substitutionCwds = cwdsSeen.size > MAX_SUBSTITUTION_CWDS ? [startCwd, null] : [...cwdsSeen]
  for (const inner of nested) {
    for (const at of substitutionCwds) walk(inner, dialect, at, start, windows, depth + 1, reached)
  }
}

/** Every path `command` enters or walks, in order. Never throws. */
export function shellPathReach(command: string, dialect: ShellDialect, start: ShellReachBase): ShellReach[] {
  const reached: ShellReach[] = []
  try {
    walk(command, dialect, start.cwd, start, isNativeWindowsAbsolute(start.hostCwd), 0, reached)
  } catch {
    reached.push({ word: command, path: null, foreign: false })
  }
  return reached
}
