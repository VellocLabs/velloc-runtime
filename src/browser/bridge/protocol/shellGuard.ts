/**
 * The write guard's shapes on the host bridge (F-45 G1, G4, G5): the `guard`
 * input of a shell call and the facts the host reports back.
 */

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
