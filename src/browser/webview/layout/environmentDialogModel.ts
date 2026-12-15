/**
 * Pure helpers of the environment dialog (F-9): the variable rows as typed,
 * checked into the map that is saved.
 */
import { isProjectEnvName } from '../../../settings/projectEnvironmentShape'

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
