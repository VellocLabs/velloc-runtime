/**
 * The shell sandbox as one session's run-time is built (F-44): the setting is
 * read again, a bound project's preparation starts in the background, and the
 * view the run-time's shell tools are built from is returned. `undefined`
 * while the setting is off or where no service is installed.
 */
import type { ConfinementBackend } from '../permissions/confinementBackend'
import { currentShellSandboxService } from './shellSandboxHolder'

export async function shellSandboxAtBuild(
  /** The session's project folder; absent for a session bound to none. */
  projectRoot: string | undefined,
): Promise<{ enabled: true; backend: ConfinementBackend | undefined } | undefined> {
  const service = currentShellSandboxService()
  if (!service) return undefined
  await service.whenLoaded()
  const enabled = await service.refreshSetting()
  if (projectRoot) service.projectOpened(projectRoot)
  return enabled ? { enabled, backend: service.backendDescription() } : undefined
}
