/**
 * The write guard's variables read from the host process (F-45 G28): the
 * page's published environment does not carry the user's folders, so the
 * defaults are resolved from what `shell.env` answers.
 */
import { GUARD_ENVIRONMENT_NAMES } from './guardDefaults'
import { POSIX_GUARD_ENVIRONMENT_NAMES } from './guardDefaultsPosix'
import { isPosixGuardEnvironment, isPosixPath } from './guardRuleForm'

/** The host's limit on names per `shell.env` call. */
const ENV_NAMES_PER_CALL = 64

type EnvReader = { env(names: string[]): Promise<Record<string, string | null>> }

async function readVariables(shell: EnvReader, names: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (let i = 0; i < names.length; i += ENV_NAMES_PER_CALL) {
    const values = await shell.env(names.slice(i, i + ENV_NAMES_PER_CALL))
    for (const [name, value] of Object.entries(values ?? {})) {
      if (typeof value === 'string' && value.trim() !== '') out[name] = value
    }
  }
  return out
}

/**
 * The set variables among `GUARD_ENVIRONMENT_NAMES`, or among the POSIX ones
 * when the host has none of the user folders Windows always sets; empty when
 * the host cannot answer. Never throws.
 */
export async function readGuardHostVariables(shell: EnvReader): Promise<Record<string, string>> {
  try {
    const out = await readVariables(shell, GUARD_ENVIRONMENT_NAMES)
    if ([out.USERPROFILE, out.LOCALAPPDATA, out.SystemRoot].some(value => value && !isPosixPath(value))) return out
    const posix = await readVariables(shell, POSIX_GUARD_ENVIRONMENT_NAMES)
    return isPosixGuardEnvironment(posix) ? posix : out
  } catch {
    return {}
  }
}
