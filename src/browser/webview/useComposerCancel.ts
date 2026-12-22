import { useCallback, useMemo } from 'react'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The thread's stop action and the composer's cancel state. */
export function useComposerCancel({
  state,
  interrupt,
}: {
  state: AssistantUiThreadProps['state']
  interrupt: AssistantUiThreadProps['interrupt']
}) {
  const isStopping = state.snapshot?.isStopping === true

  // Wrap the bare `interrupt` so repeated stop-button clicks while an abort
  // is already in flight become a no-op. The worker also guards re-entrant
  // interrupts, but short-circuiting on the UI side avoids a postMessage
  // round-trip and keeps the button visually "stuck" instead of flashing.
  const handleCancel = useCallback(async () => {
    if (isStopping) {
      return
    }
    await interrupt()
  }, [interrupt, isStopping])

  // The composer's Stop button calls this DIRECTLY instead of going through
  // `ComposerPrimitive.Cancel` → `runtime.cancelRun()`, whose "cancel undoes
  // the last user message" contract contradicts ours (the worker keeps the
  // message and appends the interrupt marker) and refilled the composer with
  // the just-sent text. Full reasoning at `handleCancelClick` in thread.tsx.
  // `onCancel` on the runtime below stays wired: it is what `cancelRun` calls
  // into if any other assistant-ui path ever reaches it.
  const composerCancelState = useMemo(
    () => ({
      isStopping,
      onCancel: () => {
        void handleCancel()
      },
    }),
    [isStopping, handleCancel],
  )
  return {
    handleCancel,
    composerCancelState,
  }
}
