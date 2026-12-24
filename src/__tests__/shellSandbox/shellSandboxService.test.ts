/**
 * The realm's shell-sandbox service (F-44): the setting, the host's backend
 * description and workspace readiness, against a fake host.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BridgeWorkspacePrepareResult } from '../../browser/bridge/protocol/confinement'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../../settings/settingsStore'
import { normalizeSettings } from '../../settings/settingsNormalize'
import { readShellSandboxDeclined, writeShellSandboxDeclined } from '../../shellSandbox/runtimeShellSandbox'
import {
  NO_BACKEND,
  PROGRESS_PUBLISH_INTERVAL_MS,
  ShellSandboxService,
  backendFromHost,
  type DeclinedRoot,
  type ShellSandboxHost,
} from '../../shellSandbox/ShellSandboxService'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'
import { readShellSandboxState, type ShellSandboxState } from '../../shellSandbox/shellSandboxProtocol'
import type { ConfinementChoice } from '../../shellSandbox/confinementShape'

const HOST_BACKEND = {
  id: 'test-backend',
  available: true,
  unavailableReason: '',
  levels: ['workspace-write'],
  unsupportedShells: ['bash'],
  enforcement: 'partial',
  confines: { writes: true, reads: false, network: false },
  preparation: 'persistent',
  gaps: ['hard-links'],
  denialSignatures: ['Access is denied'],
  modelNotes: [],
  tempVariables: ['TMP', 'TEMP'],
}

const done = (over: Partial<BridgeWorkspacePrepareResult> = {}): BridgeWorkspacePrepareResult => ({
  ready: true,
  reason: '',
  systemError: 0,
  changed: true,
  objectsDone: 3,
  objectsFailed: 0,
  failedObjects: [],
  ...over,
})

type Gate = { resolve: (result: BridgeWorkspacePrepareResult) => void }

/** The declined roots as the user's data holds them, shared by the services of one test. */
type SavedDeclined = { roots: DeclinedRoot[]; writes: number; failRead?: boolean; failWrite?: boolean }

