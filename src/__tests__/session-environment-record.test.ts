/**
 * Writing a live session's environment copy (F-9): the record holds it, and
 * the running engine gets the folders that changed.
 */
import { describe, expect, it, vi } from 'vitest'
import { SessionMetaRecords } from '../browser/worker/SessionMetaRecords'
import { SharedWorkerSessionManager } from '../browser/worker/SharedWorkerSessionManager'
import { startingFoldersOf } from '../sessions/sessionEnvironment'
import type { BrowserSessionMetadata } from '../sessions/sessionRecords'

const ROOT = '/work/app'

function rig() {
  let metadata: BrowserSessionMetadata = {
    projectRoot: ROOT,
    environment: { name: 'dev', cwd: ROOT, folders: ['/lib', '/old'], env: {} },
  }
  const receiveFrame = vi.fn(async (_frame: unknown) => {})
  const entry = {
    worker: { receiveFrame },
    conversationStore: {
      getSessionMetadata: async () => metadata,
      updateSessionMetadata: async (patch: Partial<BrowserSessionMetadata>) => (metadata = { ...metadata, ...patch }),
    },
  }
  const sessions = new Map<string, unknown>([['s1', entry]])
  const records = new SessionMetaRecords({ sessions } as unknown as ConstructorParameters<typeof SessionMetaRecords>[0])
  const updates = () => receiveFrame.mock.calls.map(([frame]) => (frame as { payload: { update: unknown } }).payload.update)
  return { records, sessions, entry, updates, stored: () => metadata.environment }
}

describe("a live session's environment copy", () => {
  const next = { name: 'dev', cwd: ROOT, folders: ['/lib', '/new'], env: { A: '1' } }

  it('is stored, and the session gets only the folders that changed', async () => {
    const { records, updates, stored } = rig()
    await records.writeEnvironment('s1', ROOT, next)
    expect(stored()).toEqual(next)
    expect(await records.readEnvironment('s1', ROOT)).toEqual(next)
    expect(updates()).toEqual([
      { type: 'addDirectories', directories: ['/new'], destination: 'session' },
      { type: 'removeDirectories', directories: ['/old'], destination: 'session', grantedBy: 'session' },
    ])
  })

  it('once the session has messages, keeps the folders it started with beside the new ones', async () => {
    const { records, stored } = rig()
    await records.writeEnvironment('s1', ROOT, next, true)
    expect(stored()).toEqual({ ...next, startFolders: ['/lib', '/old'] })
    await records.writeEnvironment('s1', ROOT, { ...next, folders: [] }, true)
    expect(startingFoldersOf((await records.readEnvironment('s1', ROOT))!)).toEqual(['/lib', '/old'])
  })

  it("a teammate reads and changes its owner's", async () => {
    const { records, sessions, stored } = rig()
    const manager = {
      sessions,
      permissionRelay: { outermost: (id: string) => (id === 'mate' ? 's1' : id) },
      environmentAtOpen: { settled: async () => {} },
      sessionHasMessages: () => false,
      writeEnvironmentNow: Reflect.get(SharedWorkerSessionManager.prototype, 'writeEnvironmentNow'),
      getSessionProjectRoot: (id: string) => (id === 's1' ? ROOT : '/elsewhere'),
      metaRecords: records,
    } as unknown as SharedWorkerSessionManager
    const { readSessionEnvironment, writeSessionEnvironment } = SharedWorkerSessionManager.prototype
    await writeSessionEnvironment.call(manager, 'mate', { ...next, cwd: '/elsewhere' })
    expect(stored()).toEqual(next)
    expect(await readSessionEnvironment.call(manager, 'mate')).toEqual(next)
  })

  it('is written to a session still starting once its store is bound', async () => {
    const { records, sessions, entry, stored } = rig()
    let started = () => {}
    const init = new Promise<void>(resolve => (started = resolve))
    const starting: { worker: object; conversationStore?: unknown } = { worker: { ...entry.worker, waitForInit: () => init } }
    sessions.set('s1', starting)
    const manager = {
      sessions,
      permissionRelay: { outermost: (id: string) => id },
      environmentAtOpen: { settled: async () => {} },
      sessionHasMessages: () => false,
      writeEnvironmentNow: Reflect.get(SharedWorkerSessionManager.prototype, 'writeEnvironmentNow'),
      getSessionProjectRoot: () => ROOT,
      metaRecords: records,
    } as unknown as SharedWorkerSessionManager
    const written = SharedWorkerSessionManager.prototype.writeSessionEnvironment.call(manager, 's1', next)
    starting.conversationStore = entry.conversationStore
    started()
    await written
    expect(stored()).toEqual(next)
  })

  it('dropped, takes its folders away; a session that is not open is refused', async () => {
    const { records, updates, stored } = rig()
    await records.writeEnvironment('s1', ROOT, null)
    expect(stored()).toBeNull()
    expect(updates()).toEqual([
      { type: 'removeDirectories', directories: ['/lib', '/old'], destination: 'session', grantedBy: 'session' },
    ])
    await expect(records.writeEnvironment('gone', ROOT, next)).rejects.toThrow('not open')
  })
})
