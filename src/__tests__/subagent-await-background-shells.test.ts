/**
 * A background sub-agent reports every turn to the session that started it at
 * once. A report sent while its own background shells still run is marked
 * interim and names them; each shell result wakes a follow-up turn that
 * reports again. When the run ends, results it never read go to the parent
 * (F-2).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TaskRegistry } from '../browser/worker/TaskRegistry'
import { SubAgentCoordinator } from '../browser/worker/SubAgentCoordinator'
import { TaskDeliveryQueue } from '../browser/worker/TaskDeliveryQueue'
import {
  BackgroundShellCoordinator,
  type BackgroundShellBridge,
} from '../browser/worker/BackgroundShellCoordinator'
import type { BridgeShellPersistentRecord } from '../browser/bridge/browserBridgeProtocol'
import type { NexusTaskDeliveryResult } from '../browser/worker/taskTypes'
import { formatTaskNotifications, taskDeliveryKey } from '../browser/worker/taskProjection'
import { processFs, installProcessFs, type RuntimeFs } from '../utils/fs/runtimeFs'

const PARENT = 'parent-1'

type Turn = { prompt: string; source: string }

/** One queued result as a line: kind, id, status, then for a sub-agent report its number and the shells it says are still running. */
function line(r: NexusTaskDeliveryResult): string {
  const base = `${r.type}:${r.taskId}:${r.status}`
  if (r.type !== 'local_agent' || !r.report) return base
  return `${base}:#${r.report}${r.interim ? `:running=${r.interim.runningShells.join(',')}` : ':final'}`
}

function shellBridge() {
  const records = new Map<string, BridgeShellPersistentRecord>()
  const killed: string[] = []
  const bridge: BackgroundShellBridge = {
    hasTransport: () => true,
    supportsPersistentShells: () => true,
    spawnPersistent: async () => ({ persistentId: 'unused' }),
    listPersistent: async () => ({ ok: true, shells: [...records.values()] }),
    killPersistent: async id => {
      killed.push(id)
      const rec = records.get(id)
      if (rec) records.set(id, { ...rec, running: false, killed: true, exitCode: -1, endedMs: 0 })
      return { found: !!rec, wasRunning: !!rec?.running }
    },
    readLogTail: async () => ({ ok: true, size: 0 }),
  }
  const start = (id: string) =>
    records.set(id, { id, command: `sh -c ${id}`, logPath: `/log/${id}`, startedMs: 0, running: true })
  const exit = (id: string, exitCode = 0) => {
    const rec = records.get(id)!
    records.set(id, { ...rec, running: false, killed: false, timedOut: false, exitCode, endedMs: 0 })
  }
  return { bridge, start, exit, killed }
}

/**
 * The two coordinators joined the way the session manager joins them: shell
 * results queue per owning session, a live sub-agent's queue never flushes on
 * its own, and the shell count reaches the sub-agent coordinator.
 */
