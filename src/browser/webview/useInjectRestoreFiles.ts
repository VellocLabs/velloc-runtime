import { takeInjectRestoreFiles } from '../../components/assistant-ui/inject-message-context'
import { useCallback, useEffect, useMemo } from 'react'
import type { AssistantRuntime } from '@assistant-ui/react'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** Re-attaches the files of inject messages handed back to the composer. */
export function useInjectRestoreFiles({
  state,
  runtime,
  onRemoveInjectMessage,
}: {
  state: AssistantUiThreadProps['state']
  runtime: AssistantRuntime
  onRemoveInjectMessage: AssistantUiThreadProps['onRemoveInjectMessage']
}) {
  // Inject messages handed back to the composer (their x, or Stop) bring the
  // files this page attached, not just their text: the worker returns text
  // only, which for an attachment-only send is the file names
  // (`InjectRestoreDraft`). Text goes back through Thread as before; the files
  // are re-attached to THIS thread's composer here.
  const reattachComposerFiles = useCallback(
    (files: readonly File[]) => {
      for (const file of files) {
        void runtime.thread.composer.addAttachment(file).catch(error => {
          console.warn('[inject] failed to re-attach a file to the composer', error)
        })
      }
    },
    [runtime],
  )
  const removeInjectMessageRestoringFiles = useMemo(
    () =>
      onRemoveInjectMessage
        ? async (uuid: string) => {
            const result = await onRemoveInjectMessage(uuid)
            if (result.ok && result.files?.length) {
              reattachComposerFiles(result.files)
            }
            return result
          }
        : undefined,
    [onRemoveInjectMessage, reattachComposerFiles],
  )
  useEffect(() => {
    const files = takeInjectRestoreFiles(state.injectRestore)
    if (files.length > 0) reattachComposerFiles(files)
  }, [state.injectRestore, reattachComposerFiles])
  return {
    removeInjectMessageRestoringFiles,
  }
}
