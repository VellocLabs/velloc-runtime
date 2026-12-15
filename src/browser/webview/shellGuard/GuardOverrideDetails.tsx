import { useT } from '../i18n'

/** A write-guard escalation ask's details, as the page reads them (F-45 G27). */
export type GuardOverrideDetailsView = {
  unconfinedReason: string
  refused: string[]
  folder?: string
}

/**
 * The details of a pending ask whose reason is `guardOverride`, or null for
 * any other ask. Security: the reason is the model's words and the paths
 * come from the guard's report; both are rendered as text only.
 */
export function guardOverrideOf(request: unknown): GuardOverrideDetailsView | null {
  if (typeof request !== 'object' || request === null) return null
  const { reason, guard } = request as { reason?: unknown; guard?: unknown }
  if (reason !== 'guardOverride') return null
  const details = typeof guard === 'object' && guard !== null ? (guard as Record<string, unknown>) : {}
  const refused = Array.isArray(details.refused)
    ? details.refused.filter((path): path is string => typeof path === 'string' && path.length > 0)
    : []
  return {
    unconfinedReason: typeof details.unconfinedReason === 'string' ? details.unconfinedReason : '',
    refused,
    ...(typeof details.folder === 'string' && details.folder ? { folder: details.folder } : {}),
  }
}

export function GuardOverrideDetails({ details }: { details: GuardOverrideDetailsView }) {
  const t = useT()
  return (
    <div data-slot="guard-override" className="flex flex-col gap-1 text-xs">
      <div className="font-medium text-warning-emphasis">{t('shellGuard.ask.effect')}</div>
      {details.refused.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <span className="text-muted-foreground">{t('shellGuard.ask.refusedLabel')}</span>
          <code
            data-slot="guard-override-refused"
            className="whitespace-pre-wrap break-words rounded bg-background/70 px-2 py-1 font-mono"
          >
            {details.refused.join('\n')}
          </code>
        </div>
      ) : null}
      {details.folder ? (
        <div data-slot="guard-override-folder" className="text-muted-foreground">
          {t('shellGuard.ask.folder', { folder: details.folder })}
        </div>
      ) : null}
      <div className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">{t('shellSandbox.ask.reasonLabel')}</span>
        <blockquote
          data-slot="guard-override-reason"
          className="whitespace-pre-wrap break-words border-warning/40 border-l-2 pl-2 italic"
        >
          {details.unconfinedReason || t('shellSandbox.ask.noReason')}
        </blockquote>
      </div>
    </div>
  )
}
