/**
 * Contract: what a guarded shell call's refused writes become (F-45 G25,
 * G26). Pure. The host's result facts (G5) are read defensively, and only
 * they are used: the command's own output never adds or hides a refusal
 * (G6). A call with no refused write gets nothing: no note, no card line.
 *   - `readShellGuardFacts`: the facts as the host sent them, or null.
 *   - `guardRefusals`: the count and paths the tool card shows (G26).
 *   - `guardRefusalNote`: the note the model gets after the command's own
 *     output and exit code, whatever the exit code (G25).
 *   - `appendGuardRefusalNote`, `withGuardRefusalNote`: a shell result's text,
 *     or the result, with that note appended.
 *   - `suspectedRefusalNote`, `withSuspectedRefusalNote`: on a POSIX host a
 *     program that goes past the C library is refused without a record. When
 *     a guarded call failed on a denied access and nothing was recorded, the
 *     model is told so as a possibility. It is no refusal: no count, no card
 *     line, and it offers nothing the model could not ask for before.
 */
import type { BridgeShellGuardFacts } from '../browser/bridge/protocol/shellGuard'
import { currentGuardEnvironment } from './guardEnvironmentHolder'
import { isPosixGuardEnvironment } from './guardRuleForm'

/** The host lists at most this many distinct refused paths (G5). */
export const GUARD_REFUSED_PATH_LIMIT = 20

/**
 * The tool-result part field holding a shell call's refused-write count, for
 * the card's collapsed label (G26). UI only: the model request keeps a tool
 * result's `result` alone, and the persisted transcript keeps the field
 * beside its slim preview.
 */
export const SHELL_WRITES_BLOCKED_KEY = 'writesBlocked'

