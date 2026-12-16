import type { RuntimeFs } from '../../utils/fs/runtimeFs'
import { copyOfEnvironment, type SessionEnvironment } from '../../sessions/sessionEnvironment'
import { folderKey, readPickedForType, touchEnvironment } from '../../settings/projectEnvironment'

export type EnvironmentAtOpenDeps = {
  fs: () => RuntimeFs | null
  homeDir: () => string | undefined
  /** Resolves once the session's start has settled, whether it built or not. */
  waitForInit: (sessionId: string) => Promise<void>
  projectRoot: (sessionId: string) => string | undefined
  hasMessages: (sessionId: string) => boolean | undefined
  write: (sessionId: string, copy: SessionEnvironment | null) => Promise<void>
  /** Records the folder of a launch that took no environment as recent. */
  noteFolder?: (path: string) => Promise<void>
}

/**
 * Contract: copies the environment last picked for a session type into a
 * session of that type once it runs (F-9), only when the session is in that
 * environment's folder and has no messages. With `replace`, a session given
 * none drops the copy it has. A failure leaves the session as it was. `settled`
 * lets readers of the session's environment wait for the copy, so a first read
 * never misses it.
 */
export class EnvironmentAtOpen {
  private readonly pending = new Map<string, Promise<void>>()
  private readonly types = new Map<string, string>()

  constructor(private readonly deps: EnvironmentAtOpenDeps) {}

  /** `built` settles once the session's init has run; the copy waits for it. */
  start(sessionId: string, templateType: string, replace = false, built: Promise<unknown> = Promise.resolve()): void {
    const run: Promise<void> = this.apply(sessionId, templateType, replace, built)
      .catch(() => {})
      .finally(() => {
        if (this.pending.get(sessionId) !== run) return
        this.pending.delete(sessionId)
        this.types.delete(sessionId)
      })
    this.pending.set(sessionId, run)
    this.types.set(sessionId, templateType)
  }

  /** Whether a copy is still being made for the session. */
  isPending(sessionId: string): boolean {
    return this.pending.has(sessionId)
  }

  /** Resolves once no copy is being made for the session. Never rejects. */
  settled(sessionId: string): Promise<void> {
    return this.pending.get(sessionId) ?? Promise.resolve()
  }

  /**
   * The environment a copy still being made is expected to give the session,
   * read without waiting for its start; undefined when none is being made, the
   * session has messages, or the pick is for another folder. A display hint:
   * the settled copy is the answer.
   */
  async preview(sessionId: string): Promise<SessionEnvironment | undefined> {
    const templateType = this.types.get(sessionId)
    const fs = this.deps.fs()
    const homeDir = this.deps.homeDir()
    if (templateType === undefined || !fs || !homeDir) return undefined
    const projectRoot = this.deps.projectRoot(sessionId)
    if (!projectRoot || this.deps.hasMessages(sessionId) === true) return undefined
    const picked = await readPickedForType(fs, homeDir, templateType).catch(() => undefined)
    if (!picked || folderKey(projectRoot) !== folderKey(picked.target.cwd)) return undefined
    return copyOfEnvironment(picked)
  }

  private async apply(sessionId: string, templateType: string, replace: boolean, built: Promise<unknown>): Promise<void> {
    const fs = this.deps.fs()
    const homeDir = this.deps.homeDir()
    if (!fs || !homeDir) return
    await built.catch(() => {})
    await this.deps.waitForInit(sessionId)
    // Read last: a pick made just before this launch may still be on its way to the file.
    const picked = await readPickedForType(fs, homeDir, templateType)
    const projectRoot = this.deps.projectRoot(sessionId)
    if (!projectRoot || this.deps.hasMessages(sessionId) !== false) return
    const saved = picked && folderKey(projectRoot) === folderKey(picked.target.cwd) ? picked : undefined
    if (!saved) {
      if (replace) await this.deps.write(sessionId, null)
      await this.deps.noteFolder?.(projectRoot).catch(() => {})
      return
    }
    await this.deps.write(sessionId, copyOfEnvironment(saved))
    // The order of the list is a convenience: the session has its copy either way.
    await touchEnvironment(fs, homeDir, saved.id).catch(() => {})
  }
}
