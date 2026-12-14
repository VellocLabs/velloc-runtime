/**
 * Contract: tells whether a finished confined shell call was stopped by the
 * sandbox, and writes the note added to its result (F-44). A denial is a
 * non-zero exit code together with an error-output line that holds one of
 * the backend's denial signatures, from a call that ran confined. A zero
 * exit, a missing exit code and a call at level none are never denials. The
 * match is by text, so it can be wrong either way; the only consequence is
 * the note. Nothing here knows a platform: every signature and hint comes
 * from the backend description. Pure.
 */
import type { ConfinementBackend, ConfinementLevel, EnforcedLevel } from './confinementBackend'
import { UNCONFINED_ARG, UNCONFINED_REASON_ARG } from './unconfinedRequest'

export type SandboxDenial =
  | { denied: false }
  | {
      denied: true
      level: EnforcedLevel
      /** The first error-output line holding a signature. */
      line: string
      /** Note ids of the backend's hints that the same error matched. */
      notes: readonly string[]
      /** The matched line names a path under the prepared workspace root, where the level allows writing. */
      insideWorkspace?: true
    }

export type FinishedShellRun = {
  exitCode: number | null | undefined
  stderr: string
  /** The level the call ran at. */
  level: ConfinementLevel
  /** The workspace root the call was confined to, host-native. */
  workspaceRoot?: string
}

/**
 * A literal signature, `…` standing for any run of characters on one line; a
 * trailing `$` holds it to the end of a (trimmed) line, a final full stop aside.
 */
function signaturePattern(signature: string): RegExp {
  const atLineEnd = signature.endsWith('$')
  const text = atLineEnd ? signature.slice(0, -1) : signature
  const escaped = text.split('…').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(escaped.join('.*') + (atLineEnd ? '\\.?$' : ''), 'i')
}

// OSC (BEL or ST terminated) and CSI, both held inside one line so a strip can never eat an error line.
const TERMINAL_CONTROLS = /\u001b\][^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]/g
const LINE_LIMIT = 300

/** `line` cut to the limit, never between the two halves of a surrogate pair. */
function shorten(line: string): string {
  if (line.length <= LINE_LIMIT) return line
  let end = LINE_LIMIT
  const last = line.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return `${line.slice(0, end)}…`
}

export function classifySandboxDenial(run: FinishedShellRun, backend: ConfinementBackend): SandboxDenial {
  const { level } = run
  if (level === 'none') return { denied: false }
  if (typeof run.exitCode !== 'number' || run.exitCode === 0) return { denied: false }

  const signatures = backend.denialSignatures.map(signaturePattern)
  const lines = run.stderr
    .replace(TERMINAL_CONTROLS, '')
    .split(/\r?\n/)
    .map(line => line.trim())
  const at = lines.findIndex(line => signatures.some(signature => signature.test(line)))
  if (at < 0) return { denied: false }

  const block = errorBlock(lines, at, signatures)
  const notes = [
    ...new Set(
      backend.denialHints
        .filter(hint => block.some(line => signaturePattern(hint.signature).test(line)))
        .map(hint => hint.note),
    ),
  ]
  const line = lines[at]!
  const quoted = shorten(line)
  const insideWorkspace =
    level === 'workspace-write' && backend.preparation === 'persistent' && namesPathUnder(line, run.workspaceRoot)
  return { denied: true, level, line: quoted, notes, ...(insideWorkspace ? { insideWorkspace: true as const } : {}) }
}

const pathText = (text: string): string => text.replace(/[\\/]+/g, '/').toLowerCase()

/**
 * Whether the matched line holds an absolute path below `root`, whichever separator and letter case it uses.
 * Only that line is read: the lines after it name the script that failed, not what was refused.
 */
function namesPathUnder(line: string, root: string | undefined): boolean {
  const base = root ? pathText(root).replace(/\/+$/, '') : ''
  return base !== '' && pathText(line).includes(`${base}/`)
}

/**
 * The matched line and the lines of the same error after it: up to the next
 * line holding a signature that is not a continuation (`+ …`, `at …`) of it.
 */
function errorBlock(lines: readonly string[], at: number, signatures: readonly RegExp[]): readonly string[] {
  let end = at + 1
  while (end < lines.length && (CONTINUATION.test(lines[end]!) || !signatures.some(s => s.test(lines[end]!)))) end++
  return lines.slice(at, end)
}

const CONTINUATION = /^(?:\+|at\s)/i

const LEVEL_PLACES: Record<EnforcedLevel, string> = {
  'read-only': 'At this level the command may not create, change or delete any file.',
  'workspace-write':
    "At this level the command may create, change and delete files only under the workspace root and in the session's private temporary directory.",
}

/** The words for each note id a denial hint may carry. */
const NOTE_TEXT: Readonly<Record<string, string>> = {
  'piped-child-processes-fail':
    'Inside the sandbox a program cannot start a child process whose standard streams are piped to it; ' +
    'a child process started with inherited or ignored streams works.',
}

/** Said when the stopped path lies where the level allows writing (F-44). */
const INSIDE_WORKSPACE_TEXT =
  'The stopped path is inside the workspace root, where this level allows writing. A file or folder that was moved ' +
  'into the workspace after it was prepared can keep its earlier permissions, and the sandbox then cannot write it; ' +
  'preparing the project again does not change that. If that may be the cause, tell the user: revoking the ' +
  "project's sandbox access and preparing it again in the shell sandbox settings repairs it."

function noteText(id: string): string {
  return NOTE_TEXT[id] ?? `The sandbox reports a further limit for this error that has no description here (${id}).`
}

/**
 * The note appended to the tool result of a denied call, after the command's
 * own output. Model-facing.
 */
export function sandboxDenialNote(denial: Extract<SandboxDenial, { denied: true }>): string {
  return [
    `[sandbox] This command ran inside the sandbox at the ${denial.level} level, and the sandbox stopped an operation it attempted.`,
    `Stopped: ${denial.line}`,
    LEVEL_PLACES[denial.level],
    ...denial.notes.map(noteText),
    ...(denial.insideWorkspace ? [INSIDE_WORKSPACE_TEXT] : []),
    'Do not try another way of making the same change (a different command, tool, path or script). ' +
      'Either do the work within those locations, or, if the stopped step is needed, call this tool again ' +
      `with the same command, \`${UNCONFINED_ARG}\` set to true and \`${UNCONFINED_REASON_ARG}\` ` +
      'set to one sentence saying why. That asks the user; the command runs outside the sandbox only if they approve.',
  ].join('\n')
}