function harness(opts: { turnResults?: Array<'completed' | 'failed'> } = {}) {
  const registry = new TaskRegistry()
  const shells = shellBridge()
  const turns: Turn[] = []
  const parentTurns: string[] = []
  const turnResults = [...(opts.turnResults ?? [])]
  let finishTurn: (() => void) | null = null
  let subAgents: SubAgentCoordinator | null = null

  const delivery = new TaskDeliveryQueue<NexusTaskDeliveryResult>({
    turnSink: {
      enqueueDeliveryTurn: (sessionId, prompt) => {
        if (sessionId !== PARENT) return 'parent_gone'
        parentTurns.push(prompt)
        return 'accepted'
      },
    },
    stateReader: {
      isBusy: sessionId => subAgents?.holdsDeliveryFor(sessionId) ?? false,
      needsAnswer: () => false,
    },
    formatBatch: results => results.map(line).join('\n'),
    taskIdOf: taskDeliveryKey,
  })

  const shellCoord = new BackgroundShellCoordinator(registry, shells.bridge, {
    scheduleSummary: () => {},
    deliverResult: (owner, result) => {
      delivery.enqueue(owner, result)
      subAgents?.taskResultQueued(owner)
    },
    dropPendingResult: () => false,
    getOutputPath: (_owner, _task, provided) => provided ?? null,
    evictFinishedOverCap: () => {},
    runningShellsChanged: (owner, running) => subAgents?.runningShellsChanged(owner, running),
  })

  const childFs = { __sentinel: 'child' } as unknown as RuntimeFs
  const ownerFs = { __sentinel: 'owner' } as unknown as RuntimeFs
  const worker = {
    receiveFrame: vi.fn(async () => {}),
    submitAndWait: vi.fn(
      (message: { payload: { prompt: string } }, source: string) =>
        new Promise(resolve => {
          turns.push({ prompt: message.payload.prompt, source })
          installProcessFs(childFs)
          finishTurn = () => {
            finishTurn = null
            const result = turnResults.shift() ?? 'completed'
            resolve(result === 'failed' ? { status: 'failed', code: 'x', message: 'turn failed' } : { status: 'completed' })
          }
        }),
    ),
    getRuntimeGlobals: () => ({ fs: childFs, conversationStore: null, sidechainStore: null }),
  }
  const reaped: string[] = []
  const deliver = (owner: string, result: NexusTaskDeliveryResult) => {
    delivery.enqueue(owner, result)
    subAgents?.taskResultQueued(owner)
  }
  const host: Record<string, unknown> = {
    getInitTemplate: () => ({ sessionId: 'template', cwd: '/w' }) as never,
    getParentModelSelection: () => null,
    getParentSessionBinding: () => null,
    getOwnerGlobals: () => ({ fs: ownerFs, conversationStore: null, sidechainStore: null }),
    prepareWorkerStorage: () => null,
    createWorker: () => ({ worker: worker as never, instanceId: 'inst-1' }),
    registerSessionEntry: () => {},
    getSessionWorker: () => worker as never,
    reapSessionEntry: (id: string) => {
      reaped.push(id)
      delivery.dropParent(id)
    },
    disposeManagedSession: async () => {},
    deliverTaskResult: deliver,
    routeBridgeRequest: () => {},
    scheduleSummary: () => {},
    persistSubAgentTaskFile: () => {},
    getSnapshot: () => null,
    stop: () => {},
    runningShellCount: (id: string) => shellCoord.runningCount(id),
    runningShellTaskIds: (id: string) => shellCoord.runningTaskIds(id),
    handOverTaskResults: (from: string, to: string) => {
      for (const r of delivery.drain(from, () => true)) delivery.enqueue(to, r)
      subAgents?.taskResultQueued(to)
    },
    hasTaskNotifications: (id: string) => delivery.hasPending(id),
    takeTaskNotifications: (id: string) => {
      const taken = delivery.drain(id, () => true)
      return taken.length > 0 ? taken.map(line).join('\n') : null
    },
    stopOwnedShells: (id: string) => shellCoord.stopOwned(id),
    holdShellPolling: (id: string) => shellCoord.holdPolling(id),
  }
  subAgents = new SubAgentCoordinator(
    registry as never,
    new Proxy(host, { get: (target, prop: string) => target[prop] ?? (() => undefined) }) as never,
  )

  const publicTaskId = subAgents.spawn({ spawnerSessionId: PARENT, prompt: 'build it', description: 'builder' })!
  const subAgentId = registry.resolveNative(publicTaskId)
  const shellOf = (id: string) => {
    shells.start(id)
    shellCoord.register({ shellId: id, taskId: `b-${id}`, command: id, spawnerSessionId: subAgentId })
  }
  const endShell = async (id: string, exitCode = 0) => {
    shells.exit(id, exitCode)
    await vi.waitFor(() => {
      shellCoord.kickPoll(id)
      expect(registry.getFinishedByType(id, 'local_bash')).toBeTruthy()
    })
  }
  const endTurn = async () => {
    await vi.waitFor(() => expect(finishTurn).not.toBeNull())
    finishTurn!()
    await new Promise(r => setTimeout(r, 0))
  }
  const live = () => registry.getLiveByType(subAgentId, 'local_agent') as { awaitingShells?: number } | undefined
  const taskId = () => ({ taskId: publicTaskId })
  return {
    deliver, subAgentId, subAgents: subAgents!, shellCoord, shells, turns, parentTurns, reaped, delivery,
    shellOf, endShell, endTurn, live, taskId, ownerFs, childFs,
  }
}

const originalFs = processFs()
afterEach(() => {
  installProcessFs(originalFs)
  vi.useRealTimers()
})

