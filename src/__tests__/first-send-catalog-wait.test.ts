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
async function workerAwaitingCatalog(
  payload: Record<string, unknown> = { prompt: 'hello' },
  options: { runtime?: Record<string, unknown>; from?: 'composer' | 'mailbox' } = {},
) {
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
    ...options.runtime,
  } as never)
  await worker.receiveFrame({
    type: 'worker.init',
    payload: { sessionId: 'catalog-wait', cwd: '/workspace' } as never,
  })
  expect(getModelCatalog).toHaveBeenCalled()
  const submit = { type: 'worker.submitMessage', payload } as never
  const submitted =
    options.from === 'mailbox' ? Promise.resolve(worker.enqueueSubmit(submit, 1)) : worker.receiveFrame(submit)
  const returned = () => emitted.filter(m => m.type === 'worker.promptReturned').map(m => m.payload)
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
    returned,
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
    const { worker, engineSubmit, settleCatalog, returned } = await workerAwaitingCatalog({
      prompt: 'hello',
      promptUuid: 'send-0',
    })

    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    ;(worker as unknown as { turns: { reset(reason?: string): void } }).turns.reset('test_reset')
    await vi.advanceTimersByTimeAsync(0)
    settleCatalog(null)
    await vi.advanceTimersByTimeAsync(0)

    expect(engineSubmit).not.toHaveBeenCalled()
    expect(returned()).toEqual([])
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

describe('a prompt stopped before the engine took it', () => {
  async function stopDuringTheWait(payload: Record<string, unknown>, from: 'composer' | 'mailbox' = 'composer') {
    vi.useFakeTimers()
    const rig = await workerAwaitingCatalog(payload, { from })
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    await rig.worker.receiveFrame({ type: 'worker.interrupt' } as never)
    await vi.advanceTimersByTimeAsync(0)
    await rig.submitted
    return rig
  }

  it('is returned to the page with the id of its send, and never reaches the engine', async () => {
    const { returned, engineSubmit } = await stopDuringTheWait({ prompt: 'hello there', promptUuid: 'send-1' })
    expect(returned()).toEqual([{ promptUuid: 'send-1', text: 'hello there' }])
    expect(engineSubmit).not.toHaveBeenCalled()
  })

  it('returns the display text of a send whose prompt is not text', async () => {
    const { returned } = await stopDuringTheWait({
      prompt: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }],
      displayPrompt: 'screenshot.png',
      promptUuid: 'send-2',
    })
    expect(returned()).toEqual([{ promptUuid: 'send-2', text: 'screenshot.png' }])
  })

  it('a hidden prompt and a routine are not returned', async () => {
    const hidden = await stopDuringTheWait({ prompt: 'internal', promptUuid: 'send-3', isMeta: true })
    expect(hidden.returned()).toEqual([])
    vi.useRealTimers()
    const routine = await stopDuringTheWait({ prompt: 'nightly', promptUuid: 'send-4', routineFireId: 'fire-1' })
    expect(routine.returned()).toEqual([])
  })

  it('is returned when Stop lands after the catalog and before the engine', async () => {
    vi.useFakeTimers()
    let settleSync!: () => void
    const syncMcpServersWithSettings = vi.fn(() => new Promise<void>(resolve => { settleSync = resolve }))
    const rig = await workerAwaitingCatalog(
      { prompt: 'almost sent', promptUuid: 'send-6' },
      { runtime: { syncMcpServersWithSettings } },
    )
    rig.settleCatalog(null)
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(syncMcpServersWithSettings).toHaveBeenCalled())
    expect(rig.returned()).toEqual([])

    await rig.worker.receiveFrame({ type: 'worker.interrupt' } as never)
    settleSync()
    await vi.advanceTimersByTimeAsync(0)
    await rig.submitted
    await vi.waitFor(() => expect(rig.returned()).toEqual([{ promptUuid: 'send-6', text: 'almost sent' }]))
    expect(rig.engineSubmit).not.toHaveBeenCalled()
  })

  it('a turn that is not a composer send is not returned', async () => {
    const withoutSendId = await stopDuringTheWait({ prompt: '/acme:deploy' })
    expect(withoutSendId.waitNotices()).toHaveLength(1)
    expect(withoutSendId.returned()).toEqual([])
    vi.useRealTimers()
    const delivery = await stopDuringTheWait({ prompt: 'a report', promptUuid: 'send-7' }, 'mailbox')
    expect(delivery.waitNotices()).toHaveLength(1)
    await vi.waitFor(() => expect(delivery.worker.getSnapshot().isBusy).toBe(false))
    expect(delivery.returned()).toEqual([])
  })

  it('a prompt the engine took is not returned', async () => {
    vi.useFakeTimers()
    const { returned, engineSubmit, submitted, settleCatalog } = await workerAwaitingCatalog({ prompt: 'hello', promptUuid: 'send-5' })
    settleCatalog(null)
    await vi.advanceTimersByTimeAsync(0)
    await submitted
    await vi.waitFor(() => expect(engineSubmit).toHaveBeenCalledTimes(1))
    expect(returned()).toEqual([])
  })
})

describe('turns queued behind a prompt Stop returns', () => {
  it('come back with it, in the order they were sent, and none of them starts', async () => {
    vi.useFakeTimers()
    let syncCalls = 0
    let settleSync!: () => void
    const syncMcpServersWithSettings = vi.fn(() => {
      syncCalls += 1
      if (syncCalls === 1) return Promise.resolve()
      return new Promise<void>(resolve => { settleSync = resolve })
    })
    const rig = await workerAwaitingCatalog(
      { prompt: 'earlier', promptUuid: 'send-0' },
      { runtime: { syncMcpServersWithSettings } },
    )
    let endFirstTurn!: () => void
    const firstTurnHeld = new Promise<void>(resolve => { endFirstTurn = resolve })
    rig.engineSubmit.mockImplementationOnce(async function* () {
      await firstTurnHeld
    })
    rig.settleCatalog(null)
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(rig.engineSubmit).toHaveBeenCalledTimes(1))

    // Three sends while that turn runs: text, an image, text. They become
    // three turns when it ends; the first waits before the engine.
    const send = (payload: Record<string, unknown>) =>
      rig.worker.receiveFrame({ type: 'worker.submitMessage', payload } as never)
    await send({ prompt: 'first words', promptUuid: 'send-1' })
    await send({
      prompt: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }],
      displayPrompt: 'shot.png',
      promptUuid: 'send-2',
    })
    await send({ prompt: 'last words', promptUuid: 'send-3' })
    endFirstTurn()
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(syncMcpServersWithSettings).toHaveBeenCalledTimes(2))

    await rig.worker.receiveFrame({ type: 'worker.interrupt' } as never)
    settleSync()
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() =>
      expect(rig.returned()).toEqual([
        {
          promptUuid: 'send-1',
          text: 'first words',
          following: [
            { promptUuid: 'send-2', text: 'shot.png' },
            { promptUuid: 'send-3', text: 'last words' },
          ],
        },
      ]),
    )
    await vi.waitFor(() => expect(rig.worker.getSnapshot().isBusy).toBe(false))
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    expect(rig.engineSubmit).toHaveBeenCalledTimes(1)
    expect(syncMcpServersWithSettings).toHaveBeenCalledTimes(2)
  })
})
