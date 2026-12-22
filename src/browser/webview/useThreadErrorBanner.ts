import { useCallback, useState } from 'react'
import { runtimeErrorText } from './runtimeErrorText'
import type { TranslateFn } from './i18n'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The thread's error banner text, detail and key, and the Settings opener that can set a header error. */
export function useThreadErrorBanner({
  state,
  openSettings,
  t,
}: {
  state: AssistantUiThreadProps['state']
  openSettings: AssistantUiThreadProps['openSettings']
  t: TranslateFn
}) {
  const [headerError, setHeaderError] = useState<string | null>(null)
  const handleOpenSettings = useCallback(async () => {
    if (!openSettings) return

    setHeaderError(null)
    try {
      await openSettings('models')
    } catch (error) {
      console.error('Failed to open settings:', error)
      setHeaderError(
        error instanceof Error
          ? error.message
          : t('thread.openSettingsFailed'),
      )
    }
  }, [openSettings])

  const combinedHeaderError = headerError
    ? headerError.replace(/^UI_ERROR:\s*/i, '')
    : null

  const runtimeError = runtimeErrorText(state.lastError, t)
  const runtimeErrorMessage = runtimeError?.text ?? null

  const errorMessage = combinedHeaderError ?? runtimeErrorMessage
  // The raw `code: message` behind a catalog-worded runtime error; a header
  // error is already its own words.
  const errorDetail = combinedHeaderError ? null : runtimeError?.detail ?? null

  const errorKey = combinedHeaderError
    ? `header:${combinedHeaderError}`
    : runtimeErrorMessage
      ? `runtime:${runtimeErrorMessage}`
      : null
  return {
    handleOpenSettings,
    errorMessage,
    errorDetail,
    errorKey,
  }
}
