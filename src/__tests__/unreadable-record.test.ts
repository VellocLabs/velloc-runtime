/**
 * A record that is there and cannot be read: the session says so, nothing is written into it, and it opens by
 * itself once it can be read. A missing, empty or half-written record is an ordinary new conversation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BridgeFsConversationStorageBackend } from '../browser/storage/BridgeFsSessionStorage'
import { runtimeErrorText } from '../browser/webview/runtimeErrorText'
import { useThreadErrorBanner } from '../browser/webview/useThreadErrorBanner'
import { clientIsInUse } from '../browser/webview/useMultiSessionClients'
import { BrowserRuntimeClient } from '../browser/webview/BrowserRuntimeClient'
import { onInterrupt } from '../browser/worker/agentWorkerInterrupt'
import { AgentTurnExecutor } from '../browser/worker/AgentTurnExecutor'
import { writeThroughStore } from '../browser/worker/sessionEntry'
import { SessionListMutations } from '../browser/worker/SessionListMutations'
import { AgentRuntimeBoot } from '../browser/worker/AgentRuntimeBoot'
import { SharedWorkerSessionManager } from '../browser/worker/SharedWorkerSessionManager'
import { SessionInitOrchestrator } from '../browser/worker/SessionInitOrchestrator'
import { snapshotTakesNoTurn } from '../utils/sessionNeedsAnswer'
import { AgentTurnController, type QueuedTurn } from '../browser/worker/AgentTurnController'
import { applyDiskOnlyRename } from '../sessions/diskOnlySessionMeta'
import { BrowserConversationStore } from '../sessions/sessionStore'
import { isDamagedRecord, isRecordUnreadableError, whenRecordReadable } from '../sessions/unreadableRecord'

const LINE = JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 's', message: { role: 'user', content: 'first' } }) + '\n'
const JUNK = '\u0001\u0002 no\nmore \u0003\n'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** A backend over one file: `read` is its text, or the failure of reading it. */
function makeBackend(read: () => string) {
  const appended: string[] = []
  let reads = 0
  const backend = new BridgeFsConversationStorageBackend({
    basePath: '/p',
    transport: {
      request: async ({ route, payload }: { route: { action: string }; payload: { path: string; data?: Uint8Array } }) => {
        if (route.action === 'appendFile') appended.push(new TextDecoder().decode(payload.data))
        if (route.action !== 'readFile') return { ok: true, result: undefined }
        if (!payload.path.endsWith('transcript.jsonl')) throw new Error('ENOENT: no such file or directory')
        reads++
        return { ok: true, result: new TextEncoder().encode(read()) }
      },
    } as never,
  })
  return { backend, appended, reads: () => reads }
}

async function settle<T>(work: Promise<T>): Promise<{ value?: T; error?: unknown }> {
  const result = work.then(value => ({ value }), (error: unknown) => ({ error }))
  await vi.runAllTimersAsync()
  return result
}

describe('a stored record', () => {
  it('is unreadable when it is there and cannot be opened or holds no JSON', async () => {
    for (const read of [() => { throw new Error('Failed to read file (access denied)') }, () => JUNK, () => '\0\0\0\0']) {
      const { backend } = makeBackend(read)
      expect(isRecordUnreadableError((await settle(backend.load('s'))).error)).toBe(true)
    }
  })

  it('is an empty conversation when it is missing, empty, or a first write cut off', async () => {
    for (const read of [() => { throw new Error('ENOENT: no such file or directory') }, () => '', '\n', '{"type":"us', '{"type":"us{"type":"user"}\n']) {
      const { backend, appended } = makeBackend(typeof read === 'string' ? () => read : read)
      expect(await settle(backend.load('s'))).toEqual({ value: null })
      await settle(backend.append('s', { type: 'user' } as never))
      expect(appended).toHaveLength(1)
    }
  })

  it('that is busy for a moment is read again before it counts as unreadable', async () => {
    let busy = 2
    const { backend, reads } = makeBackend(() => { if (busy-- > 0) throw new Error('Failed to read file (in use)'); return LINE })
    expect((await settle(backend.load('s'))).value).toHaveLength(1)
    expect(reads()).toBe(3)
  })

  it('with one good line is not damaged', () => {
    expect(isDamagedRecord(JUNK + LINE)).toBe(false)
    expect(isDamagedRecord('no\n7\nnull\n')).toBe(true)
  })
})

