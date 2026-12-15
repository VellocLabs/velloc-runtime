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

/**
 * The `guard` input of `exec.bash`, `exec.powerShell` and `shell.spawn`
 * (F-45 G1): the folders every process of the call may write. Sent only to a
 * host that lists the matching primitive; an older host would ignore it and
 * run the command unguarded.
 */
export type BridgeShellGuardInput = {
  /** Non-empty, at most 256 bytes. */
  session_id: string
  /** 1..256 absolute folders, at most 32 KiB in all. */
  allow: string[]
}

/**
 * What the host reports for a call that sent `guard` (F-45 G5), read from the
 * guard's own log after the first process exits (G6): on `exec.*`'s result
 * and on `shell.spawn`'s stream exit event.
 */
export type BridgeShellGuardFacts = {
  /** Whether the first process ran with the guard. */
  applied: boolean
  /** `""`, or why the guard was not (fully) applied (G7). */
  reason: string
  /** Up to 20 distinct refused paths, in the order first refused. */
  refused: string[]
  /** Every refused write, repeats included. */
  refusedCount: number
}

/** The primitives a host lists when it honours `guard` on a shell call (G4). */
export const EXEC_GUARD_PRIMITIVE = 'exec.guard'
export const SPAWN_GUARD_PRIMITIVE = 'shell.spawn.guard'
