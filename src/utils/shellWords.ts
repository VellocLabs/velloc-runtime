/**
 * Contract: a static, best-effort reading of a Bash or PowerShell command line
 * as words and operators. Quotes are removed, heredoc bodies and comments are
 * skipped, command substitutions and script blocks are returned as nested
 * lines. Never touches the filesystem and never expands anything: a word that
 * carries an expansion is marked so. Not a full shell parser.
 */

export type ShellKind = 'bash' | 'powershell'

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export type Word = {
  kind: 'word'
  /** The word with quotes removed. */
  text: string
  /** False when the word carries an expansion or a glob the shell would
   *  rewrite — never a candidate, but still an operand for structure. */
  literal: boolean
  /** PowerShell: this word continues the previous word's list (`a, b`). */
  continues?: boolean
  /** The word carries a variable, a substitution or a script block — its
   *  value is only known at run time. A word that is only a glob lacks it. */
  expanded?: true
  /** The name of an unquoted variable the word starts with (`$HOME/x` →
   *  `HOME`, `$env:USERPROFILE` → `env:USERPROFILE`); its value is not in `text`. */
  leadingVariable?: string
}
export type Op = { kind: 'op'; text: string }
export type Redirect = { kind: 'redirect'; op: string }
export type Token = Word | Op | Redirect

export type Tokenized = {
  tokens: Token[]
  /** Command substitutions and script blocks, analysed as nested lines. */
  nested: string[]
}

const BASH_OPS = ['||', '&&', ';;', '|', ';', '&', '(', ')'] as const

