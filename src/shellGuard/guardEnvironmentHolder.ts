/**
 * Seam supplying the host's published environment to the write guard's call
 * planning (F-45 G28): the defaults resolve from it. Nothing configured, or
 * nothing published yet: an empty environment, and no call is guarded.
 */
import { createRealmHolder } from '../utils/realmHolder'
import type { GuardEnvironment } from './guardDefaults'

const holder = createRealmHolder<() => GuardEnvironment | undefined>('shell-guard-environment')

/** Set (or, with `null`, clear) the reader of the published environment. */
export function configureGuardEnvironment(read: (() => GuardEnvironment | undefined) | null): void {
  holder.set(read)
}

/** The published environment; empty when none is known. */
export function currentGuardEnvironment(): GuardEnvironment {
  return holder.get()?.() ?? {}
}
