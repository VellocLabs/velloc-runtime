// Breaks a shell line into its simple commands at `;`, `|`, `&&` and `||`.
// Quoted text and backslash-escaped characters never split; each piece is
// trimmed and empty pieces are discarded. Not a full shell parser.
export function splitCommandSimple(command: string): string[] {
  const segments: string[] = []
  let current = ''
  let inSingle = false
  let inDouble = false
  let i = 0

  while (i < command.length) {
    const ch = command[i]!

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      current += ch
      i++
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      current += ch
      i++
      continue
    }
    if (ch === '\\' && !inSingle && i + 1 < command.length) {
      current += ch + command[i + 1]!
      i += 2
      continue
    }

    if (!inSingle && !inDouble) {
      if (
        (ch === '&' && command[i + 1] === '&') ||
        (ch === '|' && command[i + 1] === '|')
      ) {
        segments.push(current)
        current = ''
        i += 2
        continue
      }
      if (ch === ';' || ch === '|') {
        segments.push(current)
        current = ''
        i++
        continue
      }
    }

    current += ch
    i++
  }
  segments.push(current)
  return segments.map(s => s.trim()).filter(s => s.length > 0)
}

// Words that may precede the command word of a simple command without
// changing which program runs.
const COMMAND_PREFIX_WORDS = new Set([
  'then', 'do', 'else', '!', 'env', 'sudo', 'command', 'exec', 'nohup', 'nice', 'time',
])

// Global options `find` reads before its start paths.
const FIND_LEADING_OPTION = /^-(?:H|L|P|O\d*)$/