export function readBalanced(src: string, start: number, open: string, close: string): number {
  let depth = 0
  let i = start
  let quote: string | null = null
  while (i < src.length) {
    const ch = src[i]!
    if (quote) {
      if (ch === '\\' && quote === '"') i++
      else if (ch === quote) quote = null
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (ch === '\\') {
      i++
    } else if (ch === open) {
      depth++
    } else if (ch === close) {
      depth--
      if (depth === 0) return i
    }
    i++
  }
  return src.length
}

export function tokenizeBash(command: string): Tokenized {
  const tokens: Token[] = []
  const nested: string[] = []
  let buf = ''
  let hasWord = false
  let literal = true
  let expanded = false
  let leadingVariable: string | undefined
  let pendingHeredocs: Array<{ delimiter: string; stripTabs: boolean }> = []
  let expectHeredocDelimiter: boolean | 'strip' = false

  const flush = (): void => {
    if (!hasWord) return
    if (expectHeredocDelimiter) {
      pendingHeredocs.push({ delimiter: buf, stripTabs: expectHeredocDelimiter === 'strip' })
      expectHeredocDelimiter = false
    } else {
      tokens.push({
        kind: 'word',
        text: buf,
        literal,
        ...(expanded ? { expanded: true } : {}),
        ...(leadingVariable !== undefined ? { leadingVariable } : {}),
      })
    }
    buf = ''
    hasWord = false
    literal = true
    expanded = false
    leadingVariable = undefined
  }
  const skipHeredocBodies = (from: number): number => {
    let i = from
    for (const { delimiter, stripTabs } of pendingHeredocs) {
      while (i < command.length) {
        let end = command.indexOf('\n', i)
        if (end === -1) end = command.length
        let line = command.slice(i, end)
        if (stripTabs) line = line.replace(/^\t+/, '')
        i = end + 1
        if (line === delimiter) break
      }
    }
    pendingHeredocs = []
    return Math.min(i, command.length)
  }

  let i = 0
  while (i < command.length) {
    const ch = command[i]!
    const next = command[i + 1]
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      flush()
      i++
      continue
    }
    if (ch === '\n') {
      flush()
      tokens.push({ kind: 'op', text: ';' })
      i++
      if (pendingHeredocs.length > 0) i = skipHeredocBodies(i)
      continue
    }
    if (ch === '#' && !hasWord) {
      while (i < command.length && command[i] !== '\n') i++
      continue
    }
    if (ch === "'") {
      const end = command.indexOf("'", i + 1)
      const body = end === -1 ? command.slice(i + 1) : command.slice(i + 1, end)
      buf += body
      hasWord = true
      i = end === -1 ? command.length : end + 1
      continue
    }
    if (ch === '"') {
      i++
      hasWord = true
      while (i < command.length && command[i] !== '"') {
        const c = command[i]!
        if (c === '\\' && i + 1 < command.length && '"\\$`\n'.includes(command[i + 1]!)) {
          if (command[i + 1] !== '\n') buf += command[i + 1]!
          i += 2
          continue
        }
        if (c === '$' && command[i + 1] === '(') {
          const close = readBalanced(command, i + 1, '(', ')')
          nested.push(command.slice(i + 2, close))
          literal = false
          expanded = true
          i = close + 1
          continue
        }
        if (c === '`') {
          const close = command.indexOf('`', i + 1)
          nested.push(close === -1 ? command.slice(i + 1) : command.slice(i + 1, close))
          literal = false
          expanded = true
          i = close === -1 ? command.length : close + 1
          continue
        }
        if (c === '$') {
          literal = false
          expanded = true
        }
        buf += c
        i++
      }
      i++
      continue
    }
    if (ch === '\\') {
      if (next === undefined) {
        i++
        continue
      }
      if (next !== '\n') {
        buf += next
        hasWord = true
      }
      i += 2
      continue
    }
    if (ch === '$') {
      const first = !hasWord
      hasWord = true
      literal = false
      expanded = true
      if (next === '(') {
        const close = readBalanced(command, i + 1, '(', ')')
        nested.push(command.slice(i + 2, close))
        i = close + 1
        continue
      }
      if (next === '{') {
        const close = command.indexOf('}', i)
        if (first && close !== -1 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(command.slice(i + 2, close))) {
          leadingVariable = command.slice(i + 2, close)
        }
        i = close === -1 ? command.length : close + 1
        continue
      }
      const nameStart = i + 1
      i++
      while (i < command.length && /[A-Za-z0-9_@#?!*$-]/.test(command[i]!)) i++
      if (first && /^[A-Za-z_][A-Za-z0-9_]*$/.test(command.slice(nameStart, i))) {
        leadingVariable = command.slice(nameStart, i)
      }
      continue
    }
    if (ch === '`') {
      const close = command.indexOf('`', i + 1)
      nested.push(close === -1 ? command.slice(i + 1) : command.slice(i + 1, close))
      hasWord = true
      literal = false
      expanded = true
      i = close === -1 ? command.length : close + 1
      continue
    }
    if (ch === '*' || ch === '?' || ch === '[') {
      literal = false
      buf += ch
      hasWord = true
      i++
      continue
    }
    // Redirections, with an optional leading descriptor glued to the word.
    if (ch === '<' || ch === '>' || (ch === '&' && (next === '>' ))) {
      const fdPrefixed = hasWord && /^\d+$/.test(buf)
      if (fdPrefixed) {
        buf = ''
        hasWord = false
      } else {
        flush()
      }
      let op = ch
      if (ch === '&') op = command[i + 2] === '>' ? '&>>' : '&>'
      else if (ch === '>') {
        if (next === '>') op = '>>'
        else if (next === '|') op = '>|'
        else if (next === '&') op = '>&'
      } else if (ch === '<') {
        if (next === '<') op = command[i + 2] === '<' ? '<<<' : command[i + 2] === '-' ? '<<-' : '<<'
        else if (next === '&') op = '<&'
      }
      i += op.length
      if (op === '<<' || op === '<<-') {
        expectHeredocDelimiter = op === '<<-' ? 'strip' : true
        continue
      }
      tokens.push({ kind: 'redirect', op })
      continue
    }
    let matchedOp: string | null = null
    for (const op of BASH_OPS) {
      if (command.startsWith(op, i)) {
        matchedOp = op
        break
      }
    }
    if (matchedOp) {
      flush()
      tokens.push({ kind: 'op', text: matchedOp })
      i += matchedOp.length
      continue
    }
    buf += ch
    hasWord = true
    i++
  }
  flush()
  return { tokens, nested }
}

const PS_OPS = ['||', '&&', '|', ';'] as const

export function tokenizePowerShell(command: string): Tokenized {
  const tokens: Token[] = []
  const nested: string[] = []
  let buf = ''
  let hasWord = false
  let literal = true
  let expanded = false
  let leadingVariable: string | undefined
  // A comma joins list elements (`a.txt,b.txt`, `a.txt, b.txt`): the parts
  // after the first continue the list.
  let continues = false
  const flush = (): void => {
    if (!hasWord) return
    const parts = buf.split(',')
    parts.forEach((part, index) => {
      if (part.length === 0 && !(expanded && parts.length === 1)) return
      tokens.push({
        kind: 'word',
        text: part,
        literal,
        ...(expanded ? { expanded: true } : {}),
        ...(index === 0 && leadingVariable !== undefined ? { leadingVariable } : {}),
        ...(continues || index > 0 ? { continues: true } : {}),
      })
    })
    continues = buf.endsWith(',')
    buf = ''
    hasWord = false
    literal = true
    expanded = false
    leadingVariable = undefined
  }
  let i = 0
  while (i < command.length) {
    const ch = command[i]!
    const next = command[i + 1]
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      flush()
      i++
      continue
    }
    if (ch === '\n') {
      flush()
      tokens.push({ kind: 'op', text: ';' })
      i++
      continue
    }
    if (ch === '#' && !hasWord) {
      while (i < command.length && command[i] !== '\n') i++
      continue
    }
    if (ch === '<' && next === '#') {
      const close = command.indexOf('#>', i + 2)
      i = close === -1 ? command.length : close + 2
      continue
    }
    if (ch === "'") {
      i++
      hasWord = true
      while (i < command.length) {
        if (command[i] === "'") {
          if (command[i + 1] === "'") {
            buf += "'"
            i += 2
            continue
          }
          break
        }
        buf += command[i]!
        i++
      }
      i++
      continue
    }
    if (ch === '"') {
      i++
      hasWord = true
      while (i < command.length && command[i] !== '"') {
        const c = command[i]!
        if (c === '`' && i + 1 < command.length) {
          buf += command[i + 1]!
          i += 2
          continue
        }
        if (c === '"' ) break
        if (c === '$') {
          literal = false
          expanded = true
          if (command[i + 1] === '(') {
            const close = readBalanced(command, i + 1, '(', ')')
            nested.push(command.slice(i + 2, close))
            i = close + 1
            continue
          }
        }
        buf += c
        i++
      }
      i++
      continue
    }
    if (ch === '`') {
      if (next !== undefined && next !== '\n') {
        buf += next
        hasWord = true
      }
      i += 2
      continue
    }
    if (ch === '$' || ch === '@') {
      if (next === '(' || (ch === '@' && next === '{')) {
        const close = readBalanced(command, i + 1, next, next === '(' ? ')' : '}')
        if (next === '(') nested.push(command.slice(i + 2, close))
        hasWord = true
        literal = false
        expanded = true
        i = close + 1
        continue
      }
      if (ch === '
    }
    if (ch === '(' || ch === '{') {
      const close = readBalanced(command, i, ch, ch === '(' ? ')' : '}')
      const inner = command.slice(i + 1, close)
      if (ch === '(' && hasWord) {
        // A method call: its arguments are this command's words.
        flush()
        for (const token of tokenizePowerShell(inner).tokens) {
          if (token.kind === 'word') tokens.push(token)
        }
      } else {
        nested.push(inner)
        flush()
        if (ch === '(') tokens.push({ kind: 'word', text: '', literal: false, expanded: true })
      }
      i = close + 1
      continue
    }
    if (ch === '*' || ch === '?' || ch === '[') {
      if (ch === '*' && next === '>') {
        flush()
        const op = command[i + 2] === '>' ? '>>' : '>'
        tokens.push({ kind: 'redirect', op })
        i += op.length + 1
        continue
      }
      literal = false
      buf += ch
      hasWord = true
      i++
      continue
    }
    if (ch === '>') {
      const fdPrefixed = hasWord && /^\d+$/.test(buf)
      if (fdPrefixed) {
        buf = ''
        hasWord = false
      } else {
        flush()
      }
      const op = next === '>' ? '>>' : '>'
      tokens.push({ kind: 'redirect', op })
      i += op.length
      continue
    }
    let matchedOp: string | null = null
    for (const op of PS_OPS) {
      if (command.startsWith(op, i)) {
        matchedOp = op
        break
      }
    }
    if (matchedOp) {
      flush()
      tokens.push({ kind: 'op', text: matchedOp })
      i += matchedOp.length
      continue
    }
    buf += ch
    hasWord = true
    i++
  }
  flush()
  return { tokens, nested }
}

export type Simple = { words: Word[]; redirects: Array<{ op: string; target: Word | null }> }

export function splitSimple(tokens: Token[], acceptsRedirectWord: (op: string) => boolean): Simple[] {
  const out: Simple[] = []
  let current: Simple = { words: [], redirects: [] }
  const close = (): void => {
    if (current.words.length > 0 || current.redirects.length > 0) out.push(current)
    current = { words: [], redirects: [] }
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.kind === 'op') {
      close()
      continue
    }
    if (token.kind === 'redirect') {
      const nextToken = tokens[i + 1]
      if (acceptsRedirectWord(token.op) && nextToken?.kind === 'word') {
        current.redirects.push({ op: token.op, target: nextToken })
        i++
      } else {
        current.redirects.push({ op: token.op, target: null })
      }
      continue
    }
    current.words.push(token)
  }
  close()
  return out
}

/** Words that open a compound command; the real command follows them. */
export const BASH_PREFIX_WORDS = new Set([
  'if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{', 'time', 'nohup', 'command',
  'builtin', 'exec', 'nice', 'ionice', 'caffeinate', 'strace', 'ltrace',
])
export const BASH_STOP_WORDS = new Set(['fi', 'done', 'esac', '}', 'for', 'in', 'case', 'select', 'function', '[', '[[', ']]', ']'])

/** Wrappers whose operands precede the real command. Each maps to the flags
 *  that take a value, so `sudo -u root cmd` finds `cmd`. */
export const BASH_WRAPPERS: Record<string, {
  valueFlags: string[]
  /** Operands to step over before the command (`timeout 30 cmd`). */
  positionalSkip?: number
  envAssignments?: boolean
  /** Only a wrapper when its first operand is one of these (`npm exec cmd`);
   *  otherwise an ordinary command. */
  onlyWhenSecondWord?: string[]
}> = {
  sudo: { valueFlags: ['-u', '-g', '-p', '-C', '-h', '-r', '-t', '-U', '--user', '--group'] },
  doas: { valueFlags: ['-u'] },
  env: { valueFlags: ['-u', '-C', '-S', '--unset', '--chdir', '--split-string'], envAssignments: true },
  nice: { valueFlags: ['-n', '--adjustment'] },
  ionice: { valueFlags: ['-c', '-n', '-p'] },
  nohup: { valueFlags: [] },
  time: { valueFlags: ['-f', '-o'] },
  command: { valueFlags: [] },
  builtin: { valueFlags: [] },
  exec: { valueFlags: ['-a'] },
  stdbuf: { valueFlags: ['-i', '-o', '-e'] },
  timeout: { valueFlags: ['-s', '-k', '--signal', '--kill-after'], positionalSkip: 1 },
  caffeinate: { valueFlags: ['-t', '-w'] },
  xargs: { valueFlags: ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '--arg-file', '--delimiter', '--max-args', '--max-lines', '--max-procs', '--replace'] },
  strace: { valueFlags: ['-o', '-e', '-p', '-s'] },
  // Package runners: the tool they start is the command.
  npx: { valueFlags: ['-p', '--package', '-c', '--call', '--shell'] },
  bunx: { valueFlags: ['-p', '--package'] },
  uvx: { valueFlags: ['--from', '--with', '-p', '--python'] },
  poetry: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['run'] },
  uv: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['run'] },
  pipx: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['run'] },
  npm: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['exec', 'x'] },
  pnpm: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['exec', 'dlx'] },
  yarn: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['exec', 'dlx'] },
  bun: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['x'] },
}

