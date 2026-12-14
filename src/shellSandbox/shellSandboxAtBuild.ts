/**
 * The shell sandbox as one session's run-time is built (F-44): the setting is
 * read again, a bound project's preparation starts in the background, and the
 * view the run-time's shell tools are built from is returned. `undefined`
 * while the sandbox is not in effect for the session: the setting is off, no
 * service is installed, the session has no project, or its project cannot be
 * confined. The session is named for its project in the published state
 * until `scope`, the run-time's own, ends.
 */
import type { ConfinementBackend } from '../permissions/confinementBackend'
import { currentSandboxView, sandboxInEffect } from './shellCallConfinement'
import { currentShellSandboxService } from './shellSandboxHolder'

/** How long a build waits for a preparation the host refuses at once. */
const REFUSAL_WAIT_MS = 1000

export async function shellSandboxAtBuild(
  /** The session's project folder; absent for a session bound to none. */
  projectRoot: string | undefined,
  sessionId?: string,
  scope?: AbortSignal,
): Promise<{ inEffect: true; backend: ConfinementBackend | undefined } | undefined> {
  const service = currentShellSandboxService()
  if (!service) return undefined
  await service.whenLoaded()
  await service.refreshSetting()
  if (projectRoot) {
    service.projectOpened(projectRoot, sessionId)
    if (sessionId) {
      const left = (): void => service.sessionLeft(projectRoot, sessionId)
      if (scope?.aborted) left()
      else scope?.addEventListener('abort', left, { once: true })
    }
    await service.settledSoon(projectRoot, REFUSAL_WAIT_MS)
  }
  return sandboxToolView(projectRoot)
}

/** The view a session's shell tools are built from now; `undefined` while the sandbox is not in effect for its project. */
export function sandboxToolView(
  projectRoot: string | undefined,
): { inEffect: true; backend: ConfinementBackend | undefined } | undefined {
  const view = currentSandboxView()
  return sandboxInEffect(view, projectRoot) ? { inEffect: true, backend: view.backend } : undefined
}
