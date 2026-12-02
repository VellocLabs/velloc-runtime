import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentRuntimeWorker } from '../browser/worker/AgentRuntimeWorker'

vi.mock('../browser/runtime/createAgentRuntime', () => ({
  createAgentRuntime: vi.fn(),
  createBrowserRuntime: vi.fn(),
}))
import { createAgentRuntime } from '../browser/runtime/createAgentRuntime'

/**
 * A worker whose session has no model selection, so its first submit waits
 * for the model catalog. The test settles the catalog request itself.
 */
async function workerAwaitingCatalog() {
  const emitted: Array<{ type: string; payload?: unknown }> = []
  const worker = new AgentRuntimeWorker({ emit: message => emitted.push(message as never) })
  const engineSubmit = vi.fn(async function* () {})
  let settleCatalog!: (catalog: unknown) => void
  let failCatalog!: (error: unknown) => void
  const getModelCatalog = vi.fn(
    () =>
      new Promise((resolve, reject) => {
        settleCatalog = resolve
        failCatalog = reject
      }),
  )
  vi.mocked(createAgentRuntime).mockResolvedValueOnce({
    conversationStore: {
      getSessionMetadata: vi.fn(async () => ({})),
      updateSessionMetadata: vi.fn(async () => ({})),
      saveToolCallDetail: vi.fn(async () => {}),
    },
    engine: {
      boundSessionId: () => 'catalog-wait',
      getCurrentModel: () => 'inherit',
      getCurrentProviderId: () => undefined,
      getCurrentThinkingTier: () => undefined,
      transcriptRows: () => [],
      setModelSelection: vi.fn(),
      cancelTurn: vi.fn(),
      submitTurn: engineSubmit,
    },
    hostBridge: { getModelCatalog, session: { onStop: vi.fn(async () => {}) } },
    tools: [],
    options: { cwd: '/workspace' },
  } as never)
  await worker.receiveFrame({
    type: 'worker.init',
    payload: { sessionId: 'catalog-wait', cwd: '/workspace' } as never,
  })
  expect(getModelCatalog).toHaveBeenCalled()
  const submitted = worker.receiveFrame({
    type: 'worker.submitMessage',
    payload: { prompt: 'hello' } as never,
  })
  const waitNotices = () =>
    emitted.filter(
      m =>
        m.type === 'worker.debugLog' &&
        String((m.payload as { message?: string })?.message).includes('waiting for the model catalog'),
    )
  return {
    worker,
    engineSubmit,
    submitted,
    waitNotices,
    settleCatalog: (c: unknown) => settleCatalog(c),
    failCatalog: (e: unknown) => failCatalog(e),
  }
}

const A_LONG_WAIT_MS = 60_000

afterEach(() => {
  vi.useRealTimers()
})

describe('the first submit waits for the model catalog', () => {
  it('no clock sends the turn: a minute later it is still waiting, and says so once', async () => {
    vi.useFakeTimers()
    const { worker, engineSubmit, waitNotices } = await workerAwaitingCatalog()

    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)

    expect(engineSubmit).not.toHaveBeenCalled()
    expect(waitNotices()).toHaveLength(1)
    expect(worker.getSnapshot().isBusy).toBe(true)
  })

  it('a catalog that arrives a minute late lets the turn go, as a prompt one does', async () => {
    vi.useFakeTimers()
    const { engineSubmit, submitted, settleCatalog } = await workerAwaitingCatalog()

    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    settleCatalog(null)
    await vi.advanceTimersByTimeAsync(0)
    await submitted

    await vi.waitFor(() => expect(engineSubmit).toHaveBeenCalledTimes(1))
  })

  it('a catalog request that fails late lets the turn go on the selection it has', async () => {
    vi.useFakeTimers()
    const { engineSubmit, submitted, failCatalog } = await workerAwaitingCatalog()

    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    failCatalog(new Error('transport_disposed'))
    await vi.advanceTimersByTimeAsync(0)
    await submitted

    await vi.waitFor(() => expect(engineSubmit).toHaveBeenCalledTimes(1))
  })

  it('a model applied during the wait lets the turn go without the catalog', async () => {
    vi.useFakeTimers()
    const { worker, engineSubmit } = await workerAwaitingCatalog()

    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    expect(engineSubmit).not.toHaveBeenCalled()
    await worker.receiveFrame({
      type: 'worker.setModelSelection',
      payload: { selection: { providerId: 'provider-a', modelId: 'model-a' } },
    } as never)
    await vi.advanceTimersByTimeAsync(0)

    await vi.waitFor(() => expect(engineSubmit).toHaveBeenCalledTimes(1))
  })

  it('a worker disposed during the wait ends it: a late catalog starts nothing', async () => {
    vi.useFakeTimers()
    const { worker, engineSubmit, settleCatalog } = await workerAwaitingCatalog()

    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    ;(worker as unknown as { turns: { reset(reason?: string): void } }).turns.reset('test_reset')
    await vi.advanceTimersByTimeAsync(0)
    settleCatalog(null)
    await vi.advanceTimersByTimeAsync(0)

    expect(engineSubmit).not.toHaveBeenCalled()
  })

  it('Stop ends the wait: the turn never reaches the engine, and a late catalog does not start it', async () => {
    vi.useFakeTimers()
    const { worker, engineSubmit, submitted, settleCatalog } = await workerAwaitingCatalog()

    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    await worker.receiveFrame({ type: 'worker.interrupt' } as never)
    await vi.advanceTimersByTimeAsync(0)
    await submitted
    await vi.waitFor(() => expect(worker.getSnapshot().isBusy).toBe(false))

    settleCatalog(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(engineSubmit).not.toHaveBeenCalled()
  })
})
