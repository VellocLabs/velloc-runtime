/** Contract: what a shared provider's row on the Models page says (F-47): the last check, never a new one. */
import { TriangleAlertIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

import { useLocale, useT } from '../i18n'
import { useNow } from '../modelSharing/parts'
import { ago } from '../modelSharing/sharingFormat'
import { WayMark } from '../modelSharing/WayMark'
import { rowAllowance, rowStatus, showsModels, type SharedTone } from './sharedTexts'
import { useSharedProvider } from './useSharedProviders'

export const ToneDot = ({ tone, className }: { tone: SharedTone; className?: string }) => (
  <span
    aria-hidden
    className={cn('size-1.5 shrink-0 rounded-full', tone === 'good' ? 'bg-success' : 'bg-muted-foreground/50', className)}
  />
)

export function SharedRowStatus({ id }: { id: string }) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const view = useSharedProvider(id)
  if (!view) return null
  const { tone, text, hint } = rowStatus(view, { t, locale, now })
  return (
    <span
      className={cn('flex shrink-0 items-center gap-1.5 text-xs', tone === 'warn' ? 'text-warning' : 'text-muted-foreground')}
      title={hint}
      data-testid={`models-provider-status-${id}`}
      data-status={view.status}
    >
      {tone === 'warn' ? <TriangleAlertIcon aria-hidden className="size-3.5" /> : <ToneDot tone={tone} />}
      {text}
      {view.way ? <WayMark way={view.way} testId={`models-provider-way-${id}`} /> : null}
    </span>
  )
}

/** What follows the kind on the second line: how many models, and what is left of today. */
export function SharedRowFacts({ id }: { id: string }) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const view = useSharedProvider(id)
  if (!view || !showsModels(view)) return null
  const count = view.models.length
  const facts = [
    t('settings.models.modelsFound', {
      count,
      unit: t(count === 1 ? 'settings.models.unitModel' : 'settings.models.unitModels'),
    }),
    rowAllowance(view, { t, locale, now }),
  ].filter(fact => fact !== null)
  return facts.map(fact => (
    <span key={fact} className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
      <span aria-hidden>·</span>
      <span className="truncate tabular-nums">{fact}</span>
    </span>
  ))
}

/** How long an "offline" still says something about now. */
const OFFLINE_FRESH_SECONDS = 600

/** Beside a shared provider's name in the model picker: not there, as of a moment ago. */
export function SharedOfflineMark({ id, testId }: { id: string; testId: string }) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const view = useSharedProvider(id)
  if (view?.status !== 'offline' || view.checkedAt === null) return null
  const checked = Math.floor(view.checkedAt / 1000)
  if (now - checked > OFFLINE_FRESH_SECONDS) return null
  return (
    <span title={t('modelPicker.sharedChecked', { when: ago(checked, now, locale) })} data-testid={testId}>
      {t('modelPicker.sharedOffline')}
    </span>
  )
}
