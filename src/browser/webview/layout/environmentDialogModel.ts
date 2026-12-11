/**
 * Pure helpers of the rail's Edit environment dialog (F-9): the variable
 * rows as typed, checked into the map that is saved, and which folders a
 * save adds or removes.
 */
import { isProjectEnvName } from '../../../settings/projectEnvironmentShape'
import { folderKey } from '../../../settings/projectEnvironment'

export type EnvRow = { key: string; value: string }

export type EnvRowsCheck = {
  /** The saved map: every filled row, by name. */
  env: Record<string, string>
  /** Indexes of rows whose name is not a variable name, is reserved (PATH), or repeats an earlier one. */
  invalid: number[]
}

/** A row with neither a name nor a value is left out; any other row must have a unique, valid name. */
export function checkEnvRows(rows: readonly EnvRow[]): EnvRowsCheck {
  const env: Record<string, string> = {}
  const invalid: number[] = []
  rows.forEach((row, index) => {
    const key = row.key.trim()
    if (!key && !row.value) return
    if (!isProjectEnvName(key) || Object.prototype.hasOwnProperty.call(env, key)) {
      invalid.push(index)
      return
    }
    env[key] = row.value
  })
  return { env, invalid }
}

/** The rows a saved map shows as, in its order. */
export function envRowsOf(env: Record<string, string>): EnvRow[] {
  return Object.entries(env).map(([key, value]) => ({ key, value }))
}

/** Whether `path` names one of `folders` (separators aside; case aside for drive paths). */
export function hasFolder(folders: readonly string[], path: string): boolean {
  const key = folderKey(path)
  return folders.some(folder => folderKey(folder) === key)
}

/** The folders a save adds and removes, going from `before` to `after`. */
export function folderChanges(
  before: readonly string[],
  after: readonly string[],
): { added: string[]; removed: string[] } {
  return {
    added: after.filter(path => !hasFolder(before, path)),
    removed: before.filter(path => !hasFolder(after, path)),
  }
}
