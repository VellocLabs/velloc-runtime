import { useState } from 'react'
import { XIcon } from 'lucide-react'
import { THREAD_MAX_WIDTH } from '@/components/assistant-ui/thread'
import { useT } from './i18n'

export type ThreadErrorBannerProps = {
  /** Identity of the error shown: dismissing hides it until a different one arrives. */
  errorKey: string
  message: string
  /** Raw detail shown on hover. */
  detail: string | null
  /** Stays for as long as its cause does: no dismiss button. */
  isLasting?: boolean
}

/** The thread's error banner, in the same column as the messages and composer. */
export function ThreadErrorBanner({ errorKey, message, detail, isLasting = false }: ThreadErrorBannerProps) {
  const t = useT()
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  if (dismissedKey === errorKey) return null
  const dismissLabel = t('thread.errorBanner.dismiss')
  return (
    <div className="mx-auto mt-3 w-full" style={{ maxWidth: THREAD_MAX_WIDTH }}>
      <div
        role="alert"
        className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/10 py-3 pr-2 pl-4 text-sm text-destructive"
        {...(detail !== null ? { title: detail } : {})}
      >
        <span className="min-w-0 flex-1 break-words">{message}</span>
        {!isLasting && (
          <button
            type="button"
            data-testid="thread-error-dismiss"
            aria-label={dismissLabel}
            title={dismissLabel}
            className="shrink-0 rounded p-0.5 text-destructive/70 hover:bg-destructive/15 hover:text-destructive"
            onClick={() => setDismissedKey(errorKey)}
          >
            <XIcon className="size-4" />
          </button>
        )}
      </div>
    </div>
  )
}