function rig(options: {
  enabled?: boolean
  backend?: unknown
  prepared?: boolean
  choice?: ConfinementChoice
  delay?: () => Promise<void>
  saved?: SavedDeclined
  /** Host readiness questions that fail before one is answered. */
  lostAnswers?: number
} = {}) {
  let enabled = options.enabled ?? true
  const calls: string[] = []
  const gates: Gate[] = []
  const answers: BridgeWorkspacePrepareResult[] = []
  const progress: Array<(p: { request_id: string; done: number; failed: number }) => void> = []
  let inFlight = 0
  let mostInFlight = 0
  const operation = (name: string) => (root: string, onProgress: (p: never) => void) => {
    calls.push(`${name} ${root}`)
    progress.push(onProgress as never)
    mostInFlight = Math.max(mostInFlight, inFlight + 1)
    const queued = answers.shift()
    if (queued) return Promise.resolve(queued)
    inFlight++
    return new Promise<BridgeWorkspacePrepareResult>(resolve =>
      gates.push({
        resolve: result => {
          inFlight--
          resolve(result)
        },
      }),
    )
  }
  const host: ShellSandboxHost = {
    backend: async () => {
      if (options.backend === 'throw') throw new Error('no capability')
      return (options.backend ?? HOST_BACKEND) as never
    },
    readiness: async root => {
      calls.push(`readiness ${root}`)
      if (options.lostAnswers) {
        options.lostAnswers--
        throw new Error('the port is gone')
      }
      return { prepared: options.prepared === true }
    },
    prepare: operation('prepare'),
    revoke: operation('revoke'),
    cancelPrepare: async root => {
      calls.push(`cancel ${root}`)
    },
  }
  const service = new ShellSandboxService({
    host,
    ...(options.choice ? { readChoice: async () => ({ ...options.choice! }) } : {}),
    readEnabled: async () => enabled,
    writeEnabled: async next => {
      calls.push(`write ${next}`)
      enabled = next
    },
    delay:
      options.delay ??
      (async () => {
        calls.push('delay')
      }),
    ...(options.saved
      ? {
          readDeclined: async () => {
            if (options.saved!.failRead) throw new Error('unreadable')
            return options.saved!.roots.map(entry => ({ ...entry }))
          },
          writeDeclined: async (roots: DeclinedRoot[]) => {
            if (options.saved!.failWrite) throw new Error('not saved')
            options.saved!.roots = roots.map(entry => ({ ...entry }))
            options.saved!.writes += 1
          },
        }
      : {}),
  })
  const states: ShellSandboxState[] = []
  const unsubscribe = service.onStateChange(state => states.push(state))
  return {
    service,
    calls,
    gates,
    answers,
    progress,
    states,
    unsubscribe,
    setFile: (next: boolean) => (enabled = next),
    /** The most prepares and revokes the host had unanswered at once. */
    mostInFlight: () => mostInFlight,
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
const ROOT = 'D:\\work\\project'
const workspace = (service: ShellSandboxService) => service.getState().workspaces[0]

describe('backend description from the host', () => {
  it('keeps the fields the policy reads and drops ids it does not know', () => {
    const backend = backendFromHost({ ...HOST_BACKEND, levels: ['workspace-write', 'strict'], unsupportedShells: ['bash', 'fish'] })
    expect(backend).toMatchObject({
      id: 'test-backend',
      available: true,
      levels: ['workspace-write'],
      unsupportedShells: ['bash'],
      enforcement: 'partial',
      preparation: 'persistent',
      denialSignatures: ['Access is denied'],
      tempVariables: ['TMP', 'TEMP'],
    })
    expect(backend).not.toHaveProperty('unavailableReason')
  })

  it('is no backend when the answer is not a description', () => {
    expect(backendFromHost(null)).toBeUndefined()
    expect(backendFromHost({ id: 7, available: true })).toBeUndefined()
    expect(backendFromHost({ id: 'x' })).toBeUndefined()
  })

  it('a host that cannot be asked counts as a backend that is not available', async () => {
    const { service } = rig({ backend: 'throw' })
    await service.load()
    expect(service.backendDescription()).toEqual(NO_BACKEND)
    expect(service.getState().backend).toMatchObject({ available: false, unavailableReason: 'no-backend-for-platform' })
  })
})

describe('the setting', () => {
  it('is off until loaded and follows the file after', async () => {
    const { service, setFile } = rig({ enabled: true })
    expect(service.isEnabled()).toBe(false)
    await service.load()
    expect(service.isEnabled()).toBe(true)
    setFile(false)
    expect(await service.refreshSetting()).toBe(false)
  })

  it('is written with a backend that is not available too, and prepares nothing there', async () => {
    const { service, calls } = rig({ enabled: false, backend: { ...HOST_BACKEND, available: false, unavailableReason: 'start-refused' } })
    await service.load()
    service.projectOpened(ROOT)
    await service.setEnabled(true)
    await settle()
    expect(calls).toEqual(['write true'])
    expect(service.isEnabled()).toBe(true)
    await service.setEnabled(false)
    expect(service.isEnabled()).toBe(false)
  })

  it('keeps the value held when the write fails', async () => {
    const service = new ShellSandboxService({
      host: {
        backend: async () => HOST_BACKEND as never,
        readiness: async () => ({ prepared: true }),
        prepare: () => new Promise<never>(() => {}),
        revoke: () => new Promise<never>(() => {}),
        cancelPrepare: async () => {},
      },
      readEnabled: async () => false,
      writeEnabled: async () => {
        throw new Error('disk full')
      },
    })
    await service.load()
    await expect(service.setEnabled(true)).rejects.toThrow('disk full')
    expect(service.isEnabled()).toBe(false)
  })

  it('turning it on prepares the projects already open', async () => {
    const { service, calls } = rig({ enabled: false })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    expect(calls).toEqual([])
    await service.setEnabled(true)
    await settle()
    expect(calls).toEqual(['write true', `readiness ${ROOT}`, `prepare ${ROOT}`])
  })
})

describe('workspace readiness', () => {
  it('prepares a project when it opens with the setting on, publishing progress', async () => {
    const { service, calls, gates, progress, states } = rig()
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    expect(calls).toEqual([`readiness ${ROOT}`, `prepare ${ROOT}`])
    expect(workspace(service)).toEqual({ root: ROOT, state: 'preparing' })
    progress[0]!({ request_id: 'r', done: 2, failed: 0 })
    expect(workspace(service)).toEqual({ root: ROOT, state: 'preparing', progress: { done: 2, failed: 0 } })
    gates[0]!.resolve(done())
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready' })
    expect(states.every(state => readShellSandboxState(state) !== null)).toBe(true)
  })

  it('a root the host already holds prepared is ready without a prepare', async () => {
    const { service, calls } = rig({ prepared: true })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    expect(calls).toEqual([`readiness ${ROOT}`])
    expect(workspace(service)?.state).toBe('ready')
  })

  it('does nothing for an opened project while the setting is off', async () => {
    const { service, calls } = rig({ enabled: false })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    expect(calls).toEqual([])
    expect(workspace(service)).toEqual({ root: ROOT, state: 'unprepared' })
  })

  it('an instant backend is ready once the host says the folder will do, with nothing prepared', async () => {
    const { service, calls } = rig({ backend: { ...HOST_BACKEND, preparation: 'instant' }, prepared: true })
    await service.load()
    expect(await service.whenReady(ROOT)).toEqual({ ready: true })
    expect(calls).toEqual([`readiness ${ROOT}`])
  })

  it('an instant backend can refuse a folder, and the project says why', async () => {
    const { service, answers } = rig({ backend: { ...HOST_BACKEND, preparation: 'instant' } })
    answers.push(done({ ready: false, reason: 'too-wide' }))
    await service.load()
    expect(await service.whenReady('/home/me')).toEqual({ ready: false, reason: 'too-wide' })
    expect(service.getState().workspaces[0]).toMatchObject({ state: 'failed', error: { reason: 'too-wide' } })
  })

  it('an instant backend is asked again after an answer that never came', async () => {
    const { service, calls } = rig({ backend: { ...HOST_BACKEND, preparation: 'instant' }, prepared: true, lostAnswers: 1 })
    await service.load()
    expect((await service.whenReady('/home/me/app')).ready).toBe(false)
    expect(await service.whenReady('/home/me/app')).toEqual({ ready: true })
    expect(calls).toEqual(['readiness /home/me/app', 'readiness /home/me/app'])
  })

  it('two Linux folders that differ in case are two projects', async () => {
    const { service } = rig()
    await service.load()
    service.projectOpened('/home/me/App')
    expect(service.knows('/home/me/App/')).toBe(true)
    expect(service.knows('/home/me/app')).toBe(false)
  })

  it('a confined call queues until the workspace is ready', async () => {
    const { service, gates } = rig()
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    let answered: unknown
    void service.whenReady('d:/work/project/').then(answer => (answered = answer))
    await settle()
    expect(answered).toBeUndefined()
    gates[0]!.resolve(done())
    await settle()
    expect(answered).toEqual({ ready: true })
  })

  it('a call on a root nobody opened prepares it', async () => {
    const { service, calls, answers } = rig()
    await service.load()
    answers.push(done())
    expect(await service.whenReady(ROOT)).toEqual({ ready: true })
    expect(calls).toEqual([`readiness ${ROOT}`, `prepare ${ROOT}`])
  })

  it('a failed preparation is failed with the host reason, and a call there is not ready', async () => {
    const { service, answers, calls } = rig()
    await service.load()
    answers.push(done({ ready: false, reason: 'owner-rights-missing', systemError: 5 }))
    expect(await service.whenReady(ROOT)).toEqual({ ready: false, reason: 'owner-rights-missing' })
    expect(workspace(service)).toEqual({
      root: ROOT,
      state: 'failed',
      error: { reason: 'owner-rights-missing', systemError: 5 },
    })
    // Not tried again by a call; the person asks for it.
    expect(await service.whenReady(ROOT)).toEqual({ ready: false, reason: 'owner-rights-missing' })
    expect(calls.filter(call => call.startsWith('prepare'))).toHaveLength(1)
    answers.push(done())
    service.prepare(ROOT)
    await settle()
    expect(workspace(service)?.state).toBe('ready')
  })

  it('retries a prepare the host answers busy, and never shows the busy answer', async () => {
    const { service, answers, calls, states } = rig()
    await service.load()
    answers.push(done({ ready: false, reason: 'workspace-busy' }), done({ ready: false, reason: 'workspace-busy' }), done())
    expect(await service.whenReady(ROOT)).toEqual({ ready: true })
    expect(calls.filter(call => call === 'delay')).toHaveLength(2)
    expect(calls.filter(call => call.startsWith('prepare'))).toHaveLength(3)
    expect(JSON.stringify(states)).not.toContain('workspace-busy')
  })

  it('a cancelled preparation leaves the root unprepared', async () => {
    const { service, gates, calls } = rig()
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    await service.cancelPrepare(ROOT)
    expect(calls).toContain(`cancel ${ROOT}`)
    gates[0]!.resolve(done({ ready: false, reason: 'cancelled' }))
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'unprepared' })
  })

  it('names the sessions waiting for a root while they wait', async () => {
    const { service, gates } = rig()
    await service.load()
    const stop = new AbortController()
    const first = service.whenReady(ROOT, stop.signal, 'session-a')
    const second = service.whenReady(ROOT, undefined, 'session-b')
    void service.whenReady(ROOT, undefined, 'session-b')
    await settle()
    expect(workspace(service)?.waitingSessions).toEqual(['session-a', 'session-b'])
    stop.abort()
    await first
    expect(workspace(service)?.waitingSessions).toEqual(['session-b'])
    gates[0]!.resolve(done())
    expect(await second).toEqual({ ready: true })
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready' })
  })

  it('a confined call waits for a running revoke instead of answering from the old state', async () => {
    const { service, gates } = rig({ prepared: true })
    await service.load()
    expect(await service.whenReady(ROOT)).toEqual({ ready: true })
    service.revoke(ROOT)
    let answered: unknown
    void service.whenReady(ROOT).then(answer => (answered = answer))
    await settle()
    expect(answered).toBeUndefined()
    gates[0]!.resolve(done())
    await settle()
    // The person revoked the project, so the refused call says declined, not unprepared.
    expect(answered).toEqual({ ready: false, reason: 'declined' })
  })

  it('publishes the shape calls actually run under, beside the saved one', async () => {
    const { service } = rig({
      backend: { ...HOST_BACKEND, shapes: ['fence', 'relaxed'], defaultShape: 'fence' },
      choice: { shape: 'strict', options: [] },
    })
    await service.load()
    expect(service.getState().confinement).toEqual({
      shape: 'strict',
      effectiveShape: 'fence',
      options: [],
    })
  })

  it('a call that waited for a failed revoke hears the cause, not declined', async () => {
    const { service, gates } = rig({ prepared: true })
    await service.load()
    expect(await service.whenReady(ROOT)).toEqual({ ready: true })
    service.revoke(ROOT)
    let answered: unknown
    void service.whenReady(ROOT).then(answer => (answered = answer))
    await settle()
    expect(answered).toBeUndefined()
    gates[0]!.resolve({ ready: false, reason: 'too-wide', systemError: 5, changed: false, objectsDone: 0, objectsFailed: 0, failedObjects: [] })
    await settle()
    expect(answered).toEqual({ ready: false, reason: 'too-wide' })
  })

  it('knows the roots it was shown and no other', async () => {
    const { service } = rig()
    await service.load()
    service.projectOpened(ROOT)
    expect(service.knows('d:/work/project/')).toBe(true)
    expect(service.knows('D:\\work')).toBe(false)
  })

  it('Stop ends the wait, not the preparation', async () => {
    const { service, gates } = rig()
    await service.load()
    const stop = new AbortController()
    const waiting = service.whenReady(ROOT, stop.signal)
    await settle()
    stop.abort()
    expect(await waiting).toEqual({ ready: false, reason: 'stopped' })
    expect(workspace(service)?.state).toBe('preparing')
    gates[0]!.resolve(done())
    await settle()
    expect(workspace(service)?.state).toBe('ready')
  })

  it('a revoked project is prepared by no session and no call, until the person asks for it', async () => {
    const { service, answers, calls } = rig({ prepared: true })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    answers.push(done())
    service.revoke(ROOT)
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'unprepared', revoked: true })
    expect(service.standing(ROOT)).toBe('declined')
    service.projectOpened(ROOT)
    await settle()
    expect(await service.whenReady(ROOT)).toEqual({ ready: false, reason: 'declined' })
    expect(calls.filter(call => call.startsWith('prepare'))).toEqual([])
    answers.push(done())
    service.prepare(ROOT)
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready' })
    expect(service.standing(ROOT)).toBe('ready')
    expect(await service.whenReady(ROOT)).toEqual({ ready: true })
  })

  it('a project whose preparation the person cancelled is declined until they ask for it', async () => {
    const { service, gates, calls, answers } = rig()
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    await service.cancelPrepare(ROOT)
    gates[0]!.resolve(done({ ready: false, reason: 'cancelled' }))
    await settle()
    expect(service.standing(ROOT)).toBe('declined')
    calls.length = 0
    service.projectOpened(ROOT, 'another-session')
    expect(await service.whenReady(ROOT)).toEqual({ ready: false, reason: 'declined' })
    await service.setEnabled(false)
    await service.setEnabled(true)
    await settle()
    expect(calls.filter(call => call.startsWith('prepare'))).toEqual([])
    answers.push(done())
    service.prepare(ROOT)
    await settle()
    expect(service.standing(ROOT)).toBe('ready')
  })

  it('a revoke during a preparation stops it first', async () => {
    const { service, gates, calls, answers } = rig()
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    service.revoke(ROOT)
    expect(calls).toContain(`cancel ${ROOT}`)
    answers.push(done())
    gates[0]!.resolve(done({ ready: false, reason: 'cancelled' }))
    await settle()
    expect(calls.at(-1)).toBe(`revoke ${ROOT}`)
    expect(workspace(service)).toEqual({ root: ROOT, state: 'unprepared', revoked: true })
  })

  it('with a backend that is not available a call is not ready and nothing is prepared', async () => {
    const { service, calls } = rig({ backend: { ...HOST_BACKEND, available: false, unavailableReason: 'start-refused' } })
    await service.load()
    service.projectOpened(ROOT)
    expect(await service.whenReady(ROOT)).toEqual({ ready: false, reason: 'start-refused' })
    expect(calls).toEqual([])
  })
})