describe('the store of an unreadable record', () => {
  it('opens empty, writes no row or title into it, and knows when it can be read', async () => {
    let text = JUNK
    const { backend, appended } = makeBackend(() => text)
    const store = new BrowserConversationStore({
      sessionId: 's', restoredSessionId: true, storageBackend: backend,
      runtimeConfig: { now: () => 1, createTimestamp: () => '2027-01-01T00:00:00.000Z', getEnv: () => undefined } as never,
    })
    expect((await settle(store.getRecordedMessages() as Promise<unknown>)).value).toEqual([])
    expect(store.isRecordUnreadable()).toBe(true)
    const row = { type: 'user', uuid: 'n', message: { role: 'user', content: 'new' } }
    expect(isRecordUnreadableError((await settle(store.saveTranscriptRows([row] as never))).error)).toBe(true)
    await settle(store.storeUserTitle('a name'))
    await settle(store.storeAutoTitle('another'))
    expect((await settle(store.canReadRecord())).value).toBe(false)
    text = ''
    expect((await settle(store.canReadRecord())).value).toBe(false)
    text = JUNK
    expect((await settle(store.canReadRecord())).value).toBe(false)
    text = ''
    expect((await settle(store.canReadRecord())).value).toBe(false)
    expect((await settle(store.canReadRecord())).value).toBe(true)
    text = LINE
    expect((await settle(store.canReadRecord())).value).toBe(true)
    // What it holds is not the record's: it still writes nothing.
    expect((await settle(store.saveTranscriptRows([row] as never))).error).toBeDefined()
    expect(appended).toEqual([])
  })

  it('of an open conversation goes on saving when a later read fails', async () => {
    let text: string | null = LINE
    const { backend, appended } = makeBackend(() => { if (text === null) throw new Error('Failed to read file (in use)'); return text })
    const store = new BrowserConversationStore({
      sessionId: 's', storageBackend: backend,
      runtimeConfig: { now: () => 1, createTimestamp: () => '2027-01-01T00:00:00.000Z', getEnv: () => undefined } as never,
    })
    await settle(store.getRecordedMessages() as Promise<unknown>)
    text = null
    expect((await settle(store.canReadRecord())).value).toBe(false)
    await settle(store.saveTranscriptRows([{ type: 'user', uuid: 'n', message: { role: 'user', content: 'new' } }] as never))
    expect(store.isRecordUnreadable()).toBe(false)
    expect(appended).toHaveLength(1)
  })

  it('keeps a new name of a session that is not open out of the record', async () => {
    const { backend, appended } = makeBackend(() => JUNK)
    const written: unknown[] = []
    const renamed = applyDiskOnlyRename({
      append: backend.append.bind(backend), load: backend.load.bind(backend),
      readSessionMeta: async () => ({ sessionId: 's', updatedAt: 1, metadata: {} }) as never,
      writeSessionMeta: async (_id, meta) => void written.push(meta),
    }, 's', 'a name', 2)
    expect((await settle(renamed)).value).toBe(true)
    expect(written).toMatchObject([{ customTitle: 'a name' }])
    expect(appended).toEqual([])
  })
})

describe('turns of a session with an unreadable record', () => {
  it('that a person or a caller waits for are let through to be refused; the others wait for the record', () => {
    let unreadable = true
    const ran: QueuedTurn[] = []
    const turns = new AgentTurnController({
      onStateChanged: () => {}, onPendingMessageChanged: () => {}, onPendingMessageCleared: () => {},
      onTurnReady: turn => void ran.push(turn),
      isRecordUnreadable: () => unreadable,
    })
    const message = (prompt: string) => ({ type: 'worker.submitMessage', payload: { prompt } }) as never
    turns.enqueueExternalTurn(message('mail'), 'mailbox')
    expect(ran).toHaveLength(0)
    turns.submitUserMessage(message('typed'))
    expect(ran.map(turn => turn.source)).toEqual(['user'])
    expect(turns.keepForRecord(ran[0]!)).toBe(false)
    turns.markStreamEnd()
    turns.markExecutionFinished()
    expect(ran).toHaveLength(1)
    unreadable = false
    turns.pumpSubmits()
    expect(ran.map(turn => turn.source)).toEqual(['user', 'mailbox'])
    expect(turns.keepForRecord(ran[1]!)).toBe(true)
  })

  it('that wait are dropped by Stop, though nothing runs', async () => {
    const turns = new AgentTurnController({
      onStateChanged: () => {}, onPendingMessageChanged: () => {}, onPendingMessageCleared: () => {},
      onTurnReady: () => { throw new Error('ran') }, isRecordUnreadable: () => true,
    })
    turns.enqueueExternalTurn({ type: 'worker.submitMessage', payload: { prompt: 'mail' } } as never, 'mailbox')
    const clear = vi.spyOn(turns, 'clearForInterrupt')
    const worker = { stopsAsked: 0, recordUnreadable: true, turns, waitForInit: async () => {}, emit: () => {}, getSnapshot: () => ({}) }
    await onInterrupt.call(worker as never)
    expect(clear).toHaveBeenCalledTimes(1)
    expect(worker.stopsAsked).toBe(1)
  })

  it('open anew once, when the record can be read and no turn runs', async () => {
    let readable = false
    let busy = true
    const reopen = vi.fn()
    const stop = whenRecordReadable({ canRead: async () => readable, isBusy: () => busy, reopen })
    await vi.advanceTimersByTimeAsync(11_000)
    readable = true
    await vi.advanceTimersByTimeAsync(5_000)
    expect(reopen).not.toHaveBeenCalled()
    busy = false
    await vi.advanceTimersByTimeAsync(20_000)
    expect(reopen).toHaveBeenCalledTimes(1)
    stop()

    const never = vi.fn()
    whenRecordReadable({ canRead: async () => true, isBusy: () => false, reopen: never })()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(never).not.toHaveBeenCalled()
  })
})

