/**
 * A session's model at start and at the catalog reconcile (F-12, F-27): a saved model whose
 * provider the catalog does not list yet stays the session's model; a saved
 * model whose provider the catalog lists as disabled falls through.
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

  it('starts a session elsewhere when the catalog at hand lists its saved provider as disabled', () => {
    const catalog = {
      providers: [provider('mod.acme.zen', false, ['m-1']), provider('vendor.k1', true, ['m-2'])],
    } as unknown as BrowserLlmCatalog
    const { controller } = rig(catalog)
    const immediate = controller.resolveImmediateSelection(
      {} as AgentRuntimeWorkerInitPayload, { llmSelection: SAVED }, catalog)
    expect(immediate).toEqual(expect.objectContaining({
      kind: 'commit',
      viaCatalog: true,
      selection: expect.objectContaining({ providerId: 'vendor.k1', modelId: 'm-2' }),
    }))
  })

  it('moves off a saved model whose provider the catalog lists as disabled', async () => {
    const { controller, runtime, setModelSelection } = rig({
      providers: [provider('mod.acme.zen', false, ['m-1']), provider('vendor.k1', true, ['m-2'])],
    } as unknown as BrowserLlmCatalog)
    await controller.fetchAndReconcileCatalog({} as AgentRuntimeWorkerInitPayload)
    expect(setModelSelection).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'vendor.k1', model: 'm-2' }))
    expect(runtime.options.userSpecifiedProviderId).toBe('vendor.k1')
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
