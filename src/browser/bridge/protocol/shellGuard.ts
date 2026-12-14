/**
 * Bridge namespace: `shellGuard` — the `shellGuard` section of the user
 * settings file (F-45 G21, G22, G31), owned by the SharedWorker. Only the user
 * layer is read and written: a repository cannot widen what a guarded command
 * may write.
 */

/** One ecosystem's generated default folders and its switch. */
export type ShellGuardDefaultsGroup = {
  /** A `GuardEcosystem` id. */
  ecosystem: string
  /** False when `shellGuard.defaults.<ecosystem>` is `false`. */
  on: boolean
  /** The folders this computer's environment resolves, listed even when off. */
  folders: string[]
}

export type ShellGuardValues = {
  /** `shellGuard.enabled`, default true. */
  enabled: boolean
  /** `shellGuard.allowWrite` as written. */
  allowWrite: string[]
  /** Every ecosystem, in table order. */
  defaults: ShellGuardDefaultsGroup[]
}

export type ShellGuardFieldPatch = {
  /** `null` clears the field (back to on). */
  enabled?: boolean | null
  /** Replaces the list; `null` or `[]` clears it. Every entry must be in rule form. */
  allowWrite?: string[] | null
  /** Per ecosystem: `false` switches its defaults off, `true` back on. */
  defaults?: Record<string, boolean>
}

export type ShellGuardBridgeActionMap = {
  snapshot: {
    payload: Record<string, never>
    result: { values: ShellGuardValues }
  }
  setField: {
    payload: { patch: ShellGuardFieldPatch }
    result: { ok: true; values: ShellGuardValues }
  }
}
