/**
 * Contract: the parts of the write guard's escalation ask (F-45 G27) that
 * hold no permission logic. Pure, apart from one realm-wide record.
 *   - `rememberGuardRefusals` / `recalledGuardRefusals`: the paths the guard
 *     last refused for a session's command, so the ask shows the runtime's
 *     record, never text the model wrote.
 *   - `guardFolderOf`: the folder an "allow" choice adds for a refused path.
 *   - `withGuardFolders`, `guardFoldersSettingsPatch`: a folder list with
 *     folders added once, in session state and in the `shellGuard` section.
 */
import type { NexusShellGuardSettings } from '../settings/settingsTypes'
import type { ShellGuardRefusals } from './guardRefusals'
import { currentGuardEnvironment } from './guardEnvironmentHolder'
import { GUARD_MAX_RULES, guardFolderKey, isGuardRuleForm, isPosixGuardEnvironment } from './guardRuleForm'

/** Commands remembered across all sessions; the oldest is dropped past this. */
const REFUSALS_KEPT = 200
const refusedPaths = new Map<string, string[]>()

const refusalKey = (sessionId: string, command: string) => `${sessionId}\u0000${command}`

/** Records the refused paths of a session's command; a command with none is forgotten. */
export function rememberGuardRefusals(
  sessionId: string | undefined,
  command: unknown,
  refusals: ShellGuardRefusals | null,
): void {
  if (!sessionId || typeof command !== 'string' || !command) return
  const key = refusalKey(sessionId, command)
  refusedPaths.delete(key)
  if (!refusals || refusals.paths.length === 0) return
  refusedPaths.set(key, [...refusals.paths])
  while (refusedPaths.size > REFUSALS_KEPT) refusedPaths.delete(refusedPaths.keys().next().value as string)
}

export function recalledGuardRefusals(sessionId: string | undefined, command: string): string[] | undefined {
  return sessionId ? refusedPaths.get(refusalKey(sessionId, command)) : undefined
}

export function forgetGuardRefusalsForTesting(): void {
  refusedPaths.clear()
}

const isRoot = (path: string) => /^[A-Za-z]:\\?$/.test(path) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(path)

/**
 * Security: the folder holding a refused path, as an allow rule (G1 form),
 * or undefined when that folder is a drive or share root: allowing a whole
 * drive is not a choice the ask offers.
 */
export function guardFolderOf(path: string): string | undefined {
  if (isPosixGuardEnvironment(currentGuardEnvironment())) {
    const folder = path.replace(/\/+$/, '').replace(/\/+[^/]*$/, '')
    return isGuardRuleForm(folder) ? folder : undefined
  }
  const trimmed = path.replace(/\//g, '\\').replace(/\\+$/, '')
  const cut = trimmed.lastIndexOf('\\')
  if (cut <= 0) return undefined
  const folder = trimmed.slice(0, cut)
  if (isRoot(folder) || isRoot(`${folder}\\`) || !isGuardRuleForm(folder)) return undefined
  return folder
}

/** `list` with each well-formed folder of `added` appended once, by folder key, within the rule limit. */
export function withGuardFolders(list: readonly string[], added: readonly string[]): string[] {
  const out = [...list]
  const keys = new Set(list.map(folder => guardFolderKey(folder)))
  for (const folder of added) {
    const trimmed = typeof folder === 'string' ? folder.trim() : ''
    if (!trimmed || !isGuardRuleForm(trimmed) || isRoot(trimmed) || isRoot(`${trimmed}\\`) || keys.has(guardFolderKey(trimmed))) continue
    if (out.length >= GUARD_MAX_RULES) break
    keys.add(guardFolderKey(trimmed))
    out.push(trimmed)
  }
  return out
}

/** The user settings' `shellGuard` section with `folders` added to `allowWrite`. */
export function guardFoldersSettingsPatch(
  prev: NexusShellGuardSettings | undefined,
  folders: readonly string[],
): NexusShellGuardSettings {
  const allowWrite = withGuardFolders(prev?.allowWrite ?? [], folders)
  return { ...(prev ?? {}), ...(allowWrite.length > 0 ? { allowWrite } : {}) }
}
