/**
 * A session's own copy of its environment (F-9), kept in its metadata. It is
 * filled once from a saved environment when the session is bound, or changed
 * from the session's own dialog; a later edit of the saved environment never
 * reaches it. A session without one runs in its project folder alone, with no
 * extra folder or variable.
 *
 * Security: the copy sets what the session's shells run with. Only the
 * runtime writes it; a client's metadata write and an imported transcript
 * never carry it.
 */
import { cleanEnv, cleanFolders, folderKey, type StoredEnvironment } from '../settings/projectEnvironment'
import { ENV_NAME_MAX } from '../settings/projectEnvironmentShape'

export type SessionEnvironment = {
  /** The saved environment it was copied from; absent when there was none. */
  environmentId?: string
  /** Empty: shown as the project folder's name. */
  name: string
  /** The project folder it belongs to; a session bound to another folder ignores the copy. */
  cwd: string
  folders: string[]
  /** The extra folders at the session's first message, once `folders` changed after it. */
  startFolders?: string[]
  env: Record<string, string>
}

/** The extra folders whose instruction files and memory the session loads: those it started with. */
export function startingFoldersOf(environment: SessionEnvironment): string[] {
  return environment.startFolders ?? environment.folders
}

/** The copy a session bound to `saved` starts with. */
export function copyOfEnvironment(saved: StoredEnvironment): SessionEnvironment {
  return {
    environmentId: saved.id,
    name: saved.name,
    cwd: saved.target.cwd,
    folders: [...saved.target.additionalFolders],
    env: { ...saved.env },
  }
}

/** The stored copy, checked, when it belongs to `projectRoot`; otherwise undefined. */
export function sessionEnvironmentFrom(
  metadata: { environment?: unknown } | undefined | null,
  projectRoot: string | undefined,
): SessionEnvironment | undefined {
  const raw = metadata?.environment
  if (typeof raw !== 'object' || raw === null || !projectRoot) return undefined
  const { environmentId, name, cwd, folders, startFolders, env } = raw as Record<string, unknown>
  if (typeof cwd !== 'string' || folderKey(cwd) !== folderKey(projectRoot)) return undefined
  return {
    ...(typeof environmentId === 'string' && environmentId ? { environmentId } : {}),
    name: typeof name === 'string' ? name.slice(0, ENV_NAME_MAX) : '',
    cwd,
    folders: cleanFolders(folders, cwd),
    ...(Array.isArray(startFolders) ? { startFolders: cleanFolders(startFolders, cwd) } : {}),
    env: cleanEnv(env),
  }
}

/** Reads the copy a session runs with; a sub-agent or teammate runs with its owner's. */
export type SessionEnvironmentReader = (sessionId: string) => Promise<SessionEnvironment | undefined>

let reader: SessionEnvironmentReader | null = null

/** Installed by the session manager; null uninstalls it. */
export function setSessionEnvironmentReader(next: SessionEnvironmentReader | null): void {
  reader = next
}

/** The environment `sessionId` runs with, or undefined for none. Rejects when its record cannot be read. */
export async function readSessionEnvironment(sessionId: string | undefined): Promise<SessionEnvironment | undefined> {
  return sessionId && reader ? reader(sessionId) : undefined
}
