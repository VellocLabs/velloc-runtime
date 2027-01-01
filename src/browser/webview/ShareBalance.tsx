import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { PlanUsageWindow } from '../../models/usage/planUsage'
import { useLocale, useT } from './i18n'
import { money } from './modelSharing/sharingFormat'
import { ProgressBar } from './UsageMeters'

/** Stands in a message for the name, which is set apart so that it alone is cut. */
const NAME_PLACE = '\u0000'
/** A cent, in the unit of the amounts. */
const CENT = 100

/** A message with a name in it, on one line: a long name is cut, the words around it are not. */
function WithName({ text, name }: { text: string; name: string }): ReactNode {
  const [before = '', after = ''] = text.split(NAME_PLACE)
  return (
    <span className="flex min-w-0 whitespace-pre" title={text.replace(NAME_PLACE, () => name)}>
      {before ? <span className="shrink-0">{before}</span> : null}
      <span className="min-w-0 truncate">{name}</span>
      {after ? <span className="shrink-0">{after}</span> : null}
    </span>
  )
}

/**
 * What somebody who uses shared models has in that one share: whose it is, the
 * money left, and how much of it is used. Nothing in it wraps.
 */
export function ShareBalance({
  share,
  isBudget,
  usedPercent,
  isUsedUp,
  reset,
}: {
  share: NonNullable<PlanUsageWindow['share']>
  /** It lasts until it is used up; else it begins anew each day. */
  isBudget: boolean
  usedPercent: number
  isUsedUp: boolean
  /** When it begins anew, in words. */
  reset: string | undefined
}) {
  const t = useT()
  const locale = useLocale()
  // Whole cents, so that the two amounts add up and something left never reads as nothing.
  const used = Math.floor(share.used / CENT) * CENT
  const left = isUsedUp ? 0 : Math.max(0, share.total - used)
  const usedText = t('tokenUsage.share.used', { used: money(used, locale), total: money(share.total, locale) })
  const label = isUsedUp
    ? t(isBudget ? 'tokenUsage.share.budgetUsedUp' : 'tokenUsage.share.allowanceUsedUp')
    : t(isBudget ? 'tokenUsage.share.budgetLeft' : 'tokenUsage.share.leftToday')
  return (
    <div className="space-y-1.5 whitespace-nowrap px-4 py-3.5" data-exhausted={isUsedUp || undefined} data-testid="composer-share-balance">
      {/* As wide as the rest makes the panel: a long name does not widen it. */}
      <div className="w-0 min-w-full text-muted-foreground" data-testid="composer-share-from">
        <WithName text={t('tokenUsage.share.from', { name: NAME_PLACE })} name={share.name} />
      </div>
      <div className={cn('flex items-baseline justify-between gap-4', isUsedUp && 'text-destructive')}>
        <span data-testid="composer-share-label">{label}</span>
        <span className="text-lg font-medium leading-6 tabular-nums" data-testid="composer-share-left">{money(left, locale)}</span>
      </div>
      <ProgressBar pct={usedPercent} tone={isUsedUp ? 'destructive' : 'normal'} label={usedText} />
      <div className="flex items-baseline justify-between gap-4 tabular-nums text-muted-foreground">
        <span className="shrink-0" data-testid="composer-share-used">{usedText}</span>
        <span className={cn('min-w-0', isBudget && isUsedUp && 'max-w-52')} data-testid="composer-share-note">
          {!isBudget ? reset : isUsedUp
            ? <WithName text={t('tokenUsage.share.askForMore', { name: NAME_PLACE })} name={share.sharer} />
            : t('tokenUsage.share.noReset')}
        </span>
      </div>
    </div>
  )
}
