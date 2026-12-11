// TaskControlSurface.handleDrawerTranscript always posts one reply, even when
// a load rejects or never settles.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskRegistry } from '../browser/worker/TaskRegistry'
import { TaskControlSurface, settleDrawerLoad } from '../browser/worker/TaskControlSurface'
import type { NexusFinishedTaskRecord, NexusTaskState } from '../browser/worker/taskTypes'

function surfaceWithStorage(load: () => Promise<unknown>, hostExtra: Record<string, unknown> = {}) {
  const registry = new TaskRegistry<NexusTaskState, NexusFinishedTaskRecord>()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const stub = {} as any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const routines = { get: () => undefined, has: () => false } as any
  return new TaskControlSurface(registry, stub, stub, stub, routines, stub, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getStorage: () => ({ load }) as any,
    dropSessionRouting: () => {},
    scheduleSummary: () => {},
    ...hostExtra,
  })
}

const message = { type: 'task.transcript', sessionId: 'sess-1', requestId: 'req-1' } as const

describe('drawer transcript reply', () => {
  afterEach(() => vi.useRealTimers())

  // `loadInfoWithOutput` has no catch of its own on this path, so a throw
  // there rejects the info half of the reply.
  it('replies when the info load rejects', async () => {
    const load = vi.fn(async () => null)
    const surface = surfaceWithStorage(load, {
      loadRecoveredShell: () => {
        throw new Error('boom')
      },
    })
    const port = { postMessage: vi.fn() }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    surface.handleDrawerTranscript(port as any, message as any)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledTimes(1))
    expect(load).toHaveBeenCalledWith('sess-1')
    expect(port.postMessage.mock.calls[0]![0].payload).toMatchObject({
      requestId: 'req-1',
      entries: null,
      info: null,
    })
  })

  it('replies before the client deadline when the storage read never settles', async () => {
    vi.useFakeTimers()
    const surface = surfaceWithStorage(() => new Promise(() => {}))
    const port = { postMessage: vi.fn() }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    surface.handleDrawerTranscript(port as any, message as any)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(port.postMessage).toHaveBeenCalledTimes(1)
    expect(port.postMessage.mock.calls[0]![0].payload.entries).toBeNull()
  })

  it('settleDrawerLoad passes a value through and nulls a rejection', async () => {
    expect(await settleDrawerLoad('info', 's', async () => 7)).toBe(7)
    expect(await settleDrawerLoad('info', 's', async () => { throw new Error('x') })).toBeNull()
  })
})
