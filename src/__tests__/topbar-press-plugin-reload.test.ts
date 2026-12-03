/**
 * A topbar press (F-25): a command the plugin already offers runs at once; a
 * command not loaded yet waits for the plugin refreshes in flight, whoever
 * started them, and is dropped when Stop cuts the turn meanwhile.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { AgentRuntimeWorker } from '../browser/worker/AgentRuntimeWorker'
import { AgentTurnController } from '../browser/worker/AgentTurnController'
import { SessionLedger } from '../engine/sessionLedger'

vi.mock('../browser/runtime/createAgentRuntime', () => ({
  createAgentRuntime: vi.fn(),
  createBrowserRuntime: vi.fn(),
}))
import { createAgentRuntime } from '../browser/runtime/createAgentRuntime'

vi.mock('../browser/worker/SharedWorkerSessionManager', () => ({
  getActiveSessionManager: () => null,
}))

type Command = { name: string; pluginName?: string; source: string }

const HELLO: Command = { name: 'ui-kit:hello', pluginName: 'ui-kit', source: 'plugin' }

function makeRuntime(initial: Command[]) {
  const options = { cwd: '/workspace', settingsHomeDir: '/home', projectRoot: '/workspace', commands: initial }
  const refreshes = new Set<Promise<unknown>>()
  let finish: (commands: Command[]) => void = () => {}
  const refreshPluginSet = vi.fn(() => {
    const refresh = new Promise<boolean>(resolve => {
      finish = commands => {
        options.commands = commands
        resolve(true)
      }
    })
    refreshes.add(refresh)
    void refresh.then(() => refreshes.delete(refresh))
    return refresh
  })
  const runtime = {
    engine: {
      boundSessionId: () => 'test-session',
      getCurrentModel: () => 'test-model',
      getCurrentProviderId: () => 'test-provider',
      getCurrentThinkingTier: () => undefined,
      transcriptRows: () => [],
      setModelSelection: vi.fn(),
      getCurrentPermissionMode: () => 'default',
      setPermissionMode: vi.fn(),
      applyRuntimeSettings: vi.fn(),
      applyRuleChange: vi.fn(),
      addAllowRule: vi.fn(),
      clearPendingPermission: vi.fn(),
      cancelTurn: vi.fn(),
      dispose: vi.fn(async () => {}),
      listModCommands: () => [],
      refreshPluginSet,
      pluginRefreshesSettled: async () => { await Promise.allSettled([...refreshes]) },
      submitTurn: async function* (): AsyncGenerator<unknown, void, unknown> {
        yield { type: 'assistant', message: { content: [] } }
      },
    },
    conversationStore: {
      getSessionMetadata: vi.fn(async () => ({})),
      updateSessionMetadata: vi.fn(async () => ({})),
      saveToolCallDetail: vi.fn(async () => {}),
      loadSessionSummary: vi.fn(async () => null),
    },
    hostBridge: {
      getModelCatalog: vi.fn(async () => null),
      session: { onStop: vi.fn(async () => {}) },
    },
    tools: [],
    options,
    setAppState: vi.fn(),
    getAppState: () => ({}),
    dispose: vi.fn(async () => {}),
  }
  return { runtime, finish: (commands: Command[]) => finish(commands) }
}

async function bootWorker(initial: Command[] = []) {
  const emitted: Array<{ type: string; payload?: unknown }> = []
  const made = makeRuntime(initial)
  vi.mocked(createAgentRuntime).mockResolvedValue(made.runtime as never)
  const worker = new AgentRuntimeWorker({ emit: message => { emitted.push(message as { type: string; payload?: unknown }) } })
  await worker.receiveFrame({
    type: 'worker.init',
    payload: { sessionId: 'test-session', projectRoot: '/workspace', hostMode: 'nexus' },
  } as never)
  return { worker, emitted, finish: made.finish, runtime: made.runtime }
}

/** Starts a plugin reload and waits for the engine's refresh to be in flight. */
async function startReload(booted: Awaited<ReturnType<typeof bootWorker>>) {
  const reload = booted.worker.receiveFrame({ type: 'worker.reloadPlugins' } as never)
  await vi.waitFor(() => expect(booted.runtime.engine.refreshPluginSet).toHaveBeenCalled())
  // Returned in a box so awaiting this helper does not await the reload.
  return {reload}
}

const press = {
  type: 'worker.submitMessage',
  payload: { prompt: '', pluginCommand: { plugin: 'ui-kit', command: 'hello', args: 'there' } },
} as const

