/**
 * A session's first turn takes the MCP servers settings.json names at that
 * moment (F-10): an empty top-level session built before the file changed (a
 * launcher hands such a session back) syncs its pool and tools before the turn
 * runs, bounded, and never re-offers a scoped run's tools.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentTurnExecutor, type AgentTurnExecutorHost } from '../browser/worker/AgentTurnExecutor'
import {
  firstTurnSyncsMcpSettings,
  syncSessionMcpWithSettings,
} from '../browser/runtime/sessionMcpPool'

function hostWith(
  rows: number,
  sync: () => Promise<void>,
  opts: { busy?: boolean; order?: string[] } = {},
): AgentTurnExecutorHost {
  const runtime = {
    engine: { transcriptRows: () => new Array(rows).fill({}) },
    syncMcpServersWithSettings: sync,
  }
  return {
    emit: vi.fn(),
    // Stopping: the turn ends at the stop check that follows the sync step.
    turns: {
      isStopping: () => {
        opts.order?.push('stop-check')
        return true
      },
      isBusy: () => false,
      setPhase: vi.fn(),
      finishStopping: vi.fn(),
      endRetry: vi.fn(),
    } as never,
    runtime: runtime as never,
    runtimeScope: null,
    boundSessionId: 's1',
    scopeModels: { getInitPromise: () => null, getHasEngineSelection: () => true } as never,
    scopePermissions: {} as never,
    scopeRecovery: {} as never,
    scopeTranscript: { emitTurnDiffHistory: vi.fn(async () => {}) } as never,
    executingTurn: opts.busy === true,
    transcriptRewrittenInTurn: false,
    emitError: vi.fn(),
    getSnapshot: vi.fn() as never,
    haltedOnUser: () => false,
    recordUnreadable: false,
    refreshProjectBranch: async () => false,
    waitForInit: async () => {},
  }
}

const submit = { type: 'worker.submitMessage', payload: { prompt: 'second' } } as never

describe('first turn syncs MCP servers with settings.json', () => {
  it('syncs before the first turn of an empty session, ahead of the stop check', async () => {
    const order: string[] = []
    const sync = vi.fn(async () => {
      order.push('sync')
    })
    const host = hostWith(0, sync, { order })
    const result = await new AgentTurnExecutor(host).executeSubmit(submit)
    expect(sync).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['sync', 'stop-check'])
    expect(result.status).toBe('aborted')
    expect(host.executingTurn).toBe(false)
  })

  it('does not sync a session that already has a transcript', async () => {
    const sync = vi.fn(async () => {})
    await new AgentTurnExecutor(hostWith(3, sync)).executeSubmit(submit)
    expect(sync).not.toHaveBeenCalled()
  })

  it('does not sync for a submit refused as busy', async () => {
    const sync = vi.fn(async () => {})
    const result = await new AgentTurnExecutor(hostWith(0, sync, { busy: true })).executeSubmit(submit)
    expect(sync).not.toHaveBeenCalled()
    expect(result).toMatchObject({ status: 'failed', code: 'worker_busy' })
  })
})

describe('which sessions sync on their first turn', () => {
  it('is an unrestricted top-level session only', () => {
    expect(firstTurnSyncsMcpSettings({})).toBe(true)
    expect(firstTurnSyncsMcpSettings({ isSubAgent: true })).toBe(false)
    expect(firstTurnSyncsMcpSettings({ isTeammate: true })).toBe(false)
    expect(firstTurnSyncsMcpSettings({ appAgentRun: 'app' })).toBe(false)
    expect(firstTurnSyncsMcpSettings({ mcpScope: { kind: 'plugin', plugin: 'acme' } })).toBe(false)
    expect(firstTurnSyncsMcpSettings({ mcpScope: { kind: 'none' } })).toBe(true)
    expect(firstTurnSyncsMcpSettings({ mcpScope: { kind: 'all' } })).toBe(true)
  })
})

describe('syncSessionMcpWithSettings', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('offers what connected after a refresh', async () => {
    const order: string[] = []
    const pool = { refreshNativeServers: vi.fn(async () => { order.push('refresh') }) }
    await syncSessionMcpWithSettings({ pool, offer: () => order.push('offer') })
    expect(order).toEqual(['refresh', 'offer'])
  })

  it('stops waiting for a refresh that never settles at the bound', async () => {
    vi.useFakeTimers()
    const offer = vi.fn()
    const pool = { refreshNativeServers: () => new Promise<void>(() => {}) }
    const done = syncSessionMcpWithSettings({ pool, offer, waitMs: 50 })
    await vi.advanceTimersByTimeAsync(49)
    expect(offer).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(offer).toHaveBeenCalledTimes(1)
  })

  it('leaves the offering alone once the runtime scope has ended', async () => {
    const controller = new AbortController()
    const offer = vi.fn()
    const pool = {
      refreshNativeServers: async () => {
        controller.abort()
      },
    }
    await syncSessionMcpWithSettings({ pool, offer, signal: controller.signal })
    expect(offer).not.toHaveBeenCalled()
  })

  it('never rejects when the refresh or the offer throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pool = { refreshNativeServers: async () => { throw new Error('settings unreadable') } }
    await expect(
      syncSessionMcpWithSettings({
        pool,
        offer: () => {
          throw new Error('offer failed')
        },
      }),
    ).resolves.toBeUndefined()
  })
})