/** Interpreters whose `-c`-style flag carries a nested command line. */
export const NESTED_SHELLS: Record<string, { flags: string[]; shell: ShellKind }> = {
  bash: { flags: ['-c'], shell: 'bash' },
  sh: { flags: ['-c'], shell: 'bash' },
  zsh: { flags: ['-c'], shell: 'bash' },
  dash: { flags: ['-c'], shell: 'bash' },
  pwsh: { flags: ['-c', '-command', '-Command'], shell: 'powershell' },
  powershell: { flags: ['-c', '-command', '-Command'], shell: 'powershell' },
  cmd: { flags: ['/c', '/C', '/k', '/K'], shell: 'bash' },
}

/** The command line a nested shell runs (`bash -c '…'`, `pwsh -Command …`,
 *  `cmd /c …`): the word after its script flag, or a unique prefix of a long
 *  PowerShell flag. For `cmd` every word after the flag is the line. */
export function nestedScript(name: string, args: Word[]): { words: Word[]; shell: ShellKind } | null {
  const nested = NESTED_SHELLS[name]
  if (!nested) return null
  const flags = nested.flags.map(f => f.toLowerCase())
  const at = args.findIndex(w => {
    const text = w.text.toLowerCase()
    return flags.includes(text) || (text.length > 2 && flags.some(f => f.length > 2 && f.startsWith(text)))
  })
  if (at === -1 || at + 1 >= args.length) return null
  return { words: name === 'cmd' ? args.slice(at + 1) : [args[at + 1]!], shell: nested.shell }
}