describe('a session with an unreadable record', () => {
  const snapshot = { isBusy: false, messageCount: 0, recordUnreadable: true } as never

  it('takes no turn from outside and counts as used', () => {
    expect(snapshotTakesNoTurn(snapshot)).toBe(true)
    expect(snapshotTakesNoTurn({ isBusy: false, messageCount: 0 } as never)).toBe(false)
    expect(clientIsInUse({ snapshot, status: 'ready' } as never)).toBe(true)
  })

  it('is not bound to another folder, which would remove the record', async () => {
    const posted: { payload: { code: string } }[] = []
    const reinitialize = vi.fn()
    const live = { ports: new Set(), worker: { getSnapshot: () => snapshot, isBusy: () => false, reinitialize } }
    const started = (SessionInitOrchestrator.prototype as unknown as {
      startForceReinit(...args: unknown[]): boolean
    }).startForceReinit.call(
      { host: { getEntry: () => live, trace: () => {}, announceSessionStatus: () => {} } },
      { postMessage: (message: never) => posted.push(message) }, 's', {}, undefined, () => {},
    )
    expect(started).toBe(true)
    expect(reinitialize).not.toHaveBeenCalled()
    expect(posted.map(message => message.payload.code)).toEqual(['worker_reinit_not_allowed'])
  })
})

describe('the runtime', () => {
  it('refuses a turn, and gives a typed prompt back with those queued behind it', async () => {
    const emit = vi.fn()
    const emitError = vi.fn()
    const behind = { type: 'worker.submitMessage', payload: { prompt: 'second', promptUuid: 'p2' } }
    const executor = new AgentTurnExecutor({
      recordUnreadable: true, emit, emitError, waitForInit: async () => {},
      get runtime() { throw new Error('the engine was reached') },
      turns: { takeQueuedComposerTurns: () => [behind], isBusy: () => false, setPhase: () => {}, finishStopping: () => {}, endRetry: () => {}, isStopping: () => false },
    } as never)
    const submit = (payload: object, source?: 'user' | 'mailbox') =>
      executor.executeSubmit({ type: 'worker.submitMessage', payload } as never, source)
    expect(await submit({ prompt: 'first', promptUuid: 'p1' })).toMatchObject({ status: 'failed', code: 'record_unreadable' })
    expect(emit).toHaveBeenCalledWith({
      type: 'worker.promptReturned',
      payload: { promptUuid: 'p1', text: 'first', following: [{ promptUuid: 'p2', text: 'second' }] },
    })
    expect(emitError).not.toHaveBeenCalled()
    expect(await submit({ prompt: 'from a mod' })).toMatchObject({ code: 'record_unreadable' })
    expect(emitError).toHaveBeenCalledTimes(1)
    expect(await submit({ prompt: 'mail' }, 'mailbox')).toMatchObject({ code: 'record_unreadable' })
    expect(emitError).toHaveBeenCalledTimes(1)
  })

  it('writes what a rebuild cut short into the store that replaces the old one', async () => {
    const next = { name: 'new' }
    const old = { name: 'old' }
    const entry: Record<string, unknown> = { conversationStore: old }
    entry.worker = { waitForInit: async () => { entry.conversationStore = next } }
    const wrote: unknown[] = []
    await writeThroughStore(entry as never, async store => {
      if ((store as unknown) === old) {
        Object.assign(entry, { isReopening: true, conversationStore: undefined })
        throw new Error('Runtime scope was disposed.')
      }
      wrote.push(store)
    })
    expect(wrote).toEqual([next])
  })
})

