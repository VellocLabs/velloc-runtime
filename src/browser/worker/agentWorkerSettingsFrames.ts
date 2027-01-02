/** Model-selection and runtime-settings frames of an `AgentRuntimeWorker`. */

import type { AgentRuntimeWorker } from './AgentRuntimeWorker'
import type { AgentWorkerInboundMessage } from './workerProtocol'
import { isSelectionEnabled, toEntrySelection } from './modelSelection'
import { isAutoCompactWindow } from '../../settings/modelSettings'
import { extractRuntimeSettingsNamespaces } from './agentRuntimeMessageParsing'
import { isTeammateSessionId } from '../../utils/sidechainStoragePaths'

/** `worker.setModelSelection`. */
export async function onSetModelSelection(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.setModelSelection' }>,
): Promise<void> {
  await this.runWithRuntime(
    async () => {
      // Security: a teammate stays on the provider its lead spawned it on (its trust and read
      // boundary were decided for that provider). Backstop to the page; checked after init binds.
      if (this.boundSessionId && isTeammateSessionId(this.boundSessionId)) {
        return false
      }
      const catalog = this.scopeModels.getCatalog()
      // A raw model id (the host's profile-wide push, an older page)
      // lands on its model-entry row.
      const selection = toEntrySelection(catalog, message.payload.selection)
      if (
        catalog &&
        !isSelectionEnabled(catalog, selection)
      ) {
        this.emitError(
          'worker_invalid_model_selection',
          'Selected provider or model is disabled or unavailable.',
        )
        return false
      }
      await this.scopeModels.applySelection(selection)
    },
    { emitStateAfter: true },
  )
  return
}

/** `worker.setAutoCompactWindow`. */
export async function onSetAutoCompactWindow(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.setAutoCompactWindow' }>,
): Promise<void> {
  const { value } = message.payload
  await this.runWithRuntime(
    async runtime => {
      const modelId = runtime.engine.getCurrentModel()
      if (!modelId || modelId === 'inherit') return false
      if (value !== 'auto' && !isAutoCompactWindow(value)) return false
      try {
        await runtime.autoCompactWindows.saveForModel(
          modelId,
          runtime.engine.getCurrentProviderId(),
          value,
        )
        this.autoCompactSaveError = undefined
      } catch (error) {
        this.autoCompactSaveError =
          error instanceof Error ? error.message : String(error)
      }
    },
    { emitStateAfter: true },
  )
  return
}

/** `worker.applyRuntimeSettings`. */
export async function onApplyRuntimeSettings(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.applyRuntimeSettings' }>,
): Promise<void> {
  const config = message.payload.config
  // Kept without a runtime too: the next build takes them.
  this.latestRuntimeSettings = { ...this.latestRuntimeSettings, ...config }
  await this.runWithRuntime(
    runtime => {
      // Generic: forward the whole config dict to the engine, which
      // applies the keys it recognizes (maxTurns, …).
      runtime.engine.applyRuntimeSettings(config)
      const { memorySettings, sessionModelSettings } =
        extractRuntimeSettingsNamespaces(config)
      if (memorySettings) {
        runtime.engine.applyMemorySettings(memorySettings)
      }
      if (sessionModelSettings) {
        runtime.engine.applySessionModelSettings(sessionModelSettings)
      }
    },
    { emitStateAfter: true },
  )
  return
}
