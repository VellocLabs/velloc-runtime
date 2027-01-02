import { runtimeErrorText } from './runtimeErrorText'
import type { TranslateFn } from './i18n'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The thread's error banner text, detail and key. */
export function useThreadErrorBanner({
  state,
  t,
}: {
  state: AssistantUiThreadProps['state']
  t: TranslateFn
}) {
  // Lasts as long as the input is blocked, so it has no dismiss button.
  if (state.snapshot?.recordUnreadable) {
    const text = t('thread.recordUnreadable')
    return { errorMessage: text, errorDetail: null, errorKey: 'record-unreadable', isErrorLasting: true }
  }
  const runtimeError = runtimeErrorText(state.lastError, t)
  const errorMessage = runtimeError?.text ?? null
  return {
    errorMessage,
    // The raw `code: message` behind a catalog-worded error.
    errorDetail: runtimeError?.detail ?? null,
    errorKey: errorMessage ? `runtime:${errorMessage}` : null,
    isErrorLasting: false,
  }
}