describe('building an unreadable session anew', () => {
  /** A boot whose build is `build`; the worker starts out with an unreadable record. */
  function rig(build: () => void) {
    const stages: string[] = []
    const pumpSubmits = vi.fn()
    const worker = {
      recordUnreadable: true, runtime: null as unknown, runtimeScope: null as unknown, generation: 1,
      boundSessionId: 's', latestRuntimeSettings: undefined,
      makePermissionHost: () => ({}), makeModelHost: () => ({}), isBusy: () => false,
      bridgeTransport: { setActiveGeneration: () => {} }, turns: { pumpSubmits }, emit: () => {}, emitError: () => {},
      getSnapshot: () => ({}), host: { noteReopen: (_id: string, stage: string) => stages.push(stage) },
      isCurrentScope: (scope: unknown) => worker.runtimeScope === scope,
      disposeRuntimeScope: async () => { worker.runtimeScope = null },
    }
    const boot = new AgentRuntimeBoot(worker as never)
    const builds = vi.fn(async () => {
      build()
      worker.runtime = { conversationStore: { isRecordUnreadable: () => false, getSessionId: () => 's' } }
    })
    Object.assign(boot, { runInit: builds, disposeDetachedScope: async () => {} })
    return { boot, worker, stages, pumpSubmits, builds }
  }

  it('goes on trying after builds that fail, and then lets what waited go on', async () => {
    let isBroken = true
    const { boot, worker, stages, pumpSubmits, builds } = rig(() => { if (isBroken) throw new Error('bridge down') })
    expect((await boot.reinitialize({ sessionId: 's' } as never)).status).toBe('failed')
    await vi.advanceTimersByTimeAsync(16_000)
    expect(builds).toHaveBeenCalledTimes(4)
    expect(worker.recordUnreadable).toBe(true)
    expect(pumpSubmits).not.toHaveBeenCalled()
    isBroken = false
    await vi.advanceTimersByTimeAsync(61_000)
    expect(worker.recordUnreadable).toBe(false)
    expect(pumpSubmits).toHaveBeenCalledTimes(1)
    expect(stages.slice(-3)).toEqual(['failed', 'building', 'ready'])
  })

  it('stops with the session', async () => {
    const { boot, builds } = rig(() => { throw new Error('gone') })
    const building = boot.reinitialize({ sessionId: 's' } as never)
    boot.dispose()
    await building
    await vi.advanceTimersByTimeAsync(200_000)
    expect(builds).toHaveBeenCalledTimes(1)
  })

  it('keeps a new name for the next store while building, and writes it to disk once that failed', () => {
    const entry: Record<string, unknown> = { conversationStore: {} }
    const flushPendingRename = vi.fn()
    const manager = Object.assign(Object.create(SharedWorkerSessionManager.prototype), {
      sessions: new Map([['s', entry]]), listMutations: { flushPendingRename },
    }) as SharedWorkerSessionManager
    manager.noteReopen('s', 'building')
    expect(entry.conversationStore).toBeUndefined()
    expect(manager.awaitsStoreBind(entry as never)).toBe(true)
    manager.noteReopen('s', 'failed')
    expect(flushPendingRename).toHaveBeenCalledTimes(1)
    expect(manager.awaitsStoreBind(entry as never)).toBe(false)
  })

  it('of two names given while disk fails keeps the newer for the next store', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const entry: Record<string, unknown> = {
      isReopening: false, pendingRename: 'older', pendingPinned: false, worker: { receiveFrame: async () => {} },
    }
    let isDown = true
    const meta = new Map()
    const storage = {
      load: async () => null, append: async () => {},
      readSessionMeta: async () => { if (isDown) throw new Error('down'); return { metadata: {} } },
      writeSessionMeta: async () => {},
    }
    const list = new SessionListMutations({
      sessions: new Map([['s', entry]]), deletingSessions: new Set(), getSessionMeta: () => meta, awaitsStoreBind: () => false, buildSessionInfo: () => undefined, getSubscribersFor: () => [],
      getStorage: () => storage, summaryRepo: { ensureSessionRouting: async () => {}, refreshFsSummary: async () => {} },
    } as never)
    await list.handleSessionRename({} as never, 's', 'newer')
    await list.handleSessionPin({} as never, 's', true)
    expect(entry).toMatchObject({ pendingRename: 'newer', pendingPinned: true })
    isDown = false
    await list.handleSessionRename({} as never, 's', 'newest')
    await list.handleSessionPin({} as never, 's', false)
    expect(entry.pendingRename).toBeUndefined()
    expect(entry.pendingPinned).toBeUndefined()
  })

  it('keeps a write to the session for the new store', async () => {
    const receiveFrame = vi.fn(async () => {})
    const entry: Record<string, unknown> = { isReopening: true }
    entry.worker = { receiveFrame, waitForInit: async () => { entry.conversationStore = {} } }
    const writeSessionMeta = vi.fn()
    await SharedWorkerSessionManager.prototype.patchSessionRecord.call({
      sessions: new Map([['s', entry]]), storage: { readSessionMeta: async () => ({}), writeSessionMeta },
      summaryRepo: { refreshFsSummary: async () => {} },
    } as never, 's', { lineageDetached: true })
    expect(receiveFrame).toHaveBeenCalledTimes(1)
    expect(writeSessionMeta).not.toHaveBeenCalled()
  })
})