/** The refused writes of one call, as the tool card shows them (G26). */
export type ShellGuardRefusals = {
  /** Every refused write, repeats included; at least 1. */
  count: number
  /** Up to 20 distinct refused paths, in the order first refused. */
  paths: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The `guard` facts of a host result or exit record, or null when there are
 * none. Paths that are not non-empty strings are dropped and the list is cut
 * at 20; a count below the number of listed paths is raised to it.
 */
export function readShellGuardFacts(value: unknown): BridgeShellGuardFacts | null {
  if (!isRecord(value)) return null
  const refused = Array.isArray(value.refused)
    ? value.refused
        .filter((path): path is string => typeof path === 'string' && path.length > 0)
        .slice(0, GUARD_REFUSED_PATH_LIMIT)
    : []
  const rawCount = value.refusedCount
  const count =
    typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0
      ? Math.floor(rawCount)
      : 0
  return {
    applied: value.applied === true,
    reason: typeof value.reason === 'string' ? value.reason : '',
    refused,
    refusedCount: Math.max(count, refused.length),
  }
}

/** The refused writes of a call, or null when it refused none. */
export function guardRefusals(
  facts: BridgeShellGuardFacts | null | undefined,
): ShellGuardRefusals | null {
  if (!facts || facts.refusedCount <= 0) return null
  return { count: facts.refusedCount, paths: [...facts.refused] }
}

/**
 * The note appended after a guarded call's own output (G25). Model-facing.
 * "+M more" is said only when the host's list is full: below 20 every
 * refused path is listed, and the count's remainder is repeats.
 */
export function guardRefusalNote(refusals: ShellGuardRefusals, canEscalate = true): string {
  const { count, paths } = refusals
  const more =
    paths.length >= GUARD_REFUSED_PATH_LIMIT && count > paths.length
      ? [`+${count - paths.length} more`]
      : []
  const unnamed = paths.length === 0 && isPosixGuardEnvironment(currentGuardEnvironment())
    ? ['(which paths was not recorded)']
    : []
  return [
    `[write guard] This command ran under the write guard, which refused ${count} ` +
      `${count === 1 ? 'write' : 'writes'} outside the folders it may write (each failed as "access denied"):`,
    ...paths,
    ...unnamed,
    ...more,
    'Writes inside the allowed folders were made, and nothing was rolled back. ' +
      'If a refused write is needed, do not try another command, tool or path for the same change; ' +
      (canEscalate
        ? 'call this tool again with the same command, `unconfined` set to true and `unconfined_reason` ' +
          'saying in one sentence why it has to write there, and the user is asked.'
        : 'tell the user which path and why instead.'),
  ].join('\n')
}

/** How programs report an access Landlock refused. */
const DENIED = /permission denied|invalid cross-device link|\bEACCES\b|\bEXDEV\b/i

/** How sudo, pkexec and snap report that the process may not gain rights, as none can under Landlock. */
const NO_NEW_RIGHTS = /no new privileges|must be setuid root|snap-confine is packaged without necessary permissions/i

/**
 * The hint for a guarded call that failed with `output`, or null: the guard
 * recorded a refusal, the host is no POSIX one, or nothing looks denied.
 */
export function suspectedRefusalNote(
  output: string,
  facts: BridgeShellGuardFacts | null | undefined,
  canEscalate = true,
): string | null {
  if (!facts?.applied || facts.refusedCount > 0) return null
  if (!isPosixGuardEnvironment(currentGuardEnvironment())) return null
  if (NO_NEW_RIGHTS.test(output)) {
    return '[write guard] This command ran under the write guard, where no program can raise its rights, ' +
      'so sudo, pkexec and snap programs fail. ' +
      (canEscalate
        ? 'If the command needs one, call this tool again with the same command, `unconfined` set to true and ' +
          '`unconfined_reason` saying in one sentence why, and the user is asked.'
        : 'If the command needs one, tell the user why.')
  }
  if (!DENIED.test(output)) return null
  return '[write guard] This command ran under the write guard, which blocks writes outside the folders it may write. ' +
    'If what was denied above is a write, the guard blocked it; the path was not recorded. ' +
    (canEscalate
      ? 'If that write is needed, call this tool again with the same command, `unconfined` set to true and ' +
        '`unconfined_reason` saying in one sentence why it has to write there, and the user is asked.'
      : 'If that write is needed, tell the user which path and why.')
}

/**
 * A failed shell result with `suspectedRefusalNote` appended; any other
 * result unchanged. `exitCode`: the host's, for a result that is only text.
 */
export function withSuspectedRefusalNote(
  data: unknown,
  facts: BridgeShellGuardFacts | null | undefined,
  canEscalate = true,
  exitCode?: unknown,
): unknown {
  const output = typeof data === 'string' ? (exitCode === 0 ? undefined : data) : isRecord(data) && data.exit_code !== 0 ? data.output : undefined
  const note = typeof output === 'string' ? suspectedRefusalNote(output, facts, canEscalate) : null
  if (!note) return data
  return typeof data === 'string' ? `${data}\n\n${note}` : { ...(data as object), output: `${output}\n\n${note}` }
}

/** A result's text with the note after it; unchanged when nothing was refused. */
export function appendGuardRefusalNote(
  text: string,
  refusals: ShellGuardRefusals | null,
  canEscalate = true,
): string {
  if (!refusals) return text
  const note = guardRefusalNote(refusals, canEscalate)
  return text ? `${text}\n\n${note}` : note
}

/**
 * A shell result with the note appended: to a string result, or to the
 * `output` of a `{ output, exit_code }` result. Any other result, or no
 * refused write, comes back unchanged.
 */
export function withGuardRefusalNote(
  data: unknown,
  refusals: ShellGuardRefusals | null,
  canEscalate = true,
): unknown {
  if (!refusals) return data
  if (typeof data === 'string') return appendGuardRefusalNote(data, refusals, canEscalate)
  if (isRecord(data) && typeof data.output === 'string') {
    return { ...data, output: appendGuardRefusalNote(data.output, refusals, canEscalate) }
  }
  return data
}
