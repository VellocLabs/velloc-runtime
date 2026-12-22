import { findActiveModel } from './activeModel'
import { useProviderUsage } from './providerUsageStore'
import type { createConfiguredModelCatalog } from './modelCatalog'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The active provider's usage figures and whether the active model is a free one. */
export function useThreadProviderUsage({
  state,
  configuredCatalog,
}: {
  state: AssistantUiThreadProps['state']
  configuredCatalog: ReturnType<typeof createConfiguredModelCatalog> | undefined
}) {
  const currentSelection = state.snapshot?.currentSelection
  // The active provider's usage / credit balance, from the runtime's
  // `providers/usage` table. Re-read after every finished turn (the key
  // changes when a turn lands; the runtime throttles to once a minute).
  const usageProviderId = currentSelection?.providerId ?? state.snapshot?.currentProviderId
  const providerUsage = useProviderUsage(
    usageProviderId,
    state.status === 'submitting' ? 'busy' : state.transcriptMessages.length,
  )
  // Whether the active model is a free one — the quota button's limit-reached warning
  // counts only the limits that meter it (OpenRouter: free-request quota).
  // The same configured row the model picker and the effort control read.
  const activeModelFree = findActiveModel(configuredCatalog, currentSelection)
    ?.model.free
  return {
    currentSelection,
    usageProviderId,
    providerUsage,
    activeModelFree,
  }
}
