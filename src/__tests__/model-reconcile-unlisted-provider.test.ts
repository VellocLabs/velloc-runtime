/**
 * A session's model at start and at the catalog reconcile (F-12, F-27): a saved model whose
 * provider the catalog does not list yet, or lists as not usable now, stays the
 * session's model; one whose plugin is gone falls through, and so does a
 * sub-agent's, which was given another to use instead.
 */
import { describe, expect, it, vi } from 'vitest'
import type { BrowserLlmCatalog, BrowserLlmSelection } from '../browser/bridge/browserBridgeProtocol'
import type { AgentRuntimeState } from '../browser/runtime/AgentRuntimeState'
import { AgentModelController } from '../browser/worker/AgentModelController'
import type { AgentRuntimeWorkerInitPayload } from '../browser/worker/workerProtocol'

const SAVED: BrowserLlmSelection = { providerId: 'mod.acme.zen', modelId: 'm-1', thinkingTier: 'medium' }

const provider = (id: string, enabled: boolean, models: string[]) => ({
  id,
  label: id,
  enabled,
  models: models.map(model => ({ id: model, label: model, enabled: true })),
})

function rig(catalog: BrowserLlmCatalog) {
  const updateSessionMetadata = vi.fn(async () => {})
  const setModelSelection = vi.fn()
  const runtime = {
    options: { userSpecifiedProviderId: SAVED.providerId, userSpecifiedModel: SAVED.modelId },
    engine: { setModelSelection },
    hostBridge: { getModelCatalog: async () => catalog },
    conversationStore: {
      getSessionMetadata: async () => ({ llmSelection: SAVED }),
      updateSessionMetadata,
    },
  } as unknown as AgentRuntimeState
  const controller = new AgentModelController({
    getRuntime: () => runtime,
    emitState: () => {},
    emitDebugLog: () => {},
    reportModelChanged: () => {},
  })
  controller.bindRuntime(runtime)
  return { controller, runtime, updateSessionMetadata, setModelSelection }
}

