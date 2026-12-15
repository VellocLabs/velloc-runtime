/**
 * The write guard's variables read from the host process (F-45 G28): the
 * page's published environment does not carry the user's folders, so the
 * defaults are resolved from what `shell.env` answers.
 */
import { GUARD_ENVIRONMENT_NAMES } from './guardDefaults'

/** The host's limit on names per `shell.env` call. */
const ENV_NAMES_PER_CALL = 64

type EnvReader = { env(names: string[]): Promise<Record<string, string | null>> }

/** The set variables among `GUARD_ENVIRONMENT_NAMES`; empty when the host cannot answer. Never throws. */
export async function readGuardHostVariables(shell: EnvReader): Promise<Record<string, string>> {
  try {
    const out: Record<string, string> = {}
    for (let i = 0; i < GUARD_ENVIRONMENT_NAMES.length; i += ENV_NAMES_PER_CALL) {
      const values = await shell.env(GUARD_ENVIRONMENT_NAMES.slice(i, i + ENV_NAMES_PER_CALL))
      for (const [name, value] of Object.entries(values ?? {})) {
        if (typeof value === 'string' && value.trim() !== '') out[name] = value
      }
    }
    return out
  } catch {
    return {}
  }
}
