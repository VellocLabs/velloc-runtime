import { describe, expect, it, vi } from 'vitest'
import { SessionSummaryRepository } from '../browser/worker/SessionSummaryRepository'

function makeRepo() {
  let storage: { listSessions: ReturnType<typeof vi.fn> } = {
    listSessions: vi.fn(async () => ['a']),
  }
  const coordinator = { getStorage: () => storage }
  const repo = new SessionSummaryRepository(
    coordinator as never,
    {
      tracer: undefined,
      onPreloadComplete: () => {},
      notifySessionUpserted: () => {},
    } as never,
  )
  return {
    repo,
    current: () => storage,
    rebuild: () => {
      storage = { listSessions: vi.fn(async () => ['a']) }
      return storage
    },
  }
}

describe('SessionSummaryRepository.ensureSessionRouting', () => {
  it('scans once per storage instance', async () => {
    const { repo, current } = makeRepo()
    await repo.ensureSessionRouting()
    await repo.ensureSessionRouting()
    expect(current().listSessions).toHaveBeenCalledTimes(1)
  })

  it('scans the rebuilt storage again after a rebuild', async () => {
    const { repo, current, rebuild } = makeRepo()
    const first = current()
    await repo.ensureSessionRouting()
    const second = rebuild()
    await repo.ensureSessionRouting()
    expect(first.listSessions).toHaveBeenCalledTimes(1)
    expect(second.listSessions).toHaveBeenCalledTimes(1)
  })
})
