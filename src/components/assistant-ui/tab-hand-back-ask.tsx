import { useState } from 'react'
import { HandIcon } from 'lucide-react'
import { useT } from '@/browser/webview/i18n'
import { usePermissionAsk, type ApprovalPick } from './permission-ask-context'

/**
 * The card shown while the user has the agent's browser tab (F-21): it stays
 * until they hand the tab back, here or on the tab, or keep it.
 */
export function TabHandBackAsk() {
  const t = useT()
  const { pending, resolve } = usePermissionAsk()
  const [busy, setBusy] = useState(false)
  if (!pending) return null
  const { request, origin } = pending

  const answer = async (pick: ApprovalPick) => {
    if (busy) return
    setBusy(true)
    try {
      await resolve?.(pick)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      data-slot="permission-banner"
      data-tool-name={request.toolName}
      data-attention-source="permission"
      data-origin-kind={origin?.kind}
      data-origin-name={origin?.name}
      data-reason="tabHandBack"
      className="flex w-full flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1.5 text-sm"
    >
      <div className="flex items-center gap-2">
        <HandIcon className="size-4 shrink-0 text-warning" aria-hidden="true" />
        <span className="font-medium text-warning-emphasis">{t('tabHandBack.title')}</span>
      </div>
      {origin ? (
        <div data-slot="permission-origin" className="truncate text-xs text-muted-foreground">
          {t('permission.startedBy', { name: origin.name })}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-slot="permission-allow-once"
          disabled={busy}
          onClick={() => void answer('allow-once')}
          className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
        >
          {t('tabHandBack.done')}
        </button>
        <button
          type="button"
          data-slot="permission-deny"
          disabled={busy}
          title={t('tabHandBack.keepHint')}
          onClick={() => void answer('deny')}
          className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
        >
          {t('tabHandBack.keep')}
        </button>
      </div>
    </div>
  )
}
