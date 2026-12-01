/**
 * A background sub-agent whose turn ends while background shells it started are
 * still running stays live, waiting on how many are left; once the last one
 * ends it gets one more turn carrying their results, and only then reports to
 * the session that started it (F-2).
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
import { processFs, installProcessFs, type RuntimeFs } from '../utils/fs/runtimeFs'

const PARENT = 'parent-1'

type Turn = { prompt: string; source: string }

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
    formatBatch: results => results.map(r => `${r.type}:${r.taskId}:${r.status}`).join('\n'),
    taskIdOf: r => r.taskId,
  })

  const shellCoord = new BackgroundShellCoordinator(registry, shells.bridge, {
    scheduleSummary: () => {},
    deliverResult: (owner, result) => delivery.enqueue(owner, result),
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
    deliverTaskResult: (owner: string, result: NexusTaskDeliveryResult) => delivery.enqueue(owner, result),
    routeBridgeRequest: () => {},
    scheduleSummary: () => {},
    persistSubAgentTaskFile: () => {},
    getSnapshot: () => null,
    stop: () => {},
    runningShellCount: (id: string) => shellCoord.runningCount(id),
    takeTaskNotifications: (id: string) => {
      const taken = delivery.drain(id, () => true)
      return taken.length > 0 ? taken.map(r => `${r.type}:${r.taskId}:${r.status}`).join('\n') : null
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
    subAgentId, subAgents: subAgents!, shellCoord, shells, turns, parentTurns, reaped, delivery,
    shellOf, endShell, endTurn, live, taskId, ownerFs, childFs,
  }
}

const originalFs = processFs()
afterEach(() => {
  installProcessFs(originalFs)
  vi.useRealTimers()
})

describe('a sub-agent whose turn ends with background shells still running', () => {
  it('stays live, counting down, and reports only after a follow-up turn handles every result', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    h.shellOf('s2')
    h.shellOf('s3')
    expect(h.shellCoord.runningCount(h.subAgentId)).toBe(3)

    await h.endTurn()
    expect(h.live()?.awaitingShells).toBe(3)
    expect(h.reaped).toEqual([])
    expect(h.parentTurns).toEqual([])
    expect(processFs(), 'the parent runs on its own globals while the child waits').toBe(h.ownerFs)

    await h.endShell('s2')
    expect(h.live()?.awaitingShells).toBe(2)
    await h.endShell('s1', 1)
    expect(h.live()?.awaitingShells).toBe(1)
    expect(h.turns).toHaveLength(1)

    await h.endShell('s3')
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))
    expect(h.turns[1]!.source).toBe('task_delivery')
    expect(h.turns[1]!.prompt.split('\n').sort()).toEqual([
      'local_bash:b-s1:error',
      'local_bash:b-s2:success',
      'local_bash:b-s3:success',
    ])
    expect(processFs(), 'the follow-up turn runs on the child globals').toBe(h.childFs)
    expect(h.live()?.awaitingShells).toBeUndefined()
    expect(h.parentTurns, 'no shell result leaks to the parent').toEqual([])

    await h.endTurn()
    expect(h.reaped).toEqual([h.subAgentId])
    expect(h.parentTurns).toEqual([`local_agent:${h.taskId().taskId}:success`])
    expect(processFs()).toBe(h.ownerFs)
  })

  it('waits again when the follow-up turn starts more background shells', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    await h.endTurn()
    await h.endShell('s1')
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))

    h.shellOf('s2')
    await h.endTurn()
    expect(h.live()?.awaitingShells).toBe(1)
    expect(h.parentTurns).toEqual([])

    await h.endShell('s2')
    await vi.waitFor(() => expect(h.turns).toHaveLength(3))
    expect(h.turns[2]!.prompt).toBe('local_bash:b-s2:success')
    await h.endTurn()
    expect(h.parentTurns).toEqual([`local_agent:${h.taskId().taskId}:success`])
  })

  it('gets a follow-up turn for a shell that ended after the last tool round, unread', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    await h.endShell('s1')
    expect(h.parentTurns, 'held for the sub-agent, not flushed').toEqual([])
    await h.endTurn()
    await vi.waitFor(() => expect(h.turns).toHaveLength(2))
    expect(h.turns[1]!.prompt).toBe('local_bash:b-s1:success')
    await h.endTurn()
    expect(h.reaped).toEqual([h.subAgentId])
    expect(h.parentTurns).toEqual([`local_agent:${h.taskId().taskId}:success`])
  })

  it('finishes at once, with no extra turn, when the turn already read every result', async () => {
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

  it('stops its shells and reports when stopped while waiting', async () => {
    const h = harness()
    await vi.waitFor(() => expect(h.turns).toHaveLength(1))
    h.shellOf('s1')
    h.shellOf('s2')
    await h.endTurn()
    expect(h.live()?.awaitingShells).toBe(2)

    expect(h.subAgents.stopRun(h.subAgentId).status).toBe('stopped')
    expect(h.shells.killed.sort()).toEqual(['s1', 's2'])
    expect(h.shellCoord.runningCount(h.subAgentId)).toBe(0)
    expect(h.shellCoord.getSnapshot('s1')?.status, 'a stopped shell keeps its record').toBe('stopped')
    await new Promise(r => setTimeout(r, 0))
    expect(h.turns).toHaveLength(1)
    expect(h.parentTurns).toEqual([])
  })

  it('polls its running shells at the normal cadence while it waits, and stops after', async () => {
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
    expect(h.parentTurns).toEqual([`local_agent:${h.taskId().taskId}:success`])
  })

  it('stops its shells instead of waiting when the turn failed', async () => {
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
