import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ModelRecovery } from '@/components/assistant-ui/message-actions-context'
import type { BrowserLlmCatalog, BrowserLlmSelection } from '../bridge/browserBridgeProtocol'
import { activeModelLabel, findActiveModel } from './activeModel'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'
import { isOtherSessionsThread } from './composerSendGate'
import { isSelectionEnabled } from './modelCatalog'
import { isTeammateSessionId } from '../../utils/sidechainStoragePaths'

/** How long a switch may take before the card can be pressed again. */
export const MODEL_SWITCH_WAIT_MS = 5_000

function usableLabel(
  catalog: BrowserLlmCatalog | null | undefined,
  selection: BrowserLlmSelection | null | undefined,
): string | undefined {
  if (!isSelectionEnabled(catalog, selection)) return undefined
  const active = findActiveModel(catalog, selection)
  return active ? activeModelLabel(active) : selection.modelId
}

/**
 * What a turn refused for want of its model can go on with (F-12). The default
 * is what a new session starts on. Taking it switches this session, and resumes
 * the turn once the session's snapshot shows a usable model: a turn sent sooner
 * would go to the missing one again.
 */
export function useModelRecovery({
  state,
  catalog,
  defaultModel,
  onUseDefaultModel,
  sendSessionId,
  resume,
}: {
  state: AssistantUiThreadProps['state']
  catalog: BrowserLlmCatalog | null | undefined
  defaultModel: AssistantUiThreadProps['defaultModel']
  onUseDefaultModel: AssistantUiThreadProps['onUseDefaultModel']
  /** The session the submit callbacks are bound to. */
  sendSessionId: string | undefined
  resume: (retryPrompt: string) => Promise<boolean | void>
}): ModelRecovery {
  const { snapshot, status } = state
  const currentModel = usableLabel(catalog, snapshot?.currentSelection)
  const fallback = isSelectionEnabled(catalog, defaultModel) ? defaultModel : catalog?.defaultSelection
  const fallbackLabel = usableLabel(catalog, fallback)
  const fallbackRef = useRef(fallback)
  fallbackRef.current = fallback

  const [pending, setPending] = useState<{ retryPrompt: string; sent: boolean } | null>(null)
  const resumeRef = useRef(resume)
  resumeRef.current = resume
  const isElsewhere = isOtherSessionsThread({ snapshot, activeSessionId: sendSessionId })

  useEffect(() => {
    if (!pending || pending.sent) return
    // Another session took the submits, or a turn was started by other means.
    if (isElsewhere || status === 'submitting') {
      setPending(null)
      return
    }
    if (currentModel === undefined) {
      const timer = setTimeout(() => setPending(null), MODEL_SWITCH_WAIT_MS)
      return () => clearTimeout(timer)
    }
    setPending({ ...pending, sent: true })
    const release = () => setPending(null)
    resumeRef.current(pending.retryPrompt).then(release, release)
  }, [pending, isElsewhere, status, currentModel])

  const takeDefault = useCallback(
    (retryPrompt: string) => {
      const selection = fallbackRef.current
      if (!selection || !onUseDefaultModel) return
      setPending({ retryPrompt, sent: false })
      onUseDefaultModel(selection)
    },
    [onUseDefaultModel],
  )

  // A teammate stays on the model it was started with.
  const isFixed = isTeammateSessionId(snapshot?.sessionId ?? '')
  const canTakeDefault = fallbackLabel !== undefined && onUseDefaultModel !== undefined && !isFixed
  const isSwitching = pending !== null
  return useMemo(
    () => ({
      currentModel,
      defaultModel: canTakeDefault ? fallbackLabel : undefined,
      takeDefault: canTakeDefault ? takeDefault : undefined,
      isSwitching,
    }),
    [currentModel, canTakeDefault, fallbackLabel, takeDefault, isSwitching],
  )
}