describe('a sub-agent whose turn ends with background shells still running', () => {
  it('reports at once as interim, then reports again after each shell result wakes it', async () => {
    const h = harness()
    const id = h.taskId().taskId
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    h.shellOf('s2')

    await h.endTurn()
    expect(h.parentTurns, 'the first report is not held back').toEqual([
      `local_agent:${id}:success:#1:running=b-s1,b-s2`,
    ])
    expect(h.live()?.awaitingShells).toBe(2)
    expect(h.reaped).toEqual([])
    expect(processFs(), 'the parent runs on its own globals between turns').toBe(h.ownerFs)

    await h.endShell('s2')
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))
    expect(h.turns[1]).toEqual({ prompt: 'local_bash:b-s2:success', source: 'task_delivery' })
    expect(processFs(), 'the follow-up turn runs on the child globals').toBe(h.childFs)
    expect(h.live()?.awaitingShells).toBeUndefined()
    await h.endTurn()
    expect(h.parentTurns[1]).toBe(`local_agent:${id}:success:#2:running=b-s1`)

    await h.endShell('s1', 1)
    await vi.waitFor(() => expect(h.turns).toHaveLength(3))
    expect(h.turns[2]!.prompt).toBe('local_bash:b-s1:error')
    await h.endTurn()
    expect(h.reaped).toEqual([h.subAgentId])
    expect(h.parentTurns).toHaveLength(3)
    expect(h.parentTurns[2]).toBe(`local_agent:${id}:success:#3:final`)
    expect(h.parentTurns.join('\n'), 'no shell result leaks to the parent').not.toContain('local_bash')
    expect(processFs()).toBe(h.ownerFs)
  })

  it('says in the delivered text which shells still run and that another report follows', () => {
    const interim = formatTaskNotifications([{
      type: 'local_agent', taskId: 'a1', agentId: 'x', description: 'builder', status: 'success',
      summary: 'started the build', report: 1, interim: { runningShells: ['b-s1'] },
    }])
    expect(interim).toContain('<status>running</status>')
    expect(interim).toContain('interim')
    expect(interim).toContain('b-s1')
    expect(interim).toContain('another report')
    const final = formatTaskNotifications([{
      type: 'local_agent', taskId: 'a1', agentId: 'x', description: 'builder', status: 'success',
      summary: 'built', report: 2,
    }])
    expect(final).toContain('<status>completed</status>')
    expect(final).toContain('final')
    const single = formatTaskNotifications([{
      type: 'local_agent', taskId: 'a1', agentId: 'x', description: 'builder', status: 'success', summary: 'built',
    }])
    expect(single, 'a run that reports once reads as before').toContain('<summary>builder: built</summary>')
  })

  it('keeps reporting each turn while a shell never ends, without a final report', async () => {
    const h = harness()
    const id = h.taskId().taskId
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('server')
    h.shellOf('build')
    await h.endTurn()
    await h.endShell('build')
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))
    await h.endTurn()
    expect(h.parentTurns).toEqual([
      `local_agent:${id}:success:#1:running=b-server,b-build`,
      `local_agent:${id}:success:#2:running=b-server`,
    ])
    expect(h.live()?.awaitingShells).toBe(1)
    expect(h.reaped).toEqual([])
  })

  it('gets a follow-up turn for a shell that ended after the last tool round, unread', async () => {
    const h = harness()
    const id = h.taskId().taskId
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    await h.endShell('s1')
    expect(h.parentTurns, 'held for the sub-agent, not flushed').toEqual([])
    await h.endTurn()
    expect(h.parentTurns).toEqual([`local_agent:${id}:success:#1:running=`])
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))
    expect(h.turns[1]!.prompt).toBe('local_bash:b-s1:success')
    await h.endTurn()
    expect(h.reaped).toEqual([h.subAgentId])
    expect(h.parentTurns[1]).toBe(`local_agent:${id}:success:#2:final`)
  })

  it('reports once, as before, when the turn already read every result', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    await h.endShell('s1')
    expect(h.delivery.drain(h.subAgentId, () => true)).toHaveLength(1)
    await h.endTurn()
    expect(h.reaped).toEqual([h.subAgentId])
    expect(h.turns).toHaveLength(1)
    expect(h.parentTurns).toEqual([`local_agent:${h.taskId().taskId}:success`])
  })

  it('hands a result it never read to the parent when stopped, and keeps its shell records', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    h.shellOf('s2')
    await h.endShell('s1')
    expect(h.parentTurns, 'queued for the sub-agent while it runs').toEqual([])

    expect(h.subAgents.stopRun(h.subAgentId).status).toBe('stopped')
    expect(h.shells.killed).toEqual(['s2'])
    expect(h.shellCoord.runningCount(h.subAgentId)).toBe(0)
    expect(h.shellCoord.getSnapshot('s2')?.status, 'a stopped shell keeps its record').toBe('stopped')
    expect(h.shellCoord.getSnapshot('s1')?.status).toBe('success')
    expect(h.parentTurns, 'the unread result goes to the parent, the stopped shell reports nothing').toEqual([
      'local_bash:b-s1:success',
    ])
    expect(h.delivery.hasPending(h.subAgentId)).toBe(false)
  })

  it('drops what it never read when torn down with its parent, starting no turn there', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    await h.endShell('s1')
    await h.subAgents.teardown(h.subAgentId)
    expect(h.parentTurns).toEqual([])
    expect(processFs()).toBe(h.ownerFs)
  })

  it('sends no interim report while a waiter holds its result', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    expect(h.subAgents.holdResult(h.subAgentId)).toBe(true)
    h.shellOf('s1')
    await h.endTurn()
    expect(h.parentTurns).toEqual([])
    await h.endShell('s1')
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))
    await h.endTurn()
    expect(h.parentTurns, 'the final result is withheld for the waiter').toEqual([])
    h.subAgents.releaseResult(h.subAgentId, true)
    expect(h.parentTurns).toEqual([])
  })

  it('numbers its reports from the first one the parent receives once a waiter lets go', async () => {
    const h = harness()
    const id = h.taskId().taskId
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.subAgents.holdResult(h.subAgentId)
    h.shellOf('s1')
    h.shellOf('s2')
    await h.endTurn()
    h.subAgents.releaseResult(h.subAgentId, false)
    await h.endShell('s1')
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))
    await h.endTurn()
    expect(h.parentTurns).toEqual([`local_agent:${id}:success:#1:running=b-s2`])
  })

  it('is woken by a result that is not its own shell, while a shell still runs', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('server')
    await h.endTurn()
    expect(h.live()?.awaitingShells).toBe(1)
    h.deliver(h.subAgentId, { type: 'local_plugin', taskId: 'p-1', description: 'lint', plugin: 'x', status: 'success', summary: 'ok' })
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))
    expect(h.turns[1]!.prompt).toBe('local_plugin:p-1:success')
  })

  it('polls its running shells at the normal cadence between turns, and stops after', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    const waiters = () =>
      (h.shellCoord as unknown as { registry: { getLiveByType(id: string, type: string): unknown } }).registry
        .getLiveByType('s1', 'local_bash') as { inlineWaiters?: number } | undefined
    expect(waiters()?.inlineWaiters ?? 0).toBe(0)
    await h.endTurn()
    expect(waiters()?.inlineWaiters).toBe(1)
    await h.endShell('s1')
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))
    await h.endTurn()
    expect(h.reaped).toEqual([h.subAgentId])
  })

  it('stops its shells and reports at once when the turn failed', async () => {
    const h = harness({ turnResults: ['failed'] })
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    await h.endTurn()
    expect(h.shells.killed).toEqual(['s1'])
    expect(h.reaped).toEqual([h.subAgentId])
    expect(h.parentTurns).toEqual([`local_agent:${h.taskId().taskId}:error`])
  })
})

