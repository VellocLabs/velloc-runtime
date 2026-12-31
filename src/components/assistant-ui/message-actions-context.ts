import { createContext, useContext } from 'react'

/** What a turn refused for want of its model can go on with (F-12). */
export type ModelRecovery = {
  /** The session's model by name, while it is usable. */
  currentModel?: string
  /** The default model by name, where this session can take it. */
  defaultModel?: string
  /** Switch this session to the default model, then resume the refused turn. */
  takeDefault?: (retryPrompt: string) => void
  /** From the press until the turn is resumed or the switch is given up. */
  isSwitching: boolean
}

/**
 * Per-message custom actions that aren't built-in assistant-ui primitives.
 * Provided by `AssistantUiThread` (bound to its session) and consumed by the
 * message action bars in `thread.tsx`. Kept in its own module so the thread
 * component and the host don't import each other (no cycle).
 */
export type MessageActionsContextValue = {
  /** Fork the conversation at the given message uuid into a new session. */
  onForkFromMessage?: (cutUuid: string) => void
  /**
   * The transcript cut for forking after the reply in the given row: the copy
   * keeps that whole turn and nothing after it (F-22). Null while the next
   * turn is not stored yet.
   */
  resolveForkAfterResponse?: (responseRowId: string) => string | null
  /** Fork at a cut `resolveForkAfterResponse` returned; the copy's composer starts empty. */
  onForkAfterResponse?: (cutUuid: string) => void
  /**
   * Rewind the conversation to the given message uuid — restore to that point
   * and discard everything after (destructive). Implemented as fork-to-cut +
   * switch + delete-original.
   */
  onRewindToMessage?: (cutUuid: string) => void
  /**
   * Edit a prompt: rewind to just before it, the prompt (with its quoted passages) moved into the
   * composer of the rewound copy.
   */
  onEditFromMessage?: (cutUuid: string) => void
  /**
   * Open a side chat cut at the given message uuid, with the selected text
   * quoted in its composer (F-36). Absent in a side chat itself.
   */
  onStartSideChat?: (cutUuid: string, selection: string) => void
  /** Retry a final provider API-error turn from its previous visible prompt. */
  /** Resolves false when nothing was sent. */
  onRetryProviderApiError?: (prompt: string) => void | Promise<boolean | void>
  /** Open the model picker for this thread's session; absent where the picker is another session's. */
  onChooseModel?: () => void
  modelRecovery?: ModelRecovery
  /** Open Settings at the providers. */
  onOpenModelSettings?: () => void
  /** Open the folder chooser that continues this chat in a Code session. */
  onRequestContinueInCode?: (toolCallId: string) => void
  /** Tool calls whose offer the user already took in this window. */
  continuedInCode?: ReadonlySet<string>
}

export const MessageActionsContext = createContext<MessageActionsContextValue>(
  {},
)

export function useMessageActionsContext(): MessageActionsContextValue {
  return useContext(MessageActionsContext)
}
