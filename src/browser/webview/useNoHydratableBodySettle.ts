import { useEffect, useRef } from 'react'
import { transcriptWillHydrateAssistantBody } from './assistantUiAdapter'
import type { useThreadTranscriptMessages } from './useThreadTranscriptMessages'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** Signals the first assistant body hydration when a delivered transcript will mount none (P-2). */
export function useNoHydratableBodySettle({
  state,
  messages,
}: {
  state: AssistantUiThreadProps['state']
  messages: ReturnType<typeof useThreadTranscriptMessages>
}) {
  // No-hydratable-body terminal state: when no `AssistantMessageBody` will mount in a
  // delivered transcript, emit `nexus:assistantMessageBody:firstHydrated` here, or the boot
  // overlay never dismisses (P-2).
  const noHydratableBodySettledRef = useRef(false)
  useEffect(() => {
    if (noHydratableBodySettledRef.current) return
    if (state.snapshot == null || state.snapshot.messageCount <= 0) return
    const transcriptFullyDelivered =
      state.transcriptMessages.length >= state.snapshot.messageCount
    if (!transcriptFullyDelivered) return
    if (transcriptWillHydrateAssistantBody(messages)) return
    noHydratableBodySettledRef.current = true
    try {
      globalThis.dispatchEvent(
        new CustomEvent('nexus:assistantMessageBody:firstHydrated'),
      )
    } catch {
      // CustomEvent unavailable — the WebUI fallback timer still dismisses.
    }
  }, [state.snapshot, state.transcriptMessages.length, messages])
}
