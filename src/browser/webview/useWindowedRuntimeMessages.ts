import { nextWantedRows, windowMessages } from './historyContentWindow'
import { useCallback, useMemo, useState } from 'react'
import { useShowReasoning, withoutBlankReasoningParts, withoutReasoningParts } from './showReasoning'
import type { RefObject } from 'react'
import type { ThreadMessageLike } from '@assistant-ui/react'
import type { useThreadTranscriptMessages } from './useThreadTranscriptMessages'

/** The rows handed to the runtime: reasoning shown or hidden, windowed to the rows the virtualizer keeps. */
export function useWindowedRuntimeMessages({
  messages,
  runtimeMessagesRef,
}: {
  messages: ReturnType<typeof useThreadTranscriptMessages>
  runtimeMessagesRef: RefObject<readonly ThreadMessageLike[]>
}) {
  // Only the rows the virtualizer keeps go to assistant-ui, so its message
  // clients exist only for the window (see `historyContentWindow.ts`).
  // Everything above reads the full `messages`; only the runtime sees the
  // windowed list.
  const [wantedRows, setWantedRows] = useState<ReadonlySet<number> | null>(null)
  const publishWantedRows = useCallback((rows: readonly number[]) => {
    setWantedRows(current => nextWantedRows(current, rows))
  }, [])
  // Settings · Appearance "Show reasoning": hiding it drops the reasoning
  // parts from what assistant-ui renders — and only there, so the boot gates,
  // search jumps and copy above all still read the full `messages`.
  const showReasoning = useShowReasoning()
  const shownMessages = useMemo(
    () =>
      showReasoning ? withoutBlankReasoningParts(messages) : withoutReasoningParts(messages),
    [messages, showReasoning],
  )
  const runtimeMessages = useMemo(
    () => windowMessages(shownMessages, wantedRows),
    [shownMessages, wantedRows],
  )

  const historyContentWindow = useMemo(
    () => ({ messages: shownMessages, wanted: wantedRows, publish: publishWantedRows }),
    [shownMessages, wantedRows, publishWantedRows],
  )

  runtimeMessagesRef.current = shownMessages
  return {
    runtimeMessages,
    historyContentWindow,
  }
}