describe('the running background shell count', () => {
  it('counts per owning session and never drops below zero', async () => {
    const shells = shellBridge()
    const changes: Array<[string, number]> = []
    const coord = new BackgroundShellCoordinator(new TaskRegistry(), shells.bridge, {
      scheduleSummary: () => {},
      deliverResult: () => {},
      dropPendingResult: () => false,
      getOutputPath: (_o, _t, provided) => provided ?? null,
      evictFinishedOverCap: () => {},
      runningShellsChanged: (owner, running) => changes.push([owner, running]),
    })
    for (const [id, owner] of [['x1', 'A'], ['x2', 'A'], ['y1', 'B']] as const) {
      shells.start(id)
      coord.register({ shellId: id, command: id, spawnerSessionId: owner })
    }
    coord.register({ shellId: 'x1', command: 'x1', spawnerSessionId: 'A' })
    expect(coord.runningCount('A')).toBe(2)
    expect(coord.runningCount('B')).toBe(1)

    coord.finalizeForTest('x1', 'success', 'done', 0)
    coord.finalizeForTest('x1', 'success', 'done', 0)
    expect(coord.runningCount('A')).toBe(1)

    coord.stopChildren('A')
    expect(coord.runningCount('A')).toBe(0)
    expect(coord.runningCount('B')).toBe(1)
    expect(changes).toEqual([['A', 1], ['A', 2], ['B', 1], ['A', 1], ['A', 0]])
    coord.dispose()
  })
})