export function commandName(word: Word): string {
  const base = word.text.replace(/\\/g, '/').split('/').pop() ?? ''
  return base.toLowerCase().replace(/\.exe$/, '')
}

/** The words from the real command on: leading assignments, compound-command
 *  openers and wrappers (with their flags) stepped over. Null when nothing is
 *  run or the head is a compound-command keyword. */
export function commandWords(simpleWords: Word[]): Word[] | null {
  let words = simpleWords
  for (;;) {
    while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!.text)) words = words.slice(1)
    const head = words[0]
    if (!head) return null
    const name = commandName(head)
    if (BASH_STOP_WORDS.has(name) || name === '') return null
    if (BASH_PREFIX_WORDS.has(name) && !(name in BASH_WRAPPERS)) {
      words = words.slice(1)
      continue
    }
    const wrapper = BASH_WRAPPERS[name]
    if (
      wrapper &&
      (!wrapper.onlyWhenSecondWord || wrapper.onlyWhenSecondWord.includes(words[1]?.text ?? ''))
    ) {
      const valueFlags = new Set(wrapper.valueFlags)
      let i = 1
      let skipped = 0
      while (i < words.length) {
        const text = words[i]!.text
        if (text === '--') {
          i++
          break
        }
        if (text.startsWith('-') && text.length > 1) {
          const eq = text.indexOf('=')
          const flagName = text.startsWith('--') && eq !== -1 ? text.slice(0, eq) : text
          const takesValue = valueFlags.has(flagName) || (!text.startsWith('--') && text.length === 2 && valueFlags.has(text))
          i += takesValue && eq === -1 ? 2 : 1
          continue
        }
        if (wrapper.envAssignments && /^[A-Za-z_][A-Za-z0-9_]*=/.test(text)) {
          i++
          continue
        }
        if (skipped < (wrapper.positionalSkip ?? 0)) {
          skipped++
          i++
          continue
        }
        break
      }
      words = words.slice(i)
      continue
    }
    return words
  }
}
) {
        const first = !hasWord
        hasWord = true
        literal = false
        expanded = true
        const nameStart = i + 1
        i++
        while (i < command.length && /[A-Za-z0-9_:.]/.test(command[i]!)) i++
        if (first && i > nameStart) leadingVariable = command.slice(nameStart, i)
        continue
      }
    }
    if (ch === '(' || ch === '{') {
      const close = readBalanced(command, i, ch, ch === '(' ? ')' : '}')
      const inner = command.slice(i + 1, close)
      if (ch === '(' && hasWord) {
        // A method call: its arguments are this command's words.
        flush()
        for (const token of tokenizePowerShell(inner).tokens) {
          if (token.kind === 'word') tokens.push(token)
        }
      } else {
        nested.push(inner)
        flush()
        if (ch === '(') tokens.push({ kind: 'word', text: '', literal: false, expanded: true })
      }
      i = close + 1
      continue
    }
    if (ch === '*' || ch === '?' || ch === '[') {
      if (ch === '*' && next === '>') {
        flush()
        const op = command[i + 2] === '>' ? '>>' : '>'
        tokens.push({ kind: 'redirect', op })
        i += op.length + 1
        continue
      }
      literal = false
      buf += ch
      hasWord = true
      i++
      continue
    }
    if (ch === '>') {
      const fdPrefixed = hasWord && /^\d+$/.test(buf)
      if (fdPrefixed) {
        buf = ''
        hasWord = false
      } else {
        flush()
      }
      const op = next === '>' ? '>>' : '>'
      tokens.push({ kind: 'redirect', op })
      i += op.length
      continue
    }
    let matchedOp: string | null = null
    for (const op of PS_OPS) {
      if (command.startsWith(op, i)) {
        matchedOp = op
        break
      }
    }
    if (matchedOp) {
      flush()
      tokens.push({ kind: 'op', text: matchedOp })
      i += matchedOp.length
      continue
    }
    buf += ch
    hasWord = true
    i++
  }
  flush()
  return { tokens, nested }
}