const refusals = (emitted: Array<{ type: string; payload?: unknown }>) =>
  emitted.filter(m => m.type === 'worker.error' && (m.payload as { code?: string } | undefined)?.code === 'topbar_command_unknown')

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe('topbar press during a plugin refresh', () => {
  let submitted: Array<{ prompt?: string }>
  let cutListeners: Array<() => void>
  beforeEach(() => {
    submitted = []
    cutListeners = []
    vi.spyOn(AgentTurnController.prototype, 'submitUserMessage').mockImplementation(message => {
      submitted.push((message as { payload: { prompt?: string } }).payload)
    })
    vi.spyOn(AgentTurnController.prototype, 'onTurnCut').mockImplementation(listener => {
      cutListeners.push(listener)
      return () => { cutListeners = cutListeners.filter(l => l !== listener) }
    })
  })
  afterEach(() => vi.restoreAllMocks())

  it('a press that arrives while the refresh brings in the plugin\'s command runs that command', async () => {
    const booted = await bootWorker()
    const { worker, emitted, finish } = booted
    const {reload} = await startReload(booted)
    await worker.receiveFrame(press as never)
    await tick()
    expect(submitted).toEqual([])

    finish([HELLO])
    await reload
    await vi.waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]!.prompt).toBe('/ui-kit:hello there')
    expect(refusals(emitted)).toEqual([])
  })

  it('a press racing a reload frame through a session init still in flight waits for that reload', async () => {
    const { worker, emitted, finish, runtime } = await bootWorker()
    let releaseInit!: () => void
    ;(worker as unknown as { initPromise: Promise<void> }).initPromise = new Promise(resolve => { releaseInit = resolve })
    const reload = worker.receiveFrame({ type: 'worker.reloadPlugins' } as never)
    await worker.receiveFrame(press as never)
    releaseInit()
    await vi.waitFor(() => expect(runtime.engine.refreshPluginSet).toHaveBeenCalled())
    finish([HELLO])
    await reload
    await vi.waitFor(() => expect(submitted).toHaveLength(1))
    expect(refusals(emitted)).toEqual([])
  })

  it('a refresh started by the engine itself, not by a reload frame, is waited for too', async () => {
    const { worker, finish, runtime } = await bootWorker()
    void runtime.engine.refreshPluginSet()
    await worker.receiveFrame(press as never)
    await tick()
    expect(submitted).toEqual([])
    finish([HELLO])
    await vi.waitFor(() => expect(submitted).toHaveLength(1))
  })

  it('a command the plugin already offers runs at once, without waiting for a refresh', async () => {
    const { worker } = await bootWorker([HELLO])
    void worker.receiveFrame({ type: 'worker.reloadPlugins' } as never)
    await worker.receiveFrame(press as never)
    await vi.waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]!.prompt).toBe('/ui-kit:hello there')
  })

  it('a press waiting on a refresh is dropped when Stop cuts the turn meanwhile', async () => {
    const booted = await bootWorker()
    const { worker, emitted, finish } = booted
    const {reload} = await startReload(booted)
    await worker.receiveFrame(press as never)
    await vi.waitFor(() => expect(cutListeners).toHaveLength(1))
    cutListeners[0]!()
    finish([HELLO])
    await reload
    await tick()
    await tick()
    expect(submitted).toEqual([])
    expect(refusals(emitted)).toEqual([])
  })

  it('a command the refreshed plugin set still lacks is refused once the refresh settled', async () => {
    const { worker, emitted, finish, runtime } = await bootWorker()
    const reload = worker.receiveFrame({ type: 'worker.reloadPlugins' } as never)
    await vi.waitFor(() => expect(runtime.engine.refreshPluginSet).toHaveBeenCalled())
    await worker.receiveFrame(press as never)
    finish([{ name: 'other:hello', pluginName: 'other', source: 'plugin' }])
    await reload
    await vi.waitFor(() => expect(refusals(emitted)).toHaveLength(1))
    expect(submitted).toEqual([])
  })
})

describe('SessionLedger plugin refreshes', () => {
  it('pluginRefreshesSettled waits for every refresh in flight and never rejects', async () => {
    let release!: () => void
    let fail!: (error: Error) => void
    const calls: Array<Promise<unknown>> = [
      new Promise(resolve => { release = () => resolve({ commands: [], agents: [], plugins: [] }) }),
      new Promise((_, reject) => { fail = reject }),
    ]
    const ledger = Object.create(SessionLedger.prototype) as SessionLedger
    Object.assign(ledger, {
      pluginRefreshes: new Set(),
      turnEnded: undefined,
      config: { onReloadPlugins: () => calls.shift() },
    })
    const first = ledger.refreshPluginSet(undefined, () => [])
    const second = ledger.refreshPluginSet(undefined, () => []).catch(() => false)
    let settled = false
    const waiting = ledger.pluginRefreshesSettled().then(() => { settled = true })
    await tick()
    expect(settled).toBe(false)
    release()
    await first
    await tick()
    expect(settled).toBe(false)
    fail(new Error('discovery failed'))
    await second
    await waiting
    expect(settled).toBe(true)
  })
})
