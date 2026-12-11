/**
 * Limits and name rules of a project environment (F-9), with no dependency on
 * storage so the dialog model can share them.
 */

/** A variable name a shell accepts on every platform. */
export const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Names the host's shell lookup owns; a project may not replace them. */
const RESERVED_ENV_NAMES = new Set(['PATH', 'PATHEXT'])

/** A variable a project environment may set: a shell name the host does not own. */
export function isProjectEnvName(name: string): boolean {
  return ENV_VAR_NAME.test(name) && !RESERVED_ENV_NAMES.has(name.toUpperCase())
}

/** The longest environment name kept. */
export const ENV_NAME_MAX = 80

/** The most variables kept. */
export const ENV_VARS_MAX = 200

/** The most added folders kept. */
export const ENV_FOLDERS_MAX = 50