describe('a request while an operation runs on the root', () => {
  const shown = (states: ShellSandboxState[], from: number): string[] =>
    states
      .slice(from)
      .map(state => state.workspaces[0]!)
      .map(entry => `${entry.state}${entry.revoked ? ' revoked' : ''}`)
      .filter((entry, at, all) => at === 0 || all[at - 1] !== entry)

  it('a prepare asked for during a revoke runs once the revoke has ended', async () => {
    const { service, gates, calls, states, progress, mostInFlight } = rig({ prepared: true })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready' })
    const from = states.length
    service.revoke(ROOT)
    await settle()
    service.prepare(ROOT)
    await settle()
    progress[0]!({ request_id: 'r', done: 5, failed: 0 })
    expect(calls.filter(call => call.startsWith('prepare'))).toEqual([])
    expect(workspace(service)).toEqual({ root: ROOT, state: 'preparing' })
    gates[0]!.resolve(done())
    await settle()
    expect(calls.slice(-2)).toEqual([`revoke ${ROOT}`, `prepare ${ROOT}`])
    gates[1]!.resolve(done())
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready' })
    expect(service.standing(ROOT)).toBe('ready')
    expect(shown(states, from)).toEqual(['ready revoked', 'preparing', 'ready'])
    expect(mostInFlight()).toBe(1)
  })

  it('a revoke asked for as a preparation finishes is carried out after it', async () => {
    const { service, gates, calls, states, mostInFlight } = rig()
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    const from = states.length
    service.revoke(ROOT)
    expect(calls).toContain(`cancel ${ROOT}`)
    // The cancel reached the host after the walk: the prepare answers ready.
    gates[0]!.resolve(done())
    await settle()
    expect(calls.at(-1)).toBe(`revoke ${ROOT}`)
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready', revoked: true })
    gates[1]!.resolve(done())
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'unprepared', revoked: true })
    expect(service.standing(ROOT)).toBe('declined')
    expect(await service.whenReady(ROOT)).toEqual({ ready: false, reason: 'declined' })
    expect(shown(states, from)).toEqual(['preparing revoked', 'ready revoked', 'unprepared revoked'])
    expect(mostInFlight()).toBe(1)
  })

  it('after several switches in a row the last request holds, one operation at a time', async () => {
    const { service, gates, calls, states, mostInFlight } = rig()
    const revokes = () => calls.filter(call => call.startsWith('revoke')).length
    await service.load()
    service.projectOpened(ROOT)
    await settle()

    // Preparing, then revoke and prepare: prepared.
    service.revoke(ROOT)
    service.prepare(ROOT)
    expect(workspace(service)).toEqual({ root: ROOT, state: 'preparing' })
    gates[0]!.resolve(done({ ready: false, reason: 'cancelled' }))
    await settle()
    expect(calls.at(-1)).toBe(`prepare ${ROOT}`)
    gates[1]!.resolve(done())
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready' })
    expect(revokes()).toBe(0)

    // Revoking, then prepare, revoke, prepare, revoke: revoked, by the one revoke.
    service.revoke(ROOT)
    await settle()
    for (const request of ['prepare', 'revoke', 'prepare', 'revoke'] as const) service[request](ROOT)
    gates[2]!.resolve(done())
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'unprepared', revoked: true })
    expect(revokes()).toBe(1)

    // Preparing, then revoke, prepare, revoke, prepare: prepared.
    service.prepare(ROOT)
    await settle()
    for (const request of ['revoke', 'prepare', 'revoke', 'prepare'] as const) service[request](ROOT)
    gates[3]!.resolve(done({ ready: false, reason: 'cancelled' }))
    await settle()
    gates[4]!.resolve(done())
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready' })
    expect(revokes()).toBe(1)
    expect(gates).toHaveLength(5)
    expect(mostInFlight()).toBe(1)
    expect(states.every(state => readShellSandboxState(state) !== null)).toBe(true)
  })

  it('a prepare waiting behind a revoke is dropped by Cancel, and the root is declined', async () => {
    const { service, gates, calls } = rig({ prepared: true })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    service.revoke(ROOT)
    await settle()
    service.prepare(ROOT)
    await service.cancelPrepare(ROOT)
    expect(calls).not.toContain(`cancel ${ROOT}`)
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready', revoked: true })
    gates[0]!.resolve(done())
    await settle()
    expect(calls.filter(call => call.startsWith('prepare'))).toEqual([])
    expect(workspace(service)).toEqual({ root: ROOT, state: 'unprepared', revoked: true })
    expect(service.standing(ROOT)).toBe('declined')
  })

  it('a Prepare during a preparation for an earlier shape prepares again for the new one', async () => {
    let choice: ConfinementChoice = { shape: 'fence', options: [] }
    const gates: Array<(result: BridgeWorkspacePrepareResult) => void> = []
    const asked: string[] = []
    const service = new ShellSandboxService({
      host: {
        backend: async () => ({ ...HOST_BACKEND, shapes: ['fence', 'relaxed'], defaultShape: 'fence' }) as never,
        readiness: async () => ({ prepared: false }),
        prepare: (_root, _onProgress, request) => {
          asked.push(request?.shape ?? '')
          return new Promise(resolve => gates.push(resolve))
        },
        revoke: () => new Promise<never>(() => {}),
        cancelPrepare: async () => {},
      },
      readEnabled: async () => false,
      writeEnabled: async () => {},
      readChoice: async () => choice,
      writeChoice: async next => {
        choice = next
      },
    })
    await service.load()
    service.prepare(ROOT)
    await settle()
    await service.setConfinement({ shape: 'relaxed', options: [] })
    service.prepare(ROOT)
    gates[0]!({ ...done(), shape: 'fence' })
    await settle()
    expect(asked).toEqual(['fence', 'relaxed'])
    gates[1]!({ ...done(), shape: 'relaxed' })
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready' })
  })

  it('a Revoke during the readiness probe stops the preparation before the host prepares', async () => {
    const { service, calls, gates, answers } = rig()
    await service.load()
    service.projectOpened(ROOT)
    answers.push(done())
    service.revoke(ROOT)
    await settle()
    expect(calls).toEqual([`readiness ${ROOT}`, `cancel ${ROOT}`, `revoke ${ROOT}`])
    expect(gates).toHaveLength(0)
    expect(workspace(service)).toEqual({ root: ROOT, state: 'unprepared', revoked: true })
  })

  it('a confined call during a revoke with a prepare waiting behind it is ready once that prepare is', async () => {
    const { service, gates } = rig({ prepared: true })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    service.revoke(ROOT)
    await settle()
    service.prepare(ROOT)
    let answered: unknown
    void service.whenReady(ROOT).then(answer => (answered = answer))
    gates[0]!.resolve(done())
    await settle()
    expect(answered).toBeUndefined()
    gates[1]!.resolve(done())
    await settle()
    expect(answered).toEqual({ ready: true })
  })
})

