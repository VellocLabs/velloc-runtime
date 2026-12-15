import * as React from 'react'
import { ShieldAlertIcon, XIcon } from 'lucide-react'

import { useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { CHILD_INJECT_FAILED } from '../../../shellGuard/guardUnguarded'
import { useUnguardedReasons } from './ShellGuardUnguardedProvider'

const CAUSE_KEYS: Record<string, MessageKey> = {
  'dll-missing': 'shellGuard.unguarded.cause.dllMissing',
  'setup-failed': 'shellGuard.unguarded.cause.setupFailed',
  'inject-failed': 'shellGuard.unguarded.cause.injectFailed',
  unsupported: 'shellGuard.unguarded.cause.unsupported',
}

/**
 * Above the composer once a shell call of this session ran without the write
 * guard (F-45 G23): one strip per reason, each dismissed for this view.
 */
export function ShellGuardUnguardedNotice({ sessionId }: { sessionId: string | null | undefined }) {
  const t = useT()
  const reasons = useUnguardedReasons(sessionId)
  const [dismissed, setDismissed] = React.useState<readonly string[]>([])
  const shown = reasons.filter(reason => !dismissed.includes(`${sessionId}\u0000${reason}`))
  if (!sessionId || shown.length === 0) return null
  return (
    <>
      {shown.map(reason => (
        <div
          key={reason}
          data-slot="shell-guard-unguarded-notice"
          data-reason={reason}
          className="flex w-full items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-1.5 text-xs"
        >
          <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span role="alert" className="min-w-0 flex-1">
            {reason === CHILD_INJECT_FAILED
              ? t('shellGuard.unguarded.childMessage')
              : t('shellGuard.unguarded.message', { cause: t(CAUSE_KEYS[reason] ?? 'shellGuard.unguarded.cause.unknown') })}
          </span>
          <button
            type="button"
            data-slot="shell-guard-unguarded-dismiss"
            aria-label={t('shellGuard.unguarded.dismiss')}
            title={t('shellGuard.unguarded.dismiss')}
            className="mt-0.5 shrink-0 rounded text-muted-foreground hover:text-foreground"
            onClick={() => setDismissed(keys => [...keys, `${sessionId}\u0000${reason}`])}
          >
            <XIcon className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ))}
    </>
  )
}
