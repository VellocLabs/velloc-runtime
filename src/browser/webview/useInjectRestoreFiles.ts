import { takeInjectRestoreFiles } from '../../components/assistant-ui/inject-message-context'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { AssistantRuntime } from '@assistant-ui/react'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** Puts messages handed back into the composer: the files of inject messages, and whole ones taken back before they went out. */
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
  const returned = useRef('')
  // Ahead of what was written since the send, after a message returned just before.
  const giveBackMessage = useCallback(
    (text: string, files: readonly File[]) => {
      reattachComposerFiles(files)
      if (text === '') return
      const { composer } = runtime.thread
      let draft = composer.getState().text
      let earlier = returned.current
      if (earlier !== '' && draft === earlier) draft = ''
      else if (earlier !== '' && draft.startsWith(`${earlier}\n\n`)) draft = draft.slice(earlier.length + 2)
      else earlier = ''
      returned.current = earlier === '' ? text : `${earlier}\n\n${text}`
      composer.setText(draft === '' ? returned.current : `${returned.current}\n\n${draft}`)
    },
    [runtime, reattachComposerFiles],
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
    giveBackMessage,
  }
}