describe('the thread', () => {
  async function openClient() {
    let listener: ((message: never) => void) | undefined
    const client = new BrowserRuntimeClient({
      createWorkerTransport: () => ({
        postMessage: async () => {},
        addMessageListener: (next: typeof listener) => { listener = next; return () => {} },
      }) as never,
      hostBridgeTransport: { request: async () => ({}) } as never,
      initPayload: { cwd: '/workspace' },
    })
    void client.start().catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    const say = async (message: unknown) => {
      listener?.(message as never)
      await vi.advanceTimersByTimeAsync(0)
    }
    return { client, say }
  }

  it('drops the error of a failed build once a build is ready, and no other', async () => {
    for (const code of ['worker_init_failed', 'plugin_template_missing', 'other']) {
      const { client, say } = await openClient()
      await say({ type: 'worker.error', payload: { code, message: 'x' } })
      expect(client.getState().lastError?.code).toBe(code)
      await say({ type: 'worker.ready', payload: { sessionId: 's', initialized: true, isBusy: false, messageCount: 0, toolNames: [] } })
      expect(client.getState().lastError?.code).toBe(code === 'other' ? 'other' : undefined)
    }
  })

  it('takes back each prompt it sent, not only the last', async () => {
    const { client, say } = await openClient()
    client.parkedInput.noteComposerSend('p1')
    client.parkedInput.noteComposerSend('p2')
    await say({ type: 'worker.promptReturned', payload: { promptUuid: 'p1', text: 'first' } })
    await say({ type: 'worker.promptReturned', payload: { promptUuid: 'p2', text: 'second' } })
    await say({ type: 'worker.promptReturned', payload: { promptUuid: 'p3', text: 'of another window' } })
    const restored = JSON.stringify(client.getState().injectRestore)
    expect(restored).toContain('first')
    expect(restored).toContain('second')
    expect(restored).not.toContain('another')
  })

  it('takes back a merged run of sends whole, with the file of its first', async () => {
    const { client, say } = await openClient()
    const files = [{ id: 'f' }]
    client.parkedInput.noteComposerSend('p1')
    client.parkedInput.noteAttachmentSend('p1', 'first', { text: 'first', files } as never)
    await say({ type: 'worker.promptReturned', payload: { promptUuid: 'p1', text: 'first\nsecond' } })
    expect(client.getState().injectRestore).toMatchObject({ text: 'first\nsecond', files })
  })

  const t = ((key: string) => key) as never
  it('says it for as long as the snapshot does, and no longer', () => {
    const refused = { code: 'record_unreadable', message: 'no' }
    expect(useThreadErrorBanner({ state: { snapshot: { recordUnreadable: true }, lastError: refused } as never, t }))
      .toMatchObject({ errorMessage: 'thread.recordUnreadable', isErrorLasting: true })
    expect(useThreadErrorBanner({ state: { snapshot: {}, lastError: refused } as never, t }).errorMessage).toBeNull()
    expect(runtimeErrorText({ code: 'other', message: 'x' }, t)?.text).toBe('other: x')
  })
})
