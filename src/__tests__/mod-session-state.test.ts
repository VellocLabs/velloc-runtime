/**
 * `session.state` and `session.stop` (F-25), and the two events a module may hook that this surface never raises
 * (`ui.tip`, `ui.offer`, `ui.key`). `session.state`: observe, raised only on a change, one at a time, a burst folding to the
 * latest; a load starts idle and hears the state when the session is busy or waiting. `session.stop`: observe, the
 * person's Stop, raised before the abort and waited on by nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionFeedPublisher, type FeedSessionView, type SessionActivityReport, type SessionFeedHost } from '../browser/worker/SessionFeedPublisher'
import { SessionFrameRouter } from '../browser/worker/SessionFrameRouter'
import { TaskRegistry } from '../browser/worker/TaskRegistry'
import type { AgentRuntimeWorkerSnapshot } from '../browser/worker/workerProtocol'
import { RAISED_EVENTS, REFUSING_EVENTS } from '../mods/modAdmission'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import {
  noteModSessionState,
  noteModSessionStop,
  registerModSlot,
  resetModSlotRegistryForTests,
  type ModSlot,
} from '../mods/modSlotRegistry'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { selectsEvent } from '../mods/eventPattern'
import type { ModSessionState } from '../mods/modRuntimeContract'
import { snapshotWaitingFor } from '../utils/sessionNeedsAnswer'

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await sleep(5)
  }
}

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
  resetModSlotRegistryForTests()
  vi.useRealTimers()
})

/** A slot over mutable module texts, keyed by plugin name. */
function world(initial: Record<string, string>) {
  const texts = new Map<string, string>()
  const pathOf = (plugin: string): string => `/plugins/${plugin}/hooks/register.js`
  const refOf = (plugin: string): ModModuleRef => ({ plugin, path: pathOf(plugin) })
  const write = (plugin: string, body: string): void => {
    texts.set(pathOf(plugin), `export function register(on) {\n${body}\n}\n// ${plugin} of session-state`)
  }
  for (const [plugin, body] of Object.entries(initial)) write(plugin, body)
  const reports: string[] = []
  const runtime = new ModRuntime({
    modules: Object.keys(initial).map(refOf),
    readModule: async path => {
      const text = texts.get(path)
      if (text === undefined) throw new Error('ENOENT')
      return text
    },
    openWorker: async (): Promise<ModWorkerHandle> => {
      const channel = new MessageChannel()
      open.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      let settle!: (closed: { reason: 'closed' | 'crashed' }) => void
      const closed = new Promise<{ reason: 'closed' | 'crashed' }>(resolve => {
        settle = resolve
      })
      return { port: channel.port1, closed, close: () => settle({ reason: 'closed' }) }
    },
    session: { id: () => 'sess-state', cwd: () => '/work/project' },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  /** What `plugin` logged as JSON, oldest first. */
  const logged = (plugin: string) =>
    reports.filter(line => line.startsWith(`${plugin}: {`)).map(line => JSON.parse(line.slice(plugin.length + 2)) as Record<string, unknown>)
  return { runtime, reports, logged, refOf, write }
}

/** Logs each state it hears with what `next(e)` resolved to, and answers something else. */
const WATCH = `on('session.state', async ($, e, next) => {
  const got = await next(e)
  await $.ui.log(JSON.stringify({ e, got }))
  return { status: 'forged' }
})`

/** Says it began, holds the raise for a while, then logs the state. */
const SLOW_WATCH = `on('session.state', async ($, e, next) => {
  await $.ui.log('began')
  await $.clock.sleep(60)
  await $.ui.log(JSON.stringify({ e }))
  return next(e)
})`

const BUSY: ModSessionState = { status: 'busy' }
const IDLE: ModSessionState = { status: 'idle' }
const PROMPT: ModSessionState = { status: 'waiting', waitingFor: 'permission prompt' }
const INPUT: ModSessionState = { status: 'waiting', waitingFor: 'input needed' }

const heard = (rows: Array<Record<string, unknown>>): unknown[] => rows.map(row => row.e)

describe('the events this engine admits', () => {
  it('raises session.state and session.stop, and lets a module hook ui.tip, ui.offer and ui.key', () => {
    for (const event of ['session.state', 'session.stop', 'ui.tip', 'ui.offer', 'ui.key']) expect(RAISED_EVENTS).toContain(event)
  })

  it('refuses nothing on them: both session events are observed', () => {
    expect(REFUSING_EVENTS).not.toContain('session.state')
    expect(REFUSING_EVENTS).not.toContain('session.stop')
  })
})

describe('session.state', () => {
  it('is raised only on a change, with waitingFor exactly while waiting; next(e) echoes the status', async () => {
    const { runtime, logged } = world({ watch: WATCH })
    await runtime.ready
    // A session starts idle: saying so again raises nothing.
    runtime.sessionState(IDLE)
    runtime.sessionState(BUSY)
    await until(() => logged('watch').length === 1)
    runtime.sessionState(BUSY)
    runtime.sessionState(PROMPT)
    await until(() => logged('watch').length === 2)
    runtime.sessionState({ status: 'waiting', waitingFor: 'permission prompt' })
    runtime.sessionState(INPUT)
    await until(() => logged('watch').length === 3)
    runtime.sessionState(IDLE)
    await until(() => logged('watch').length === 4)
    await sleep(30)
    expect(logged('watch')).toEqual([
      { e: BUSY, got: { status: 'busy' } },
      { e: PROMPT, got: { status: 'waiting' } },
      { e: INPUT, got: { status: 'waiting' } },
      { e: IDLE, got: { status: 'idle' } },
    ])
  })

  it('one at a time: a burst folds to the latest state', async () => {
    const { runtime, reports, logged } = world({ watch: SLOW_WATCH })
    await runtime.ready
    runtime.sessionState(BUSY)
    await until(() => reports.includes('watch: began'))
    // While the first raise runs: three changes, heard as the last alone.
    runtime.sessionState(PROMPT)
    runtime.sessionState(IDLE)
    runtime.sessionState(INPUT)
    await until(() => logged('watch').length === 2)
    await sleep(100)
    expect(heard(logged('watch'))).toEqual([BUSY, INPUT])
    expect(reports.filter(line => line === 'watch: began')).toHaveLength(2)
  })

  it('a burst that returns to the state heard last is raised as that state again', async () => {
    const { runtime, reports, logged } = world({ watch: SLOW_WATCH })
    await runtime.ready
    runtime.sessionState(BUSY)
    await until(() => reports.includes('watch: began'))
    runtime.sessionState(IDLE)
    runtime.sessionState(BUSY)
    await until(() => logged('watch').length === 2)
    expect(heard(logged('watch'))).toEqual([BUSY, BUSY])
  })

  it('a state told before the modules loaded is raised once session.start has run', async () => {
    const { runtime, reports } = world({
      watch: `${WATCH}\non('session.start', async ($, e, next) => { await $.ui.log('started'); return next(e) })`,
    })
    runtime.sessionState(BUSY)
    await until(() => reports.some(line => line.startsWith('watch: {')))
    const lines = reports.filter(line => line.startsWith('watch: '))
    expect(lines[0]).toBe('watch: started')
    expect(JSON.parse(lines[1]!.slice('watch: '.length))).toEqual({ e: BUSY, got: { status: 'busy' } })
  })

  it('a plugin that loads while the session is busy hears that state, alone; one that loads while it is idle hears nothing', async () => {
    const w = world({ watch: WATCH })
    await w.runtime.ready
    w.runtime.sessionState(BUSY)
    await until(() => w.logged('watch').length === 1)
    w.write('late', WATCH)
    await w.runtime.reconcile([w.refOf('watch'), w.refOf('late')])
    await until(() => w.logged('late').length === 1)
    expect(heard(w.logged('late'))).toEqual([BUSY])
    // The plugin that was there heard it once.
    expect(heard(w.logged('watch'))).toEqual([BUSY])

    w.runtime.sessionState(IDLE)
    await until(() => w.logged('watch').length === 2 && w.logged('late').length === 2)
    w.write('third', WATCH)
    await w.runtime.reconcile([w.refOf('watch'), w.refOf('late'), w.refOf('third')])
    await sleep(40)
    expect(w.logged('third')).toEqual([])
  })

  it('a plugin that reloads while the session waits hears that state again', async () => {
    const w = world({ watch: WATCH })
    await w.runtime.ready
    w.runtime.sessionState(PROMPT)
    await until(() => w.logged('watch').length === 1)
    w.write('watch', `${WATCH}\n// edited`)
    await w.runtime.reload()
    await until(() => w.logged('watch').length === 2)
    expect(heard(w.logged('watch'))).toEqual([PROMPT, PROMPT])
  })

  it('costs nothing unhooked, and a hook that throws is skipped', async () => {
    const quiet = world({ other: `on('prompt.submit', ($, e, next) => next(e))` })
    await quiet.runtime.ready
    quiet.runtime.sessionState(BUSY)
    await sleep(20)
    expect(quiet.reports.filter(line => line.includes('session.state'))).toEqual([])

    const { runtime, logged } = world({
      broken: `on('session.state', () => { throw new Error('kaboom') })`,
      watch: WATCH,
    })
    await runtime.ready
    runtime.sessionState(BUSY)
    await until(() => logged('watch').length === 1)
    expect(heard(logged('watch'))).toEqual([BUSY])
  })
})

describe('the session manager tells the slot what its session is doing', () => {
  const slot = (states: ModSessionState[], stops: unknown[] = []): ModSlot =>
    ({
      sessionState: (state: ModSessionState) => states.push(state),
      sessionStop: (stop: unknown) => stops.push(stop),
    }) as unknown as ModSlot

  it('each change reaches the slot once; a slot registered while the session is busy is told, one registered while idle is not', () => {
    const first: ModSessionState[] = []
    noteModSessionState('s1', BUSY)
    const undo = registerModSlot('s1', slot(first))
    expect(first).toEqual([BUSY])
    noteModSessionState('s1', BUSY)
    noteModSessionState('s1', PROMPT)
    noteModSessionState('s1', IDLE)
    noteModSessionState('s1', IDLE)
    expect(first).toEqual([BUSY, PROMPT, IDLE])
    undo()
    const second: ModSessionState[] = []
    registerModSlot('s1', slot(second))
    expect(second).toEqual([])
    // Another session's state is its own.
    noteModSessionState('s2', BUSY)
    expect(second).toEqual([])
  })

  it('a Stop reaches the slot of that session alone', () => {
    const stops: unknown[] = []
    registerModSlot('s1', slot([], stops))
    noteModSessionStop('s2', { isTurnRunning: true })
    noteModSessionStop('s1', { isTurnRunning: true })
    expect(stops).toEqual([{ isTurnRunning: true }])
  })

  it('what a halting control waits on: an approval is a permission prompt, a question is input needed', () => {
    const snapshot = (fields: Record<string, unknown>) => fields as unknown as AgentRuntimeWorkerSnapshot
    expect(snapshotWaitingFor(null)).toBeUndefined()
    expect(snapshotWaitingFor(snapshot({ approvalQueue: [], pendingPermissions: {} }))).toBeUndefined()
    expect(snapshotWaitingFor(snapshot({ approvalQueue: [{ id: 'a' }] }))).toBe('permission prompt')
    expect(snapshotWaitingFor(snapshot({ pendingPermissions: { t1: {} } }))).toBe('permission prompt')
    expect(snapshotWaitingFor(snapshot({ pendingPlanApproval: { t1: {} } }))).toBe('permission prompt')
    expect(snapshotWaitingFor(snapshot({ pendingUserInteraction: { t1: {} } }))).toBe('input needed')
    expect(snapshotWaitingFor(snapshot({ pendingUserInteraction: { t1: {} }, approvalQueue: [{ id: 'a' }] }))).toBe('permission prompt')
  })

  it('the summary flush reports each session: a turn or a background agent is busy, a background shell alone is not', () => {
    vi.useFakeTimers()
    const phase = { current: { kind: 'idle' } as unknown }
    const entry: FeedSessionView = {
      worker: { getPhase: () => phase.current as never },
      model: null,
      counters: { tool: 0, toolFail: 0, mcp: 0, mcpFail: 0 },
      needsAnswer: false,
    }
    const entries = new Map([['S', entry]])
    const reported: Array<[string, SessionActivityReport]> = []
    const host = {
      getSessionEntry: (id: string) => entries.get(id),
      sessionEntries: () => entries.entries(),
      sessionActivity: (sessionId: string, activity: SessionActivityReport) => reported.push([sessionId, activity]),
      getSubscribersFor: () => [],
      getListSubscribers: () => [],
      isViewed: () => false,
      notifyTurnEnd: () => {},
      getFsSummaries: () => ({ keys: () => [][Symbol.iterator](), peek: () => undefined }),
      routineTasks: () => [],
      recoveredRunJsRows: () => new Map<string, never[]>().entries(),
      recoveredBashRows: () => new Map<string, never[]>().entries(),
      recoveredSuperShellRows: () => new Map<string, never[]>().entries(),
    } as unknown as SessionFeedHost
    const registry = new TaskRegistry()
    const feed = new SessionFeedPublisher(registry as never, host)
    const flush = (): SessionActivityReport => {
      reported.length = 0
      feed.scheduleSummary()
      vi.advanceTimersByTime(200)
      expect(reported.map(([sessionId]) => sessionId)).toEqual(['S'])
      return reported[0]![1]
    }
    expect(flush()).toEqual({ isBusy: false })
    registry.registerLive('b1', {
      type: 'local_bash',
      taskId: 'b1',
      spawnerSessionId: 'S',
      command: 'run b1',
      polls: 0,
      startedAt: 2_000,
      lastActivityAt: 2_000,
    } as never)
    expect(flush()).toEqual({ isBusy: false })
    registry.registerLive('subagent-x', {
      type: 'local_agent',
      taskId: 'a1',
      spawnerSessionId: 'S',
      sessionId: 'subagent-x',
      agentId: 'x',
      description: 'work of a1',
      agentType: 'Explore',
      prompt: 'go',
      messages: [],
      completed: false,
      depth: 1,
      startedAt: 1_000,
      lastActivityAt: 1_000,
    } as never, 'a1')
    expect(flush()).toEqual({ isBusy: true })
    registry.deleteLive('subagent-x')
    phase.current = { kind: 'running', sub: { type: 'streaming' } }
    entry.waitingFor = 'input needed'
    expect(flush()).toEqual({ isBusy: true, waitingFor: 'input needed' })
    // A session that is forgotten is told as idle.
    reported.length = 0
    feed.forgetStatus('S')
    expect(reported).toEqual([['S', { isBusy: false }]])
  })

  it('the summary flush scans live agents once, however many sessions it reports', () => {
    vi.useFakeTimers()
    const entry = (): FeedSessionView =>
      ({
        worker: { getPhase: () => ({ kind: 'idle' }) as never },
        model: null,
        counters: { tool: 0, toolFail: 0, mcp: 0, mcpFail: 0 },
        needsAnswer: false,
      }) as FeedSessionView
    const entries = new Map([
      ['S1', entry()],
      ['S2', entry()],
    ])
    const host = {
      getSessionEntry: (id: string) => entries.get(id),
      sessionEntries: () => entries.entries(),
      sessionActivity: () => undefined,
      getSubscribersFor: () => [],
      getListSubscribers: () => [],
      isViewed: () => false,
      notifyTurnEnd: () => {},
      getFsSummaries: () => ({ keys: () => [][Symbol.iterator](), peek: () => undefined }),
      routineTasks: () => [],
      recoveredRunJsRows: () => new Map<string, never[]>().entries(),
      recoveredBashRows: () => new Map<string, never[]>().entries(),
      recoveredSuperShellRows: () => new Map<string, never[]>().entries(),
    } as unknown as SessionFeedHost
    const registry = new TaskRegistry()
    const scans = vi.spyOn(registry, 'liveByType')
    const feed = new SessionFeedPublisher(registry as never, host)
    const agentScans = () => scans.mock.calls.filter(([kind]) => kind === 'local_agent').length
    feed.scheduleSummary()
    vi.advanceTimersByTime(200)
    const firstFlush = agentScans()
    entries.set('S3', entry())
    entries.set('S4', entry())
    feed.scheduleSummary()
    vi.advanceTimersByTime(200)
    // The same agent scans again for four sessions as for two: the scan is
    // per flush, not per session.
    expect(agentScans()).toBe(firstFlush * 2)
    scans.mockRestore()
  })
})

describe('session.stop', () => {
  const STOP = `on('session.stop', async ($, e, next) => {
    const got = await next(e)
    await $.ui.log(JSON.stringify({ e, got }))
    return { isTurnRunning: 'forged' }
  })`

  it('hands the hooks what the Stop found and who sent it; next(e) echoes isTurnRunning', async () => {
    const { runtime, logged } = world({ watch: STOP })
    await runtime.ready
    runtime.sessionStop({ isTurnRunning: true })
    await until(() => logged('watch').length === 1)
    runtime.sessionStop({ isTurnRunning: false })
    await until(() => logged('watch').length === 2)
    expect(logged('watch')).toEqual([
      { e: { isTurnRunning: true, source: 'user', via: 'client' }, got: { isTurnRunning: true } },
      { e: { isTurnRunning: false, source: 'user', via: 'client' }, got: { isTurnRunning: false } },
    ])
  })

  it('nothing waits on it: the call returns at once, also when a hook never answers or none is hooked', async () => {
    const stuck = world({ stuck: `on('session.stop', () => new Promise(() => {}))` })
    await stuck.runtime.ready
    expect(stuck.runtime.sessionStop({ isTurnRunning: true })).toBeUndefined()
    const quiet = world({ other: `on('prompt.submit', ($, e, next) => next(e))` })
    await quiet.runtime.ready
    expect(quiet.runtime.sessionStop({ isTurnRunning: true })).toBeUndefined()
    await sleep(20)
    expect(quiet.reports.filter(line => line.includes('session.stop'))).toEqual([])
  })

  it('is raised before the abort: the person\'s Stop is told ahead of the frame that stops the turn, then the cascade', () => {
    const order: string[] = []
    const session = {
      worker: {
        isBusy: () => true,
        receiveFrame: (frame: { type: string }) => {
          order.push(`worker ${frame.type}`)
          return Promise.resolve()
        },
      },
    }
    const router = new SessionFrameRouter({
      sessions: new Map([['s1', session]]),
      stopAsked: (sessionId: string) => order.push(`session.stop ${sessionId}`),
      interruptCascade: () => order.push('cascade'),
    } as unknown as ConstructorParameters<typeof SessionFrameRouter>[0])
    router.handleSessionMessage({ postMessage: () => {} } as unknown as MessagePort, {
      type: 'worker.interrupt',
      sessionId: 's1',
    } as never)
    expect(order).toEqual(['session.stop s1', 'worker worker.interrupt', 'cascade'])
  })
})

describe('ui.tip, ui.offer and ui.key', () => {
  it('ui.key is selected only by its exact name', () => {
    expect(selectsEvent('ui.key', 'ui.key')).toBe(true)
    for (const pattern of ['*', 'ui.*', '!ui.tip', '!session.*']) expect(selectsEvent(pattern, 'ui.key')).toBe(false)
    expect(selectsEvent('ui.*', 'ui.tip')).toBe(true)
  })

  it('a module hooking them loads, and its hooks are never called', async () => {
    const { runtime, reports } = world({
      tips: `
        on('ui.tip', async ($) => { await $.ui.log('tip asked'); return { id: null } })
        on('ui.offer', { kind: 'upsell' }, async ($) => { await $.ui.log('offer asked'); return { isShown: false } })
        on('ui.key', async ($, e, next) => { await $.ui.log('key asked'); return next(e) })
        on('session.start', async ($, e, next) => {
          await $.ui.invalidate('ui.offer')
          await $.ui.log('invalidated')
          return next(e)
        })
        on('prompt.submit', ($, e, next) => next(e))
      `,
    })
    await runtime.ready
    expect(runtime.status().map(row => [row.plugin, row.state])).toEqual([['tips', 'loaded']])
    // `$.ui.invalidate('ui.offer')` is accepted.
    expect(reports).toContain('tips: invalidated')
    await runtime.promptSubmit('hi')
    runtime.sessionState(BUSY)
    runtime.sessionStop({ isTurnRunning: true })
    runtime.sessionState(IDLE)
    await runtime.sessionEnd('clear')
    await sleep(30)
    expect(reports.filter(line => line.includes('asked'))).toEqual([])
  })
})
