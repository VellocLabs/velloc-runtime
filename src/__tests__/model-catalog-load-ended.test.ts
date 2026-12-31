/**
 * The page is told when a session's catalog load ended without a catalog, so
 * a composer send kept for the catalog is not kept for good.
 */
import { describe, expect, it, vi } from 'vitest'
import { AgentModelController } from '../browser/worker/AgentModelController'
import type { AgentRuntimeState } from '../browser/runtime/AgentRuntimeState'

function rig(getModelCatalog: () => Promise<unknown>) {
  const emitState = vi.fn()
  const runtime = {
    options: {},
    engine: { setModelSelection: vi.fn() },
    hostBridge: { getModelCatalog },
    conversationStore: { getSessionMetadata: async () => ({}), updateSessionMetadata: async () => {} },
  } as unknown as AgentRuntimeState
  const controller = new AgentModelController({
    getRuntime: () => runtime,
    emitState,
    emitDebugLog: () => {},
    reportModelChanged: () => {},
  })
  controller.bindRuntime(runtime)
  return { controller, emitState }
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('a catalog load that gives no catalog', () => {
  it('is reported as ended, with a state push, when the host request fails', async () => {
    const { controller, emitState } = rig(async () => {
      throw new Error('host away')
    })
    controller.startBackgroundCatalogFetch({} as never, {} as never, () => false)
    expect(controller.getCatalogLoadEnded()).toBe(false)

    await settle()
    expect(controller.getCatalog()).toBeNull()
    expect(controller.getCatalogLoadEnded()).toBe(true)
    expect(emitState).toHaveBeenCalledTimes(1)
  })

  it('is not reported while the host has not answered, however long that takes', async () => {
    vi.useFakeTimers()
    try {
      const { controller, emitState } = rig(() => new Promise(() => {}))
      controller.startBackgroundCatalogFetch({} as never, {} as never, () => false)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(controller.getCatalogLoadEnded()).toBe(false)
      expect(emitState).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('is not reported for a scope that was replaced meanwhile', async () => {
    const { controller, emitState } = rig(async () => null)
    controller.startBackgroundCatalogFetch({} as never, {} as never, () => true)
    await settle()
    expect(controller.getCatalogLoadEnded()).toBe(false)
    expect(emitState).not.toHaveBeenCalled()
  })

  it('is forgotten when the scope is reset', async () => {
    const { controller } = rig(async () => null)
    controller.startBackgroundCatalogFetch({} as never, {} as never, () => false)
    await settle()
    expect(controller.getCatalogLoadEnded()).toBe(true)
    controller.reset()
    expect(controller.getCatalogLoadEnded()).toBe(false)
  })
})

describe('a catalog that came with the init payload', () => {
  const catalogOf = (...ids: string[]) =>
    ({ providers: ids.map(id => ({ id, label: id, iconSvg: '', enabled: true, models: [] })) }) as never

  it('is used at once, and replaced by what the host has now, with a state push', async () => {
    const now = catalogOf('acme', 'shared.1')
    const { controller, emitState } = rig(async () => now)
    controller.setCatalog(catalogOf('acme'))
    controller.startBackgroundCatalogFetch({} as never, {} as never, () => false)
    expect(controller.getCatalog()?.providers.map(provider => provider.id)).toEqual(['acme'])

    await settle()
    expect(controller.getCatalog()).toBe(now)
    expect(emitState).toHaveBeenCalled()
  })

  it('stays when the host cannot be asked or the scope was replaced', async () => {
    for (const [read, stale] of [[async () => { throw new Error('host away') }, false], [async () => catalogOf('other'), true]] as const) {
      const { controller } = rig(read)
      const seed = catalogOf('acme')
      controller.setCatalog(seed)
      controller.startBackgroundCatalogFetch({} as never, {} as never, () => stale)
      await settle()
      expect(controller.getCatalog()).toBe(seed)
    }
  })
})
