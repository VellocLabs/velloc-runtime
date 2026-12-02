/**
 * Contract: the directories a shell line reaches (F-13). Reads the commands that
 * enter or walk a directory — Bash `cd`, `pushd`, `find`, `ls`, `tree`, `du`;
 * PowerShell `Set-Location`, `Push-Location`, `Get-ChildItem` and their aliases —
 * and resolves each path argument against the directory the line is in at that
 * point, following the line's own `cd`s. Quoted text and heredoc bodies are data.
 * A path known only at run time (a variable, a substitution, a `cd` into one) is
 * reported with `path: null`. Not a shell parser.
 */
import { splitCommandSimple } from '../toolkit/builtin/glic/bashCommandUtils'
import { isNativeWindowsAbsolute, shellPathToWindows } from '../utils/hostPathForm'
import { normalizeRuntimePath, resolveRuntimePath } from '../utils/runtimePaths'

export type ShellDialect = 'bash' | 'powershell'

/**
 * One path a line reaches. `path`: absolute, or null when only known at run
 * time. `foreign`: a Bash path with no Windows spelling on a Windows host (Git
 * Bash's own `/`, `/tmp`, `/mnt/c`, a UNC share) — outside every directory.
 */
export type ShellReach = { word: string; path: string | null; foreign: boolean }

export type ShellReachBase = {
  /** Where the line starts. */
  cwd: string
  /** The session's host cwd; its spelling says whether the host is Windows. */
  hostCwd: string
  homeDir?: string
}

const BASH_PREFIX_WORDS = new Set([
  'then', 'do', 'else', '!', 'env', 'sudo', 'command', 'builtin', 'exec', 'nohup', 'nice', 'time',
])
const BASH_ENTER = new Set(['cd', 'pushd'])
const BASH_LIST = new Set(['ls', 'tree', 'du', 'dir'])
const FIND_LEADING_OPTION = /^-(?:H|L|P|O\d*)$/

const PS_ENTER = new Set(['cd', 'chdir', 'sl', 'set-location', 'pushd', 'push-location'])
const PS_LIST = new Set(['gci', 'ls', 'dir', 'get-childitem'])
const PS_PATH_PARAM = /^-(?:path|literalpath|lp|pspath)(?::(.*))?$/i
const PS_VALUE_PARAMS = new Set(['-filter', '-include', '-exclude', '-depth', '-attributes', '-stackname'])

/**
 * Turns each newline outside quotes into `;`, and each `$(` (and in Bash each
 * backtick) into `$;`, so the text they open reads as a command of its own and
 * the word they stood in stays unknown. Bash heredoc bodies are dropped.
 */
function breakUnquoted(command: string, dialect: ShellDialect): string {
  let out = ''
  let quote: string | null = null
  const heredocs: { delimiter: string; stripTabs: boolean }[] = []
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (quote !== null) {
      if (ch === '\\' && quote === '"' && dialect === 'bash' && i + 1 < command.length) {
        out += ch + command[++i]!
        continue
      }
      if (ch === quote) quote = null
      out += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
    } else if (dialect === 'bash' && command.startsWith('<<<', i)) {
      out += '<<<'
      i += 2
    } else if (dialect === 'bash' && command.startsWith('<<', i)) {
      const m = /^<<(-?)\s*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;|&<>()]+))/.exec(command.slice(i))
      if (m) {
        heredocs.push({ delimiter: m[2] ?? m[3] ?? m[4]!, stripTabs: m[1] === '-' })
        i += m[0].length - 1
      }
      out += ' '
    } else if (ch === '\n') {
      out += ';'
      while (heredocs.length > 0) {
        const { delimiter, stripTabs } = heredocs.shift()!
        while (i < command.length) {
          const end = command.indexOf('\n', i + 1)
          const lineEnd = end === -1 ? command.length : end
          let line = command.slice(i + 1, lineEnd).replace(/\r$/, '')
          if (stripTabs) line = line.replace(/^\t+/, '')
          i = lineEnd
          if (line === delimiter) break
        }
      }
    } else if (dialect === 'bash' && ch === '`') {
      out += '$;'
    } else if (ch === '$' && command[i + 1] === '(') {
      out += '$;'
      i++
    } else {
      out += ch
    }
  }
  return out
}

/** The words of one simple command, quotes removed. Backslashes stay literal. */
function splitWords(segment: string): string[] {
  const words: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(segment)) !== null) words.push(m[1] ?? m[2] ?? m[3]!)
  return words
}

function programName(word: string | undefined): string | undefined {
  return word?.split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, '')
}