export type Simple = { words: Word[]; redirects: Array<{ op: string; target: Word | null }> }

export function splitSimple(tokens: Token[], acceptsRedirectWord: (op: string) => boolean): Simple[] {
  const out: Simple[] = []
  let current: Simple = { words: [], redirects: [] }
  const close = (): void => {
    if (current.words.length > 0 || current.redirects.length > 0) out.push(current)
    current = { words: [], redirects: [] }
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.kind === 'op') {
      close()
      continue
    }
    if (token.kind === 'redirect') {
      const nextToken = tokens[i + 1]
      if (acceptsRedirectWord(token.op) && nextToken?.kind === 'word') {
        current.redirects.push({ op: token.op, target: nextToken })
        i++
      } else {
        current.redirects.push({ op: token.op, target: null })
      }
      continue
    }
    current.words.push(token)
  }
  close()
  return out
}

/** Words that open a compound command; the real command follows them. */
export const BASH_PREFIX_WORDS = new Set([
  'if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{', 'time', 'nohup', 'command',
  'builtin', 'exec', 'nice', 'ionice', 'caffeinate', 'strace', 'ltrace',
])
export const BASH_STOP_WORDS = new Set(['fi', 'done', 'esac', '}', 'for', 'in', 'case', 'select', 'function', '[', '[[', ']]', ']'])

