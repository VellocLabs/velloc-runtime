/**
 * Follows the sandbox view of one session's project after its run-time is
 * built (F-44): each time the view a build would get now differs from the
 * last one heard (the setting, the backend, the project's readiness),
 * `onChange` hears it. Stops when `scope` ends.
 */
import type { ShellSandboxToolView } from '../toolkit/builtin/host/shellSandboxTools'
import type { ToolContract, ToolContractList } from '../toolkit/toolContract'
import { followsSandboxView, withSandboxToolsReplaced } from '../toolkit/toolRegistry'
import { sandboxToolView } from './shellSandboxAtBuild'
import { currentShellSandboxService, onShellSandboxServiceChanged } from './shellSandboxHolder'

/** Equal for two views a session's shell tools are built the same from. */
export function sandboxViewKey(view: ShellSandboxToolView | undefined): string {
  return view?.inEffect ? `in-effect:${JSON.stringify(view.backend ?? null)}` : 'not-in-effect'
}

export function followShellSandboxView(
  projectRoot: string,
  built: ShellSandboxToolView | undefined,
  onChange: (view: ShellSandboxToolView | undefined) => void,
  scope?: AbortSignal,
): void {
  if (scope?.aborted) return
  let heard = sandboxViewKey(built)
  const check = (): void => {
    if (scope?.aborted) return
    const view = sandboxToolView(projectRoot)
    const key = sandboxViewKey(view)
    if (key === heard) return
    heard = key
    onChange(view)
  }
  let leaveService: (() => void) | undefined
  const watchService = (): void => {
    leaveService?.()
    leaveService = currentShellSandboxService()?.onStateChange(check)
    check()
  }
  const leaveHolder = onShellSandboxServiceChanged(watchService)
  watchService()
  scope?.addEventListener(
    'abort',
    () => {
      leaveHolder()
      leaveService?.()
      leaveService = undefined
    },
    { once: true },
  )
}

/** The key a session's shell-tool rewrites are held under while a turn runs. */
const SANDBOX_TOOLS_REWRITE = 'shell-sandbox'

/** The part of a session's engine the shell tools are kept through. */
export type SandboxToolsSession = {
  rewriteToolsBetweenTurns(key: string, rewrite: (tools: ToolContractList) => ToolContractList): void
}

/**
 * Keeps a session's shell tools on its project's sandbox view: after a
 * change, the session lists from its next turn on the shell tools `build`
 * gives for the view now, narrowed by `narrow` as the session's own list was.
 * `build` is the whole tool list a run-time built with `view` starts from.
 */
export function followSandboxInSessionTools(params: {
  session: SandboxToolsSession
  projectRoot: string
  built: ShellSandboxToolView | undefined
  build: (view: ShellSandboxToolView | undefined) => ToolContractList
  narrow: (list: ToolContractList) => readonly ToolContract[]
  scope?: AbortSignal
}): void {
  const { session, build, narrow } = params
  followShellSandboxView(
    params.projectRoot,
    params.built,
    view => {
      const built = build(view)
      const fresh = narrow(built.filter(tool => followsSandboxView(tool.name)))
      session.rewriteToolsBetweenTurns(SANDBOX_TOOLS_REWRITE, current => withSandboxToolsReplaced(current, fresh, built))
    },
    params.scope,
  )
}