/** The path words of one simple command and whether it changes directory. */
function bashTargets(words: string[]): { enter?: string; paths: string[] } | null {
  let i = 0
  while (i < words.length && (BASH_PREFIX_WORDS.has(words[i]!) || /^[A-Za-z_]\w*=/.test(words[i]!))) i++
  const program = programName(words[i])
  if (program === undefined) return null
  const args = words.slice(i + 1).map(w => w.replace(/\)+$/, '')).filter(w => w.length > 0)
  if (BASH_ENTER.has(program)) {
    const target = args.find(w => !/^-[LPe@]+$/.test(w))
    if (target === '-') return { enter: '$OLDPWD', paths: [] }
    return { enter: target ?? '~', paths: [] }
  }
  if (program === 'find') {
    const paths: string[] = []
    let j = 0
    while (j < args.length && (FIND_LEADING_OPTION.test(args[j]!) || args[j] === '-D')) j += args[j] === '-D' ? 2 : 1
    for (; j < args.length; j++) {
      const word = args[j]!
      if (/^[-(!]/.test(word) || /[<>]/.test(word)) break
      paths.push(word)
    }
    return { paths: paths.length > 0 ? paths : ['.'] }
  }
  if (BASH_LIST.has(program)) {
    const paths: string[] = []
    let afterDashes = false
    for (const word of args) {
      if (/[<>]/.test(word)) break
      if (!afterDashes && word === '--') afterDashes = true
      else if (afterDashes || !word.startsWith('-')) paths.push(word)
    }
    return { paths: paths.length > 0 ? paths : ['.'] }
  }
  return null
}

function powershellTargets(words: string[]): { enter?: string; paths: string[] } | null {
  let i = 0
  while (i < words.length && (words[i] === '&' || words[i] === '.')) i++
  const program = programName(words[i])
  if (program === undefined) return null
  const isEnter = PS_ENTER.has(program)
  if (!isEnter && !PS_LIST.has(program)) return null
  const args = words.slice(i + 1)
  let path: string | undefined
  let positional: string | undefined
  for (let j = 0; j < args.length; j++) {
    const word = args[j]!
    const named = PS_PATH_PARAM.exec(word)
    if (named) {
      path = named[1] || args[++j]
    } else if (word.startsWith('-')) {
      if (PS_VALUE_PARAMS.has(word.toLowerCase())) j++
    } else if (positional === undefined) {
      positional = word
    }
  }
  const target = path ?? positional
  if (isEnter) {
    if (target === undefined) return { paths: [] }
    return { enter: target === '-' ? '$OLDPWD' : target, paths: [] }
  }
  return { paths: [target ?? '.'] }
}

/** Resolves one path word against `base` (null: unknown at this point). */
function resolveWord(
  word: string,
  base: string | null,
  dialect: ShellDialect,
  windows: boolean,
  homeDir: string | undefined,
): { path: string | null; foreign: boolean } {
  const unknown = { path: null, foreign: false }
  if (/[$`]/.test(word) || (dialect === 'powershell' && /^[({]/.test(word))) return unknown
  let w = word
  if (w === '~' || /^~[\\/]/.test(w)) {
    if (!homeDir) return unknown
    w = homeDir + w.slice(1)
  }
  if (!windows) {
    if (w.startsWith('/')) return { path: normalizeRuntimePath(w), foreign: false }
    return base === null ? unknown : { path: resolveRuntimePath(base, w), foreign: false }
  }
  if (/^[A-Za-z]:$/.test(w)) return { path: `${w.toUpperCase()}\\`, foreign: false }
  if (/^[A-Za-z]:[\\/]/.test(w)) return { path: normalizeRuntimePath(w.replace(/\//g, '\\')), foreign: false }
  if (/^[\\/]{2}/.test(w)) return { path: w, foreign: true }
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

/** Every path `command` enters or walks, in order. */
export function shellPathReach(command: string, dialect: ShellDialect, start: ShellReachBase): ShellReach[] {
  const windows = isNativeWindowsAbsolute(start.hostCwd)
  const reached: ShellReach[] = []
  let cwd: string | null = start.cwd
  for (const segment of splitCommandSimple(breakUnquoted(command, dialect))) {
    const words = splitWords(segment.replace(/^[({\s]+/, ''))
    const targets = dialect === 'bash' ? bashTargets(words) : powershellTargets(words)
    if (!targets) continue
    for (const word of targets.paths) {
      reached.push({ word, ...resolveWord(word, cwd, dialect, windows, start.homeDir) })
    }
    if (targets.enter !== undefined) {
      const entered = resolveWord(targets.enter, cwd, dialect, windows, start.homeDir)
      reached.push({ word: targets.enter, ...entered })
      cwd = entered.foreign ? null : entered.path
    }
  }
  return reached
}