/** Wrappers whose operands precede the real command. Each maps to the flags
 *  that take a value, so `sudo -u root cmd` finds `cmd`. */
export const BASH_WRAPPERS: Record<string, {
  valueFlags: string[]
  /** Operands to step over before the command (`timeout 30 cmd`). */
  positionalSkip?: number
  envAssignments?: boolean
  /** Only a wrapper when its first operand is one of these (`npm exec cmd`);
   *  otherwise an ordinary command. */
  onlyWhenSecondWord?: string[]
}> = {
  sudo: { valueFlags: ['-u', '-g', '-p', '-C', '-h', '-r', '-t', '-U', '--user', '--group'] },
  doas: { valueFlags: ['-u'] },
  env: { valueFlags: ['-u', '-C', '-S', '--unset', '--chdir', '--split-string'], envAssignments: true },
  nice: { valueFlags: ['-n', '--adjustment'] },
  ionice: { valueFlags: ['-c', '-n', '-p'] },
  nohup: { valueFlags: [] },
  time: { valueFlags: ['-f', '-o'] },
  command: { valueFlags: [] },
  builtin: { valueFlags: [] },
  exec: { valueFlags: ['-a'] },
  stdbuf: { valueFlags: ['-i', '-o', '-e'] },
  timeout: { valueFlags: ['-s', '-k', '--signal', '--kill-after'], positionalSkip: 1 },
  caffeinate: { valueFlags: ['-t', '-w'] },
  xargs: { valueFlags: ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '--arg-file', '--delimiter', '--max-args', '--max-lines', '--max-procs', '--replace'] },
  strace: { valueFlags: ['-o', '-e', '-p', '-s'] },
  // Package runners: the tool they start is the command.
  npx: { valueFlags: ['-p', '--package', '-c', '--call', '--shell'] },
  bunx: { valueFlags: ['-p', '--package'] },
  uvx: { valueFlags: ['--from', '--with', '-p', '--python'] },
  poetry: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['run'] },
  uv: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['run'] },
  pipx: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['run'] },
  npm: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['exec', 'x'] },
  pnpm: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['exec', 'dlx'] },
  yarn: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['exec', 'dlx'] },
  bun: { valueFlags: [], positionalSkip: 1, onlyWhenSecondWord: ['x'] },
}