// A start path that names the filesystem root or a whole drive: `/`, `/c`,
// `/cygdrive/c`, `/mnt/c`, `C:/`, `D:\`.
const WHOLE_DRIVE_PATH =
  /^(?:\/+|\/[a-zA-Z]\/*|\/(?:cygdrive|mnt)\/[a-zA-Z]\/*|[a-zA-Z]:[\\/]+)$/

// Splits one simple command into words, dropping the quotes around quoted
// text. Backslashes stay literal so Windows paths survive. Not a full parser.
function splitWords(segment: string): string[] {
  const words: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(segment)) !== null) {
    words.push(m[1] ?? m[2] ?? m[3]!)
  }
  return words
}

// Turns each newline, `$(` and backtick outside quotes into `;`, so the text
// they open or separate is read as a command of its own.
function breakUnquoted(command: string): string {
  let out = ''
  let quote: string | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (quote !== null) {
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        out += ch + command[++i]!
        continue
      }
      if (ch === quote) quote = null
      out += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
    } else if (ch === '\n' || ch === '`') {
      out += ';'
    } else if (ch === '$' && command[i + 1] === '(') {
      out += ';'
      i++
    } else {
      out += ch
    }
  }
  return out
}

// Returns the start paths of every `find` in a bash line that begins at the
// filesystem root or a whole drive, in order; an empty list when there are none.
export function rootWideFindTargets(command: string): string[] {
  const targets: string[] = []
  const segments = splitCommandSimple(breakUnquoted(command))
  for (const segment of segments) {
    const words = splitWords(segment.replace(/^[({\s]+/, ''))
    let i = 0
    while (
      i < words.length &&
      (COMMAND_PREFIX_WORDS.has(words[i]!) || /^[A-Za-z_]\w*=/.test(words[i]!))
    ) {
      i++
    }
    const program = words[i]?.split(/[\\/]/).pop()?.toLowerCase()
    if (program !== 'find' && program !== 'find.exe') continue
    i++
    while (i < words.length && (FIND_LEADING_OPTION.test(words[i]!) || words[i] === '-D')) {
      i += words[i] === '-D' ? 2 : 1
    }
    for (; i < words.length; i++) {
      const word = words[i]!.replace(/\)+$/, '')
      if (/^[-(!)]/.test(word) || /[<>]/.test(word)) break
      if (WHOLE_DRIVE_PATH.test(word)) targets.push(word)
    }
  }
  return targets
}

// Returns a short description when a bash line opens with `sleep N` (N >= 2),
// or null when the line is allowed. The description says whether the sleep
// stands alone or is chained before other commands.
export function idleWaitRejection(command: string): string | null {
  const parts = splitCommandSimple(command)
  if (parts.length === 0) return null
  const first = parts[0]?.trim() ?? ''
  const m = /^sleep\s+(\d+)\s*$/.exec(first)
  if (!m) return null
  const secs = parseInt(m[1]!, 10)
  if (secs < 2) return null

  const rest = parts.slice(1).join(' ').trim()
  return rest ? `sleep ${secs} followed by: ${rest}` : `standalone sleep ${secs}`
}

// PowerShell counterpart: matches `Start-Sleep` / `sleep` with an optional
// -s / -Seconds flag, case-insensitively, at the start of the line.
export function detectBlockedSleepPatternPS(command: string): string | null {
  const first = command.trim().split(/[;|&\r\n]/)[0]?.trim() ?? ''
  const m = /^(?:start-sleep|sleep)(?:\s+-s(?:econds)?)?\s+(\d+)\s*$/i.exec(first)
  if (!m) return null
  const secs = parseInt(m[1]!, 10)
  if (secs < 2) return null

  const rest = command.trim().slice(first.length).replace(/^[\s;|&]+/, '')
  return rest
    ? `Start-Sleep ${secs} followed by: ${rest}`
    : `standalone Start-Sleep ${secs}`
}

// Command-name buckets used to classify a bash line for display.
const SHELL_FINDER_WORDS = new Set([
  'ack',
  'ag',
  'find',
  'grep',
  'locate',
  'rg',
  'whereis',
  'which',
])

const SHELL_VIEWER_WORDS = new Set([
  'awk',
  'cat',
  'cut',
  'file',
  'head',
  'jq',
  'less',
  'more',
  'sort',
  'stat',
  'strings',
  'tail',
  'tr',
  'uniq',
  'wc',
])

const SHELL_LISTER_WORDS = new Set([
  'du',
  'ls',
  'tree',
])

// Commands that never change a line's classification on their own.
const SHELL_PASSTHRU_WORDS = new Set([
  ':',
  'echo',
  'false',
  'printf',
  'true',
])

// Commands that normally succeed without printing anything.
const SHELL_QUIET_WORDS = new Set([
  'cd',
  'chgrp',
  'chmod',
  'chown',
  'cp',
  'export',
  'ln',
  'mkdir',
  'mv',
  'rm',
  'rmdir',
  'touch',
  'unset',
  'wait',
])

// Classifies a bash line as search, read and/or list when every non-neutral
// command in it belongs to those buckets. Any other command, or a line made
// only of neutral commands, yields all three flags false.
export function classifyShellLine(command: string): {
  isSearch: boolean
  isRead: boolean
  isList: boolean
} {
  let parts: string[]
  try {
    parts = splitCommandSimple(command)
  } catch {
    return { isSearch: false, isRead: false, isList: false }
  }
  if (parts.length === 0) {
    return { isSearch: false, isRead: false, isList: false }
  }

  let hasSearch = false
  let hasRead = false
  let hasList = false
  let hasNonNeutralCommand = false

  for (const part of parts) {
    const baseCommand = part.trim().split(/\s+/)[0]
    if (!baseCommand) continue
    if (SHELL_PASSTHRU_WORDS.has(baseCommand)) continue
    hasNonNeutralCommand = true
    const isPartSearch = SHELL_FINDER_WORDS.has(baseCommand)
    const isPartRead = SHELL_VIEWER_WORDS.has(baseCommand)
    const isPartList = SHELL_LISTER_WORDS.has(baseCommand)
    if (!isPartSearch && !isPartRead && !isPartList) {
      return { isSearch: false, isRead: false, isList: false }
    }
    if (isPartSearch) hasSearch = true
    if (isPartRead) hasRead = true
    if (isPartList) hasList = true
  }

  if (!hasNonNeutralCommand) {
    return { isSearch: false, isRead: false, isList: false }
  }
  return { isSearch: hasSearch, isRead: hasRead, isList: hasList }
}

// True when the line has at least one non-neutral command and every such
// command is in the silent bucket, so empty output is the expected result.
export function expectsNoOutput(command: string): boolean {
  let parts: string[]
  try {
    parts = splitCommandSimple(command)
  } catch {
    return false
  }
  if (parts.length === 0) return false

  let hasNonFallbackCommand = false
  for (const part of parts) {
    const baseCommand = part.trim().split(/\s+/)[0]
    if (!baseCommand) continue
    if (SHELL_PASSTHRU_WORDS.has(baseCommand)) continue
    hasNonFallbackCommand = true
    if (!SHELL_QUIET_WORDS.has(baseCommand)) return false
  }
  return hasNonFallbackCommand
}
