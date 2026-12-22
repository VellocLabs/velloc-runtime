import { type ComposerDelivery } from '../../components/assistant-ui/inject-message-context'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createComposerSendHold } from './composerSendHold'
import { isComposerSendDecidable, isOtherSessionsThread } from './composerSendGate'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The composer's next-send delivery and the hold that keeps a send made before the session is ready. */
export function useThreadComposerSendHold({
  state,
  activeSessionId,
}: {
  state: AssistantUiThreadProps['state']
  activeSessionId: AssistantUiThreadProps['activeSessionId']
}) {
  // How the next composer send is delivered while the agent runs (set by the
  // composer right before `composer.send()`, which takes no arguments).
  const nextDeliveryRef = useRef<ComposerDelivery | undefined>(undefined)
  const composerDelivery = useMemo(
    () => ({
      setNextDelivery: (delivery: ComposerDelivery) => {
        nextDeliveryRef.current = delivery
      },
    }),
    [],
  )
  // A send made before the first snapshot and the model catalog arrive is
  // kept, with its text still in the composer, and goes out when they do. A
  // dropped one takes its delivery choice with it.
  const [composerSendHold] = useState(() =>
    createComposerSendHold({
      onCancel: () => {
        nextDeliveryRef.current = undefined
      },
    }),
  )
  const composerSendDecidable = isComposerSendDecidable({ snapshot: state.snapshot, activeSessionId })
  // A thread that is no longer the bound one drops its kept send: the text
  // stays in its box.
  const otherSessionsThread = isOtherSessionsThread({ snapshot: state.snapshot, activeSessionId })
  useEffect(() => {
    composerSendHold.setForeignThread(otherSessionsThread)
    composerSendHold.setReady(composerSendDecidable)
  }, [composerSendHold, composerSendDecidable, otherSessionsThread])
  return {
    nextDeliveryRef,
    composerDelivery,
    composerSendHold,
  }
}