/** Interpreters whose `-c`-style flag carries a nested command line. */
export const NESTED_SHELLS: Record<string, { flags: string[]; shell: ShellKind }> = {
  bash: { flags: ['-c'], shell: 'bash' },
  sh: { flags: ['-c'], shell: 'bash' },
  zsh: { flags: ['-c'], shell: 'bash' },
  dash: { flags: ['-c'], shell: 'bash' },
  pwsh: { flags: ['-c', '-command', '-Command'], shell: 'powershell' },
  powershell: { flags: ['-c', '-command', '-Command'], shell: 'powershell' },
  cmd: { flags: ['/c', '/C', '/k', '/K'], shell: 'bash' },
}

/** The command line a nested shell runs (`bash -c '…'`, `pwsh -Command …`,
 *  `cmd /c …`): the word after its script flag, or a unique prefix of a long
 *  PowerShell flag. For `cmd` every word after the flag is the line. */
export function nestedScript(name: string, args: Word[]): { words: Word[]; shell: ShellKind } | null {
  const nested = NESTED_SHELLS[name]
  if (!nested) return null
  const flags = nested.flags.map(f => f.toLowerCase())
  const at = args.findIndex(w => {
    const text = w.text.toLowerCase()
    return flags.includes(text) || (text.length > 2 && flags.some(f => f.length > 2 && f.startsWith(text)))
  })
  if (at === -1 || at + 1 >= args.length) return null
  return { words: name === 'cmd' ? args.slice(at + 1) : [args[at + 1]!], shell: nested.shell }
}

export function commandName(word: Word): string {
  const base = word.text.replace(/\\/g, '/').split('/').pop() ?? ''
  return base.toLowerCase().replace(/\.exe$/, '')
}

/** The words from the real command on: leading assignments, compound-command
 *  openers and wrappers (with their flags) stepped over. Null when nothing is
 *  run or the head is a compound-command keyword. */
export function commandWords(simpleWords: Word[]): Word[] | null {
  let words = simpleWords
  for (;;) {
    while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!.text)) words = words.slice(1)
    const head = words[0]
    if (!head) return null
    const name = commandName(head)
    if (BASH_STOP_WORDS.has(name) || name === '') return null
    if (BASH_PREFIX_WORDS.has(name) && !(name in BASH_WRAPPERS)) {
      words = words.slice(1)
      continue
    }
    const wrapper = BASH_WRAPPERS[name]
    if (
      wrapper &&
      (!wrapper.onlyWhenSecondWord || wrapper.onlyWhenSecondWord.includes(words[1]?.text ?? ''))
    ) {
      const valueFlags = new Set(wrapper.valueFlags)
      let i = 1
      let skipped = 0
      while (i < words.length) {
        const text = words[i]!.text
        if (text === '--') {
          i++
          break
        }
        if (text.startsWith('-') && text.length > 1) {
          const eq = text.indexOf('=')
          const flagName = text.startsWith('--') && eq !== -1 ? text.slice(0, eq) : text
          const takesValue = valueFlags.has(flagName) || (!text.startsWith('--') && text.length === 2 && valueFlags.has(text))
          i += takesValue && eq === -1 ? 2 : 1
          continue
        }
        if (wrapper.envAssignments && /^[A-Za-z_][A-Za-z0-9_]*=/.test(text)) {
          i++
          continue
        }
        if (skipped < (wrapper.positionalSkip ?? 0)) {
          skipped++
          i++
          continue
        }
        break
      }
      words = words.slice(i)
      continue
    }
    return words
  }
}
