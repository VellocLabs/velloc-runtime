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

describe('SessionSummaryRepository.isListComplete', () => {
  const preloaded = async (storage: object) => {
    const told = vi.fn()
    const repo = new SessionSummaryRepository({ getStorage: () => storage } as never, {
      tracer: { span: () => ({ end: () => {}, traceId: '', spanId: '' }) },
      isSessionLive: () => false,
      onPreloadComplete: told,
      notifySessionUpserted: () => {},
    } as never)
    expect(repo.isListComplete(), 'not known while it reads').toBeUndefined()
    await repo.preloadFsSummaries()
    expect(told).toHaveBeenCalledTimes(1)
    return repo.isListComplete()
  }

  it('is true once every stored session was read', async () => {
    expect(await preloaded({ listSessions: async () => [], loadSessionSummariesBatch: async () => new Map() })).toBe(true)
  })

  it('is false when the sessions could not be read', async () => {
    const failing = async () => { throw new Error('no disk') }
    expect(await preloaded({ listSessions: async () => ['a'], loadSessionSummariesBatch: failing })).toBe(false)
    expect(await preloaded({ listSessions: failing })).toBe(false)
  })
})
