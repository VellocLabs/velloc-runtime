/**
 * Contract: says once per start of the app which shares came back (F-47), in
 * the window that the runtime gives their names to. A window that cannot be
 * seen leaves it to another, or waits.
 */
import { useContext, useEffect, useState } from 'react'
import { CircleCheckIcon } from 'lucide-react'

import { useLocale, useT } from '../i18n'
import { TOAST_MS, ToastCard, ToastStack } from '../ToastCard'
import { MODEL_SHARING_CAPABILITY } from '../../modelShare/modelSharingState'
import { ModelSharingContext, useModelSharingPart } from './useModelSharing'

const NAMES_SHOWN = 2
/** Stands for the names in the sentence, whose place in it differs between languages. */
const NAMES_PLACE = '\u0000'

export function SharingResumedToast() {
  const t = useT()
  const conn = useContext(ModelSharingContext)?.conn
  const isWaiting = useModelSharingPart(conn, state => (state?.resumed.length ?? 0) > 0)
  const [names, setNames] = useState<readonly string[]>([])

  useEffect(() => {
    if (!conn || !isWaiting) return
    const take = (): void => {
      if (document.visibilityState !== 'visible') return
      conn.request<{ resumed: readonly string[] }>(`${MODEL_SHARING_CAPABILITY}.takeResumed`, {}).then(
        ({ resumed }) => { if (resumed.length > 0) setNames(resumed) },
        // Not said: the state still offers it to the next window.
        () => undefined,
      )
    }
    take()
    document.addEventListener('visibilitychange', take)
    return () => document.removeEventListener('visibilitychange', take)
  }, [conn, isWaiting])

  useEffect(() => {
    if (names.length === 0) return
    const timer = window.setTimeout(() => setNames([]), TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [names])

  const list = new Intl.ListFormat(useLocale(), { type: 'conjunction' })
  if (names.length === 0) return null
  const more = names.length - NAMES_SHOWN
  const shown = [
    ...names.slice(0, NAMES_SHOWN),
    ...(more > 0 ? [t(more === 1 ? 'modelSharing.resumedMoreOne' : 'modelSharing.resumedMore', { count: more })] : []),
  ]
  const [before, after] = t('modelSharing.resumed', { names: NAMES_PLACE }).split(NAMES_PLACE)
  let at = 0
  return (
    <ToastStack testId="model-sharing-resumed-toasts" fitted>
      <ToastCard
        testId="model-sharing-resumed"
        icon={<CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />}
        fullTitle={t('modelSharing.resumed', { names: list.format(names) })}
        title={
          <span className="flex whitespace-pre">
            <span className="shrink-0">{before}</span>
            {list.formatToParts(shown).map(({ type, value }, index) => (
              <span key={index} className={type === 'element' && at++ < NAMES_SHOWN ? 'min-w-0 max-w-28 truncate' : 'shrink-0'}>{value}</span>
            ))}
            <span className="shrink-0">{after}</span>
          </span>
        }
        dismiss={{ label: t('customize.install.toast.dismiss'), onDismiss: () => setNames([]) }}
      />
    </ToastStack>
  )
}