describe('reconciling a saved model against the catalog', () => {
  it('keeps a saved model whose provider the catalog does not list yet, and writes nothing', async () => {
    const { controller, runtime, updateSessionMetadata, setModelSelection } = rig({
      providers: [provider('vendor.k1', true, ['m-2'])],
    } as unknown as BrowserLlmCatalog)
    await controller.fetchAndReconcileCatalog({} as AgentRuntimeWorkerInitPayload)
    expect(setModelSelection).not.toHaveBeenCalled()
    expect(updateSessionMetadata).not.toHaveBeenCalled()
    expect(runtime.options.userSpecifiedProviderId).toBe(SAVED.providerId)
  })

  it('reports no sub-agent fallback when the reconcile keeps the unlisted requested model', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { controller, setModelSelection } = rig({
        providers: [provider('vendor.k1', true, ['m-2'])],
      } as unknown as BrowserLlmCatalog)
      await controller.fetchAndReconcileCatalog({
        userSpecifiedProviderId: SAVED.providerId,
        userSpecifiedModel: SAVED.modelId,
        modelFallbackSelection: { providerId: 'vendor.k1', modelId: 'm-2' },
      } as AgentRuntimeWorkerInitPayload)
      expect(setModelSelection).not.toHaveBeenCalled()
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('starts a session on its saved model when the catalog at hand does not list that provider yet', () => {
    const catalog = { providers: [provider('vendor.k1', true, ['m-2'])] } as unknown as BrowserLlmCatalog
    const { controller } = rig(catalog)
    const immediate = controller.resolveImmediateSelection(
      {} as AgentRuntimeWorkerInitPayload, { llmSelection: SAVED }, catalog)
    expect(immediate).toEqual(expect.objectContaining({
      kind: 'commit',
      viaCatalog: false,
      selection: expect.objectContaining({ providerId: SAVED.providerId, modelId: SAVED.modelId }),
    }))
  })

  it('a reopened session keeps its unlisted saved model over the default the shell requests', () => {
    const catalog = { providers: [provider('vendor.k1', true, ['m-2'])] } as unknown as BrowserLlmCatalog
    const { controller } = rig(catalog)
    const immediate = controller.resolveImmediateSelection(
      { userSpecifiedProviderId: 'vendor.k1', userSpecifiedModel: 'm-2' } as AgentRuntimeWorkerInitPayload,
      { llmSelection: SAVED },
      catalog,
    )
    expect(immediate).toEqual(expect.objectContaining({
      kind: 'commit',
      selection: expect.objectContaining({ providerId: SAVED.providerId, modelId: SAVED.modelId }),
    }))
  })

  const FALLBACK = { modelFallbackSelection: { providerId: 'vendor.k1', modelId: 'm-2' } }
  const without = (saved: Record<string, unknown> = {}) => ({
    providers: [{ ...provider('mod.acme.zen', false, ['m-1']), ...saved }, provider('vendor.k1', true, ['m-2'])],
  }) as unknown as BrowserLlmCatalog

  it('keeps a saved model whose provider is signed out, offline or still loading', async () => {
    const catalog = without()
    const { controller, runtime, updateSessionMetadata, setModelSelection } = rig(catalog)
    expect(controller.resolveImmediateSelection({} as AgentRuntimeWorkerInitPayload, { llmSelection: SAVED }, catalog))
      .toEqual(expect.objectContaining({ kind: 'commit', viaCatalog: false, selection: expect.objectContaining(SAVED) }))
    await controller.fetchAndReconcileCatalog({} as AgentRuntimeWorkerInitPayload)
    expect(setModelSelection).not.toHaveBeenCalled()
    expect(updateSessionMetadata).not.toHaveBeenCalled()
    expect(runtime.options.userSpecifiedProviderId).toBe(SAVED.providerId)
  })

  it.each([
    ['whose plugin is gone', { mod: { state: 'plugin-missing' } }, {}],
    ['that a router manages', { mod: { state: 'ready', managedBy: 'mod.router.main' } }, {}],
    ['of a sub-agent, which has another to use', {}, { isSubAgent: true }],
    ['of a child session, which has another to use', {}, FALLBACK],
  ])('moves off a saved model %s', async (_case, saved, payload) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const catalog = without(saved)
    const { controller, runtime, setModelSelection } = rig(catalog)
    expect(controller.resolveImmediateSelection(payload as AgentRuntimeWorkerInitPayload, { llmSelection: SAVED }, catalog))
      .toEqual(expect.objectContaining({ viaCatalog: true, selection: expect.objectContaining({ providerId: 'vendor.k1' }) }))
    await controller.fetchAndReconcileCatalog(payload as AgentRuntimeWorkerInitPayload)
    expect(setModelSelection).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'vendor.k1', model: 'm-2' }))
    expect(runtime.options.userSpecifiedProviderId).toBe('vendor.k1')
    warn.mockRestore()
  })

  it('moves a new session off a requested model whose provider is signed out, once the catalog is in', async () => {
    const { controller, setModelSelection } = rig(without())
    const requested = { userSpecifiedProviderId: SAVED.providerId, userSpecifiedModel: SAVED.modelId } as AgentRuntimeWorkerInitPayload
    // Started with no catalog and nothing saved; the start itself saves the requested model.
    expect(controller.resolveImmediateSelection(requested, undefined, null))
      .toMatchObject({ selection: { providerId: SAVED.providerId, modelId: SAVED.modelId } })
    await controller.fetchAndReconcileCatalog(requested)
    expect(setModelSelection).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'vendor.k1', model: 'm-2' }))
  })

  it('keeps a model selected while the catalog fetch is in flight', async () => {
    const catalog = {
      providers: [
        provider('vendor.k1', true, ['m-1']),
        provider('vendor.k2', true, ['m-3']),
      ],
    } as unknown as BrowserLlmCatalog
    const updateSessionMetadata = vi.fn(async () => {})
    const setModelSelection = vi.fn()
    const runtime = {
      options: { userSpecifiedProviderId: 'vendor.k2', userSpecifiedModel: 'm-3' },
      engine: { setModelSelection },
      hostBridge: { getModelCatalog: async () => catalog },
      conversationStore: {
        getSessionMetadata: async () => ({ llmSelection: { providerId: 'vendor.k1', modelId: 'm-1' } }),
        updateSessionMetadata,
      },
    } as unknown as AgentRuntimeState
    const controller = new AgentModelController({
      getRuntime: () => runtime,
      emitState: () => {},
      emitDebugLog: () => {},
      reportModelChanged: () => {},
    })
    controller.bindRuntime(runtime)
    await controller.fetchAndReconcileCatalog({
      sessionId: 's1',
      userSpecifiedProviderId: 'vendor.k1',
      userSpecifiedModel: 'm-1',
    } as AgentRuntimeWorkerInitPayload)
    expect(setModelSelection).not.toHaveBeenCalled()
    expect(updateSessionMetadata).not.toHaveBeenCalled()
    expect(runtime.options.userSpecifiedProviderId).toBe('vendor.k2')
    expect(runtime.options.userSpecifiedModel).toBe('m-3')
  })
})