describe('a load asked for during a load', () => {
  it('runs after it, so the answer of a host port that came later is the one kept', async () => {
    let release: (() => void) | undefined
    let asked = 0
    const service = new ShellSandboxService({
      host: {
        backend: async () => {
          asked += 1
          if (asked > 1) return HOST_BACKEND as never
          await new Promise<void>(resolve => (release = resolve))
          throw new Error('the port is gone')
        },
        readiness: async () => ({ prepared: false }),
        prepare: async () => done(),
        revoke: async () => done(),
        cancelPrepare: async () => {},
      },
      readEnabled: async () => false,
      writeEnabled: async () => {},
    })
    const first = service.load()
    await settle()
    const second = service.load()
    release!()
    await Promise.all([first, second])
    expect(asked).toBe(2)
    expect(service.backendDescription()?.available).toBe(true)
  })
})

describe('progress publications', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const report = (onProgress: (p: { request_id: string; done: number; failed: number }) => void, done: number, failed = 0) =>
    onProgress({ request_id: 'r', done, failed })
  const preparingStates = (states: ShellSandboxState[]) => states.filter(state => state.workspaces[0]?.state === 'preparing')

  async function preparing() {
    vi.useFakeTimers()
    const harness = rig()
    await harness.service.load()
    harness.service.projectOpened(ROOT)
    await settle()
    harness.states.length = 0
    return harness
  }

  it('a steady stream of reports is published at most once per interval, the last count exact', async () => {
    const { progress, gates, states } = await preparing()
    const reports = 5000
    for (let n = 1; n <= reports; n++) {
      vi.advanceTimersByTime(1)
      report(progress[0]!, n, Math.floor(n / 1000))
    }
    expect(preparingStates(states).length).toBeLessThanOrEqual(Math.ceil(reports / PROGRESS_PUBLISH_INTERVAL_MS) + 2)
    gates[0]!.resolve(done())
    await settle()
    const last = states.at(-1)!.workspaces[0]
    const beforeLast = states.at(-2)!.workspaces[0]
    expect(beforeLast).toEqual({ root: ROOT, state: 'preparing', progress: { done: reports, failed: 5 } })
    expect(last).toEqual({ root: ROOT, state: 'ready' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a burst with no time passing is held back, and the ready state is not delayed', async () => {
    const { progress, gates, states } = await preparing()
    for (let n = 1; n <= 20000; n++) report(progress[0]!, n)
    expect(preparingStates(states).length).toBeLessThanOrEqual(1)
    gates[0]!.resolve(done())
    await settle()
    expect(states.map(state => state.workspaces[0]!.state).slice(-2)).toEqual(['preparing', 'ready'])
    expect(states.at(-2)!.workspaces[0]!.progress).toEqual({ done: 20000, failed: 0 })
    expect(states.length).toBeLessThanOrEqual(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a held-back count is published when the interval is over', async () => {
    const { progress, states } = await preparing()
    report(progress[0]!, 1)
    report(progress[0]!, 2)
    const published = states.length
    vi.advanceTimersByTime(PROGRESS_PUBLISH_INTERVAL_MS)
    expect(states.length).toBe(published + 1)
    expect(states.at(-1)!.workspaces[0]!.progress).toEqual({ done: 2, failed: 0 })
  })

  it('a failed preparation is published at once after the last count', async () => {
    const { progress, gates, states } = await preparing()
    for (let n = 1; n <= 3000; n++) report(progress[0]!, n, n)
    gates[0]!.resolve(done({ ready: false, reason: 'access-denied', systemError: 5 }))
    await settle()
    expect(states.at(-2)!.workspaces[0]).toMatchObject({ state: 'preparing', progress: { done: 3000, failed: 3000 } })
    expect(states.at(-1)!.workspaces[0]).toMatchObject({ state: 'failed', error: { reason: 'access-denied' } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a cancel during a flood publishes the last count, then unprepared, at once', async () => {
    const { service, progress, gates, states, calls } = await preparing()
    for (let n = 1; n <= 10000; n++) {
      if (n % 7 === 0) vi.advanceTimersByTime(1)
      report(progress[0]!, n)
    }
    await service.cancelPrepare(ROOT)
    expect(calls).toContain(`cancel ${ROOT}`)
    gates[0]!.resolve(done({ ready: false, reason: 'cancelled' }))
    await settle()
    expect(states.at(-2)!.workspaces[0]!.progress).toEqual({ done: 10000, failed: 0 })
    expect(states.at(-1)!.workspaces[0]).toEqual({ root: ROOT, state: 'unprepared' })
    expect(preparingStates(states).length).toBeLessThanOrEqual(Math.ceil(10000 / 7 / PROGRESS_PUBLISH_INTERVAL_MS) + 2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a change of state is published at once, carrying the latest count', async () => {
    const { service, progress, states } = await preparing()
    report(progress[0]!, 1)
    report(progress[0]!, 2)
    void service.whenReady(ROOT, undefined, 'session-1')
    expect(states.at(-1)!.workspaces[0]).toMatchObject({ progress: { done: 2, failed: 0 }, waitingSessions: ['session-1'] })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('no timer is left once the last listener is gone, and none is started after', async () => {
    const { progress, unsubscribe } = await preparing()
    report(progress[0]!, 1)
    report(progress[0]!, 2)
    expect(vi.getTimerCount()).toBe(1)
    unsubscribe()
    expect(vi.getTimerCount()).toBe(0)
    report(progress[0]!, 3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a wall clock set back never holds the counts longer than the interval', async () => {
    const { progress, states } = await preparing()
    vi.setSystemTime(Date.now() - 60 * 60 * 1000)
    report(progress[0]!, 1)
    vi.advanceTimersByTime(PROGRESS_PUBLISH_INTERVAL_MS)
    expect(states.at(-1)!.workspaces[0]!.progress).toEqual({ done: 1, failed: 0 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a revoke publishes its last count, then unprepared, at once', async () => {
    const { service, progress, gates, states } = await preparing()
    gates[0]!.resolve(done())
    await settle()
    service.revoke(ROOT)
    await settle()
    for (let n = 1; n <= 4000; n++) report(progress[1]!, n)
    gates[1]!.resolve(done())
    await settle()
    expect(states.at(-2)!.workspaces[0]).toMatchObject({ state: 'ready', progress: { done: 4000, failed: 0 } })
    expect(states.at(-1)!.workspaces[0]).toEqual({ root: ROOT, state: 'unprepared', revoked: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a host error publishes the last count, then failed, at once', async () => {
    vi.useFakeTimers()
    let onProgress: ((p: { request_id: string; done: number; failed: number }) => void) | undefined
    let reject: ((error: Error) => void) | undefined
    const service = new ShellSandboxService({
      host: {
        backend: async () => HOST_BACKEND as never,
        readiness: async () => ({ prepared: false }),
        prepare: (_root, report) => {
          onProgress = report as never
          return new Promise((_resolve, fail) => (reject = fail))
        },
        revoke: async () => done(),
        cancelPrepare: async () => {},
      },
      readEnabled: async () => true,
      writeEnabled: async () => {},
    })
    const states: ShellSandboxState[] = []
    service.onStateChange(state => states.push(state))
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    for (let n = 1; n <= 2000; n++) report(onProgress!, n)
    reject!(new Error('port closed'))
    await settle()
    expect(states.at(-2)!.workspaces[0]).toMatchObject({ state: 'preparing', progress: { done: 2000, failed: 0 } })
    expect(states.at(-1)!.workspaces[0]).toMatchObject({ state: 'failed', error: { reason: 'host-error' } })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('where a project stands', () => {
  it('is unknown for a root no session was built for, also one a call waited on', async () => {
    const { service, answers } = rig()
    await service.load()
    expect(service.standing(ROOT)).toBe('unknown')
    answers.push(done())
    await service.whenReady(ROOT)
    expect(service.standing(ROOT)).toBe('unknown')
  })

  it('goes from preparing to ready, and to failed when the host refuses', async () => {
    const { service, gates, answers } = rig()
    await service.load()
    service.projectOpened(ROOT)
    expect(service.standing(ROOT)).toBe('preparing')
    await settle()
    gates[0]!.resolve(done())
    await settle()
    expect(service.standing(ROOT)).toBe('ready')

    const other = 'D:\\'
    answers.push(done({ ready: false, reason: 'too-wide' }))
    service.projectOpened(other)
    await settle()
    expect(service.standing(other)).toBe('failed')
  })

  it('is pending for a project opened while nothing prepares it', async () => {
    const { service } = rig({ enabled: false })
    await service.load()
    service.projectOpened(ROOT)
    expect(service.standing(ROOT)).toBe('pending')
  })

  it('matches a root whatever its case and trailing separator', async () => {
    const { service } = rig({ prepared: true })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    expect(service.standing('d:\\WORK\\project\\')).toBe('ready')
  })
})

describe('settledSoon', () => {
  it('waits for a prepare queued behind a revoke as well', async () => {
    const { service, gates } = rig({ prepared: true, delay: () => new Promise<void>(() => {}) })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    service.revoke(ROOT)
    service.prepare(ROOT)
    let settled = false
    void service.settledSoon(ROOT, 1000).then(() => (settled = true))
    gates[0]!.resolve(done())
    await settle()
    expect(settled).toBe(false)
    gates[1]!.resolve(done())
    await settle()
    expect(settled).toBe(true)
  })

  it('settles at once for a root with no operation running', async () => {
    const { service, calls } = rig({ prepared: true })
    await service.load()
    await service.settledSoon(ROOT, 1000)
    service.projectOpened(ROOT)
    await settle()
    await service.settledSoon(ROOT, 1000)
    expect(calls).not.toContain('delay')
  })

  it('waits for a preparation the host refuses outright', async () => {
    const service = new ShellSandboxService({
      host: {
        backend: async () => HOST_BACKEND as never,
        readiness: async () => ({ prepared: false }),
        prepare: async () => done({ ready: false, reason: 'too-wide' }),
        revoke: () => new Promise<never>(() => {}),
        cancelPrepare: async () => {},
      },
      readEnabled: async () => true,
      writeEnabled: async () => {},
    })
    await service.load()
    service.projectOpened(ROOT)
    await service.settledSoon(ROOT, 200)
    expect(service.standing(ROOT)).toBe('failed')
  })

  it('gives up after the time given while a preparation goes on', async () => {
    const { service, calls } = rig()
    await service.load()
    service.projectOpened(ROOT)
    await service.settledSoon(ROOT, 1000)
    expect(calls).toContain('delay')
    expect(service.standing(ROOT)).toBe('preparing')
  })
})

describe('the sessions of a project', () => {
  it('are published with the project, each once', async () => {
    const { service } = rig({ prepared: true })
    await service.load()
    service.projectOpened(ROOT, 'session-a')
    service.projectOpened(ROOT, 'session-a')
    service.projectOpened(ROOT, 'session-b')
    await settle()
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready', sessions: ['session-a', 'session-b'] })
    expect(readShellSandboxState(service.getState())?.workspaces[0]?.sessions).toEqual(['session-a', 'session-b'])
  })

  it('lose a session when its last run-time for the project has ended', async () => {
    const { service, states } = rig({ prepared: true })
    await service.load()
    service.projectOpened(ROOT, 'session-a')
    service.projectOpened(ROOT, 'session-a')
    service.projectOpened(ROOT, 'session-b')
    await settle()
    service.sessionLeft(ROOT, 'session-a')
    expect(workspace(service)?.sessions).toEqual(['session-a', 'session-b'])
    const before = states.length
    service.sessionLeft(ROOT, 'session-a')
    expect(workspace(service)?.sessions).toEqual(['session-b'])
    expect(states.length).toBe(before + 1)
    service.sessionLeft(ROOT, 'session-b')
    expect(workspace(service)).toEqual({ root: ROOT, state: 'ready' })
    // A session that was never named, and a root never shown, change nothing.
    service.sessionLeft(ROOT, 'session-c')
    service.sessionLeft('C:\\elsewhere', 'session-a')
    expect(states.length).toBe(before + 2)
    expect(service.standing(ROOT)).toBe('ready')
  })

  it('publish when a second session opens a project already prepared', async () => {
    const { service, states } = rig({ prepared: true })
    await service.load()
    service.projectOpened(ROOT, 'session-a')
    await settle()
    const before = states.length
    service.projectOpened(ROOT, 'session-b')
    expect(states.length).toBe(before + 1)
    service.projectOpened(ROOT, 'session-b')
    expect(states.length).toBe(before + 1)
  })
})

describe('a declined project across a restart', () => {
  const KEY = 'd:/work/project'
  const prepares = (calls: string[]) => calls.filter(call => call.startsWith('prepare') || call.startsWith('readiness'))

  it('a revoked project stays declined after a restart: opening it prepares nothing', async () => {
    const saved: SavedDeclined = { roots: [], writes: 0 }
    const before = rig({ prepared: true, saved })
    await before.service.load()
    before.service.projectOpened(ROOT)
    await settle()
    before.answers.push(done())
    before.service.revoke(ROOT)
    await settle()
    expect(saved.roots).toEqual([{ root: KEY, by: 'revoke' }])

    const after = rig({ saved })
    await after.service.load()
    after.service.projectOpened(ROOT, 'session-a')
    await settle()
    expect(workspace(after.service)).toEqual({ root: ROOT, state: 'unprepared', revoked: true, sessions: ['session-a'] })
    expect(after.service.standing(ROOT)).toBe('declined')
    expect(await after.service.whenReady(ROOT)).toEqual({ ready: false, reason: 'declined' })
    expect(prepares(after.calls)).toEqual([])
  })

  it('a project whose preparation the person cancelled stays declined after a restart, shown as before', async () => {
    const saved: SavedDeclined = { roots: [], writes: 0 }
    const before = rig({ saved })
    await before.service.load()
    before.service.projectOpened(ROOT)
    await settle()
    await before.service.cancelPrepare(ROOT)
    before.gates[0]!.resolve(done({ ready: false, reason: 'cancelled' }))
    await settle()
    const shown = workspace(before.service)
    expect(saved.roots).toEqual([{ root: KEY, by: 'cancel' }])

    const after = rig({ saved })
    await after.service.load()
    after.service.projectOpened(ROOT)
    await settle()
    expect(workspace(after.service)).toEqual(shown)
    expect(after.service.standing(ROOT)).toBe('declined')
    expect(prepares(after.calls)).toEqual([])
  })

  it('a Prepare after the restart that makes it ready takes it off the list; the next start prepares it on open', async () => {
    const saved: SavedDeclined = { roots: [{ root: KEY, by: 'revoke' }], writes: 0 }
    const after = rig({ saved })
    await after.service.load()
    after.service.projectOpened(ROOT)
    await settle()
    after.service.prepare(ROOT)
    await settle()
    expect(saved.roots).toEqual([{ root: KEY, by: 'revoke' }])
    after.gates[0]!.resolve(done())
    await settle()
    expect(after.service.standing(ROOT)).toBe('ready')
    expect(saved.roots).toEqual([])

    const next = rig({ saved })
    await next.service.load()
    next.service.projectOpened(ROOT)
    await settle()
    expect(prepares(next.calls)).toEqual([`readiness ${ROOT}`, `prepare ${ROOT}`])
  })

  it('a Prepare that fails leaves it on the list', async () => {
    const saved: SavedDeclined = { roots: [{ root: KEY, by: 'cancel' }], writes: 0 }
    const after = rig({ saved })
    await after.service.load()
    after.service.projectOpened(ROOT)
    after.answers.push(done({ ready: false, reason: 'too-wide' }))
    after.service.prepare(ROOT)
    await settle()
    expect(workspace(after.service)?.state).toBe('failed')
    expect(saved.roots).toEqual([{ root: KEY, by: 'cancel' }])
    expect(saved.writes).toBe(0)
  })

  it('a call on a declined root a restart has not opened yet is refused, not prepared', async () => {
    const saved: SavedDeclined = { roots: [{ root: KEY, by: 'revoke' }], writes: 0 }
    const after = rig({ saved })
    await after.service.load()
    expect(await after.service.whenReady('d:/work/project/')).toEqual({ ready: false, reason: 'declined' })
    expect(prepares(after.calls)).toEqual([])
  })

  it('a project opened before the list is read is not prepared once it is', async () => {
    const saved: SavedDeclined = { roots: [{ root: KEY, by: 'revoke' }], writes: 0 }
    const after = rig({ saved })
    after.service.projectOpened(ROOT)
    await after.service.load()
    await settle()
    expect(after.service.standing(ROOT)).toBe('declined')
    expect(prepares(after.calls)).toEqual([])
  })

  it('writes nothing while the list cannot be read, and keeps the saved roots once it can', async () => {
    const saved: SavedDeclined = { roots: [{ root: 'd:/other', by: 'cancel' }], writes: 0, failRead: true }
    const { service, answers } = rig({ prepared: true, saved })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    answers.push(done())
    service.revoke(ROOT)
    await settle()
    expect(saved.writes).toBe(0)
    saved.failRead = false
    await service.load()
    await settle()
    expect(saved.roots).toEqual([
      { root: 'd:/other', by: 'cancel' },
      { root: KEY, by: 'revoke' },
    ])
  })

  it('prepares nothing on open while the list cannot be read; a later setting read takes it and prepares what is not declined', async () => {
    const saved: SavedDeclined = { roots: [{ root: 'd:/other', by: 'revoke' }], writes: 0, failRead: true }
    const { service, calls } = rig({ saved })
    await service.load()
    service.projectOpened(ROOT)
    service.projectOpened('D:\\other')
    await settle()
    expect(prepares(calls)).toEqual([])
    saved.failRead = false
    await service.refreshSetting()
    await settle()
    expect(prepares(calls)).toEqual([`readiness ${ROOT}`, `prepare ${ROOT}`])
    expect(service.standing('D:\\other')).toBe('declined')
  })

  it('a write that fails is made again at the next publication', async () => {
    const saved: SavedDeclined = { roots: [], writes: 0, failWrite: true }
    const { service, answers } = rig({ prepared: true, saved })
    await service.load()
    service.projectOpened(ROOT)
    await settle()
    answers.push(done())
    service.revoke(ROOT)
    await settle()
    expect(saved.writes).toBe(0)
    saved.failWrite = false
    service.projectOpened(ROOT, 'session-b')
    await settle()
    expect(saved.roots).toEqual([{ root: KEY, by: 'revoke' }])
  })
})

describe('the declined roots in the user settings file', () => {
  const HOME = '/home/test'
  const path = `${HOME}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`
  const memoryFs = (initial?: unknown) => {
    const files = new Map<string, string>(initial ? [[path, JSON.stringify(initial)]] : [])
    const fs = {
      readFile: vi.fn(async (at: string) => {
        const content = files.get(at)
        if (content === undefined) throw Object.assign(new Error(`ENOENT: ${at}`), { code: 'ENOENT' })
        return content
      }),
      writeFile: vi.fn(async (at: string, data: string) => {
        files.set(at, data)
      }),
      mkdir: vi.fn(async () => {}),
    } as unknown as RuntimeFs
    return { fs, file: () => JSON.parse(files.get(path) ?? 'null') as Record<string, unknown> | null }
  }

  beforeEach(() => wipeSettingsMemos())

  it('keeps entries with a root and a known way, once per root', () => {
    expect(
      normalizeSettings({
        shellSandbox: {
          declined: [
            { root: 'd:/a', by: 'revoke' },
            { root: 'd:/a', by: 'cancel' },
            { root: 'd:/b', by: 'other' },
            { root: '', by: 'cancel' },
            'd:/c',
            { root: 'd:/d', by: 'cancel' },
          ],
        },
      } as never).shellSandbox,
    ).toEqual({
      declined: [
        { root: 'd:/a', by: 'revoke' },
        { root: 'd:/d', by: 'cancel' },
      ],
    })
  })

  it('is written beside the other fields of the section and read back', async () => {
    const { fs, file } = memoryFs({ version: 1, shellSandbox: { enabled: true, shape: 'fence' } })
    await writeShellSandboxDeclined(HOME, fs, [{ root: 'd:/work/project', by: 'revoke' }])
    expect(file()?.shellSandbox).toEqual({ enabled: true, shape: 'fence', declined: [{ root: 'd:/work/project', by: 'revoke' }] })
    wipeSettingsMemos()
    expect(await readShellSandboxDeclined(HOME, fs)).toEqual([{ root: 'd:/work/project', by: 'revoke' }])
    await writeShellSandboxDeclined(HOME, fs, [])
    expect(file()?.shellSandbox).toEqual({ enabled: true, shape: 'fence' })
  })

  it('cannot be read from a file that exists but does not parse', async () => {
    const { fs } = memoryFs()
    await fs.writeFile(path, '{"version": 1, "shellSandbox":', { encoding: 'utf-8' } as never)
    await expect(readShellSandboxDeclined(HOME, fs)).rejects.toThrow()
  })

  it('is empty with no file, and an empty list writes no section', async () => {
    const { fs, file } = memoryFs()
    expect(await readShellSandboxDeclined(HOME, fs)).toEqual([])
    await writeShellSandboxDeclined(HOME, fs, [])
    expect(file()?.shellSandbox).toBeUndefined()
  })
})
