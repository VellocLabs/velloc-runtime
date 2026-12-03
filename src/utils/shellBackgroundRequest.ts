// The background-start predicate of the shell tools, shared by the host
// dispatcher and the renderer's call rows.

/**
 * Whether a shell call asks to start in the background at once: the model says
 * so with `timeout: 0`; in-process callers set `run_in_background: true`.
 */
export function isShellBackgroundRequest(input: unknown): boolean {
  const args = (input ?? {}) as Record<string, unknown>
  return args.run_in_background === true || args.timeout === 0
}
