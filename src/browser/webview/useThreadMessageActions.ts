import type { ThreadMessageLike } from '@assistant-ui/react'
import { resolveAfterResponseCut } from './messageContextMenuModel'
import { useCallback, useMemo, useRef, useState } from 'react'
import { resolvePromptCutForToolCall } from '../../sessions/sessionStore'
import type { ContinueInCodeFolder } from './sessionMessageCallbacks'
import { PROVIDER_API_ERROR_RESUME_PROMPT, resolveProviderApiErrorRetryAction } from './assistantUiAdapter'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'
import type { BrowserLlmCatalog } from '../bridge/browserBridgeProtocol'
import { useModelRecovery } from './useModelRecovery'

/** The per-message actions (fork, rewind, edit, retry, Continue in Code) and the refs a reply's fork cut reads. */
export function useThreadMessageActions({
  state,
  readOnly,
  onUnarchive,
  submitPrompt,
  submitActionMessage,
  onContinueInCode,
  onForkFromMessage,
  onForkAfterMessage,
  onRewindToMessage,
  onEditFromMessage,
  onStartSideChat,
  onChooseModel,
  openSettings,
  configuredCatalog,
  sendSessionId,
  defaultModel,
  onUseDefaultModel,
}: {
  state: AssistantUiThreadProps['state']
  readOnly: boolean
  onUnarchive: AssistantUiThreadProps['onUnarchive']
  submitPrompt: (prompt: string) => Promise<boolean | void>
  submitActionMessage: ((prompt: string) => Promise<boolean | void>) | undefined
  onContinueInCode: AssistantUiThreadProps['onContinueInCode']
  onForkFromMessage: AssistantUiThreadProps['onForkFromMessage']
  onForkAfterMessage: AssistantUiThreadProps['onForkAfterMessage']
  onRewindToMessage: AssistantUiThreadProps['onRewindToMessage']
  onEditFromMessage: AssistantUiThreadProps['onEditFromMessage']
  onStartSideChat: AssistantUiThreadProps['onStartSideChat']
  onChooseModel: AssistantUiThreadProps['onChooseModel']
  openSettings: AssistantUiThreadProps['openSettings']
  configuredCatalog: BrowserLlmCatalog | null | undefined
  sendSessionId: AssistantUiThreadProps['sendSessionId']
  defaultModel: AssistantUiThreadProps['defaultModel']
  onUseDefaultModel: AssistantUiThreadProps['onUseDefaultModel']
}) {
  // "Try again" on the ProviderApiErrorCard. When the failed turn is already
  // persisted (the normal case — the card's retryPrompt is derived from the
  // transcript), resume it with a hidden meta continuation instead of
  // resubmitting the prompt: resubmitting appended a duplicate user bubble
  // (and payload turn) on every retry. See resolveProviderApiErrorRetryAction.
  const handleRetryProviderApiError = useCallback(
    async (retryPrompt: string): Promise<boolean | void> => {
      if (readOnly) return
      // No text to send again (the prompt carried an attachment): only a resume is possible.
      if (
        !retryPrompt ||
        resolveProviderApiErrorRetryAction(
          state.transcriptMessages,
          retryPrompt,
        ) === 'resume'
      ) {
        return await (submitActionMessage ?? submitPrompt)(
          PROVIDER_API_ERROR_RESUME_PROMPT,
        )
      }
      return await submitPrompt(retryPrompt)
    },
    [state.transcriptMessages, submitActionMessage, submitPrompt],
  )
  const modelRecovery = useModelRecovery({
    state,
    catalog: configuredCatalog,
    defaultModel,
    onUseDefaultModel,
    sendSessionId,
    resume: handleRetryProviderApiError,
  })
  // "Continue in Code": the offer card opens this folder chooser; a chosen
  // folder forks the chat at the prompt behind the offer. Offers taken in this
  // window fold their cards. (F-17)
  const [continueInCodeCall, setContinueInCodeCall] = useState<string | null>(null)
  const [continuedInCode, setContinuedInCode] = useState<ReadonlySet<string>>(() => new Set())
  const handleRequestContinueInCode = useCallback((toolCallId: string) => {
    setContinueInCodeCall(toolCallId)
  }, [])
  const finishContinueInCode = useCallback(
    async (folder: ContinueInCodeFolder) => {
      const toolCallId = continueInCodeCall
      if (!toolCallId || !onContinueInCode) return
      const cut = resolvePromptCutForToolCall(state.transcriptMessages, toolCallId)
      if (!cut) {
        setContinueInCodeCall(null)
        return
      }
      if (await onContinueInCode(cut, folder)) {
        setContinuedInCode(previous => new Set(previous).add(toolCallId))
        setContinueInCodeCall(null)
      }
    },
    [continueInCodeCall, onContinueInCode, state.transcriptMessages],
  )
  // The thread's rows, for a reply's fork cut; set once the rows are built below.
  const runtimeMessagesRef = useRef<readonly ThreadMessageLike[]>([])
  const transcriptMessagesRef = useRef(state.transcriptMessages)
  transcriptMessagesRef.current = state.transcriptMessages
  const resolveForkAfterResponse = useCallback((responseRowId: string) => {
    const rows = runtimeMessagesRef.current.flatMap(row => {
      if (typeof row.id !== 'string') return []
      const sourceType = (row.metadata as { custom?: { sourceType?: unknown } } | undefined)?.custom?.sourceType
      return [{ id: row.id, role: row.role, ...(typeof sourceType === 'string' ? { sourceType } : {}) }]
    })
    return resolveAfterResponseCut(rows, transcriptMessagesRef.current, responseRowId)
  }, [])
  const liveEventsRef = useRef(state.liveEvents)
  liveEventsRef.current = state.liveEvents
  const archived = !!onUnarchive
  const messageActionsValue = useMemo(
    () => ({
      onForkFromMessage: readOnly ? undefined : onForkFromMessage,
      resolveForkAfterResponse: readOnly || !onForkAfterMessage ? undefined : resolveForkAfterResponse,
      onForkAfterResponse: readOnly ? undefined : onForkAfterMessage,
      onRewindToMessage: readOnly || archived ? undefined : onRewindToMessage,
      onEditFromMessage: readOnly || archived ? undefined : onEditFromMessage,
      onStartSideChat: readOnly ? undefined : onStartSideChat,
      onRetryProviderApiError: readOnly || archived ? undefined : handleRetryProviderApiError,
      onChooseModel: archived ? undefined : onChooseModel,
      modelRecovery: readOnly || archived ? undefined : modelRecovery,
      onOpenModelSettings:
        readOnly || !openSettings
          ? undefined
          : () => void openSettings('models').catch(error => console.error('Failed to open settings:', error)),
      onRequestContinueInCode:
        readOnly || !onContinueInCode ? undefined : handleRequestContinueInCode,
      continuedInCode,
    }),
    [
      readOnly,
      archived,
      onForkFromMessage,
      onForkAfterMessage,
      resolveForkAfterResponse,
      onRewindToMessage,
      onEditFromMessage,
      handleRetryProviderApiError,
      onChooseModel,
      modelRecovery,
      openSettings,
      onContinueInCode,
      handleRequestContinueInCode,
      continuedInCode,
    ],
  )
  return {
    continueInCodeCall,
    setContinueInCodeCall,
    finishContinueInCode,
    runtimeMessagesRef,
    transcriptMessagesRef,
    liveEventsRef,
    messageActionsValue,
  }
}
