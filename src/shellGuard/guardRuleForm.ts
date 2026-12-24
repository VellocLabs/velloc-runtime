/**
 * Contract: the form the host accepts for one write-guard allow rule (F-45
 * G1): an absolute Windows path (`X:\...` or `\\server\share\...`, either
 * separator), no `..` component, no NUL, and `*` only in a component after
 * the drive or share. On a POSIX host (`posix`, by default what the published
 * environment says) it is a path from `/` instead, never `/` itself. Also the
 * limits on one call's list.
 * Security: the host checks the same form and refuses the whole call when
 * one rule fails, so the runtime drops a bad rule before it is sent.
 */

import type { GuardEnvironment } from './guardDefaults'
import { currentGuardEnvironment } from './guardEnvironmentHolder'

/** At most this many rules in one call (G1). */
export const GUARD_MAX_RULES = 256
/** At most this many UTF-8 bytes across one call's rules (G1). */
export const GUARD_MAX_RULE_BYTES = 32 * 1024

const SEPARATOR = /[\\/]/

/** Variables Windows sets for every process: one with a Windows value means a Windows host. */
const WINDOWS_VARIABLES = new Set(['userprofile', 'homedrive', 'systemroot', 'windir', 'localappdata'])

/** True for a value from `/`, which a Linux host may give even a Windows variable (WSL does). */
export function isPosixPath(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().startsWith('/')
}

/** True for the environment of a POSIX host. An empty one, not published yet, is not. */
export function isPosixGuardEnvironment(environment: GuardEnvironment): boolean {
  const set = Object.entries(environment).filter(([, value]) => typeof value === 'string' && value.trim() !== '')
  if (set.some(([name, value]) => WINDOWS_VARIABLES.has(name.toLowerCase()) && !isPosixPath(value))) return false
  return set.some(([name, value]) => name === 'HOME' && isPosixPath(value))
}

const isPosixHost = () => isPosixGuardEnvironment(currentGuardEnvironment())

/** Length of the drive (`C:\`) or share (`\\server\share\`) part; 0 when the path is not absolute. */
function rootLength(path: string): number {
  if (/^[A-Za-z]:[\\/]/.test(path)) return 3
  if (/^[\\/]{2}/.test(path)) {
    let separators = 0
    for (let i = 2; i < path.length; i++) {
      if (SEPARATOR.test(path[i]!) && ++separators === 2) return i + 1
    }
    // `\\server\share` with nothing after it names the share itself.
    return separators === 1 && !SEPARATOR.test(path[path.length - 1]!) ? path.length : 0
  }
  return 0
}

/** `..`, also with trailing dots or spaces, which Windows reads as `..`. */
function isParentComponent(component: string): boolean {
  return /^\.\.[. ]*$/.test(component)
}

/** True when `rule` has the form G1 allows. */
export function isGuardRuleForm(rule: string, posix = isPosixHost()): boolean {
  if (rule.length === 0 || rule.includes('\0')) return false
  if (posix) {
    const components = rule.split('/')
    // `/.` is the root by another name.
    return rule.startsWith('/') && !components.includes('..') && components.some(component => component !== '' && component !== '.')
  }
  const root = rootLength(rule)
  if (root === 0) return false
  if (rule.slice(0, root).includes('*')) return false
  if (rule.slice(2).split(SEPARATOR).some(isParentComponent)) return false
  // The server and share names must be real names.
  if (root > 3 && rule.slice(2, root).split(SEPARATOR).filter(Boolean).length < 2) return false
  return true
}

/** UTF-8 length of a rule, as the host counts it. */
export function guardRuleBytes(rule: string): number {
  return new TextEncoder().encode(rule).length
}

/**
 * One key per folder: case, `/` or `\` and trailing separators aside, as
 * Windows names it. A drive root keeps its separator. On a POSIX host only
 * trailing separators are put aside.
 */
export function guardFolderKey(rule: string, posix = isPosixHost()): string {
  if (posix) return rule.trim().replace(/(?<=[^/])\/+$/, '')
  const folded = rule.trim().replace(/\//g, '\\').toLowerCase()
  return /^[a-z]:\\$/.test(folded) ? folded : folded.replace(/\\+$/, '')
}
