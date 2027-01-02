import { useEffect, useState } from 'react'
import { HelpCircleIcon } from 'lucide-react'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { useT } from './i18n'
import { usageForModel, usageSummary } from '../../config/nexusModelConfig/modelDisplay'
import {
  isAmountExhausted,
  isUsageExhausted,
  isWindowExhausted,
  shareWindowAt,
} from '../../models/usage/planUsage'
import {
  amountLabelKey,
  balanceNoteKey,
  useFormatAmount,
  usePlanResetText,
  windowLabelKey,
} from './planUsageLabels'
import { ShareBalance } from './ShareBalance'
import { useTokenUsageContext } from './TokenUsageIndicator'
import { ProgressBar, UsageRing, usedPercentLevel } from './UsageMeters'

const LABEL_CLASS = 'max-w-[10rem] truncate text-xs'

/**
 * The composer's model name and, when the provider reports usage that meters
 * this model, its quota: the name becomes a button with a ring of the 5-hour
 * window's used share (no ring without that window). Hover: a summary;
 * click: every window and money figure. Without usage it is a plain label.
 */
export function ComposerProviderUsage({
  label,
  title,
  isForeground = true,
}: {
  label: string
  title?: string
  /** False while the thread is hidden: the portaled popover and tooltip close. */
  isForeground?: boolean
}) {
  const t = useT()
  const ctx = useTokenUsageContext()
  const resetText = usePlanResetText()
  const formatAmount = useFormatAmount()
  const [open, setOpenState] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const setOpen = (next: boolean) => {
    if (next && !open) ctx?.onPlanUsageOpen?.()
    setOpenState(next)
  }

  const planUsage = ctx?.planUsage
  const providerId = ctx?.providerId
  // Only the part of the usage that meters THIS model, on every surface.
  const modelUsage = planUsage
    ? usageForModel(providerId, planUsage, { free: ctx?.modelFree })
    : undefined
  const windows = modelUsage?.windows ?? []
  const amounts = modelUsage?.amounts ?? []
  const balanceNote = modelUsage?.balanceNote

  const hasUsage = windows.length > 0 || amounts.length > 0 || !!balanceNote
  // Closed while hidden or while there is no button, so neither pop-up comes
  // back by itself.
  useEffect(() => {
    if (isForeground && hasUsage) return
    setOpenState(false)
    setTooltipOpen(false)
  }, [isForeground, hasUsage])

  if (!modelUsage || !hasUsage) {
    return (
      <span
        className={cn(LABEL_CLASS, 'text-foreground')}
        data-testid="composer-effort-model"
        title={title}
      >
        {label}
      </span>
    )
  }

  const fiveHour = windows.find((w) => w.kind === 'five_hour' && !w.subject)
  // Reset countdowns are minute-grained; a render-time clock is fresh enough.
  const now = Date.now()
  const shareFound = windows.find((w) => w.share)
  const shareWindow = shareFound && shareWindowAt(shareFound, now)
  // Read from the model's whole usage, not the summary: a summary may leave a
  // figure out, and a used-up limit still fails the request.
  const limitReached = shareWindow ? isWindowExhausted(shareWindow) : isUsageExhausted(modelUsage)

  // Hover: the 5-hour window alone when there is one; otherwise the
  // most-used window (soonest reset breaking a tie) and the provider's
  // one-line summary of the money figures.
  const headlineWindow = [...windows].sort(
    (a, b) =>
      b.usedPercent - a.usedPercent ||
      (a.resetsAt ?? Number.POSITIVE_INFINITY) -
        (b.resetsAt ?? Number.POSITIVE_INFINITY),
  )[0]
  const quotaWindows = [fiveHour ?? headlineWindow].filter(
    (w): w is NonNullable<typeof w> => !!w,
  )
  const quotaLines = quotaWindows.map((w) => ({
    key: `${w.kind}-${w.subject ?? ''}`,
    title: t('tokenUsage.windowUsed', {
      pct: w.usedPercent.toFixed(0),
      window: t(windowLabelKey(w, false)),
    }),
    reset: resetText(w.resetsAt, now),
  }))
  const moneyLine = fiveHour ? '' : (usageSummary(providerId, modelUsage).amounts ?? [])
    .map((a) =>
      t('tokenUsage.amountSummary', {
        label: t(amountLabelKey(a)),
        amount: formatAmount(a),
      }),
    )
    .join(' · ')

  // One tooltip: with a summary to show, `title` goes into it.
  const summary = quotaLines.length > 0 || Boolean(moneyLine)

  const triggerLabel =
    fiveHour
      ? t('tokenUsage.providerUsageFiveHourUsed', {
          model: label,
          pct: fiveHour.usedPercent.toFixed(0),
        })
      : t('tokenUsage.providerUsage', { model: label })

  return (
    <Popover open={open && isForeground} onOpenChange={setOpen}>
      <Tooltip open={tooltipOpen && isForeground} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={cn(
                'flex h-6 cursor-pointer select-none items-center gap-1.5 rounded-lg px-2 transition-colors',
                'hover:bg-highlight data-[state=open]:bg-highlight',
                limitReached
                  ? 'text-destructive'
                  : 'text-foreground hover:text-accent-foreground',
              )}
              aria-label={
                limitReached
                  ? t('tokenUsage.withLimitReached', { label: triggerLabel })
                  : triggerLabel
              }
              data-limit-reached={limitReached || undefined}
              data-testid="composer-provider-usage"
            >
              <span
                className={LABEL_CLASS}
                data-testid="composer-effort-model"
                title={summary ? undefined : title}
              >
                {label}
              </span>
              {fiveHour && (
                <UsageRing
                  fillPercent={fiveHour.usedPercent}
                  level={usedPercentLevel(fiveHour.usedPercent)}
                  limitReached={limitReached}
                  testId="composer-provider-usage-ring"
                />
              )}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        {!open && summary && (
          <TooltipContent
            side="bottom"
            align="end"
            className="text-xs"
            data-testid="composer-provider-usage-tooltip"
          >
            {quotaLines.map((line) => (
              <div key={line.key} className="[&+&]:mt-1.5">
                <div
                  className="font-medium tabular-nums"
                  data-testid="composer-plan-tooltip-line"
                >
                  {line.title}
                </div>
                {line.reset && (
                  <div
                    className="tabular-nums text-tooltip-muted-foreground"
                    data-testid="composer-plan-tooltip-reset"
                  >
                    {line.reset}
                  </div>
                )}
              </div>
            ))}
            {moneyLine && (
              <div
                className={cn('tabular-nums', quotaLines.length > 0 ? 'mt-1.5 text-tooltip-muted-foreground' : 'font-medium')}
                data-testid="composer-money-tooltip-line"
              >
                {moneyLine}
              </div>
            )}
            {title && (
              <div
                className="mt-1.5 whitespace-pre-line tabular-nums text-tooltip-muted-foreground"
                data-testid="composer-model-tooltip-line"
              >
                {title}
              </div>
            )}
          </TooltipContent>
        )}
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        className="w-auto min-w-[min(20rem,calc(100vw_-_2rem))] max-w-[calc(100vw-2rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-0 text-[13px] font-normal leading-5"
        data-testid="composer-provider-usage-popover"
      >
        {shareWindow?.share ? (
          <ShareBalance
            share={shareWindow.share}
            isBudget={shareWindow.subject === 'shared_budget'}
            usedPercent={shareWindow.usedPercent}
            isUsedUp={isWindowExhausted(shareWindow)}
            reset={resetText(shareWindow.resetsAt, now)}
          />
        ) : (
          <div
            className="space-y-3 px-4 py-3.5"
            data-testid="composer-plan-usage"
          >
            <div className="text-muted-foreground">
              {planUsage?.planName
                ? t('tokenUsage.planUsageLimitsNamed', {
                    plan: planUsage.planName,
                  })
                : windows.length > 0
                  ? t('tokenUsage.planUsageLimits')
                  : t('tokenUsage.credits')}
            </div>
            {windows.map((w) => {
              const name = t(windowLabelKey(w, false))
              const reset = resetText(w.resetsAt, now)
              const percent = t('tokenUsage.percent', {
                pct: w.usedPercent.toFixed(0),
              })
              // Used up: the row goes red — name, reset, figure and bar.
              const exhausted = isWindowExhausted(w)
              const rowKey = `${w.kind}-${w.subject ?? 'plan'}`
              const testId = `composer-plan-window-${w.kind}${w.subject ? `-${w.subject}` : ''}`
              const figureClass = cn(
                'tabular-nums',
                exhausted ? 'font-medium' : 'text-muted-foreground',
              )
              return (
                <div
                  key={rowKey}
                  className={cn('space-y-1.5', exhausted && 'text-destructive')}
                  data-exhausted={exhausted || undefined}
                  data-testid={testId}
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span>{name}</span>
                    <span className={figureClass}>
                      {reset ? `${reset}  ${percent}` : percent}
                    </span>
                  </div>
                  <ProgressBar
                    pct={w.usedPercent}
                    tone={exhausted ? 'destructive' : 'normal'}
                    label={name}
                  />
                </div>
              )
            })}
            {balanceNote ? (
              <div className="space-y-0.5" data-testid="composer-plan-balance-note">
                <div className="flex items-baseline justify-between gap-3">
                  <span>{t('tokenUsage.amount.balance')}</span>
                  <span className="flex items-center gap-1 tabular-nums text-muted-foreground">
                    {t('tokenUsage.notAvailable')}
                    {/* Why the balance is missing sits one click away, not
                        inline — it is long and rarely needed twice. */}
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          className="cursor-pointer rounded-full hover:text-foreground"
                          aria-label={t('tokenUsage.balanceNote.help')}
                          data-testid="composer-plan-balance-help"
                        >
                          <HelpCircleIcon className="size-3.5" />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent
                        side="top"
                        align="end"
                        className="w-64 p-2 text-xs text-muted-foreground"
                        data-testid="composer-plan-balance-help-content"
                      >
                        {t(balanceNoteKey(balanceNote))}
                      </PopoverContent>
                    </Popover>
                  </span>
                </div>
              </div>
            ) : null}
            {amounts.map((a) => {
              // A balance or limit at or below zero: the row goes red.
              const exhausted = isAmountExhausted(a)
              return (
                <div
                  key={`${a.kind}-${a.period ?? ''}`}
                  className={cn(
                    'flex items-baseline justify-between gap-3',
                    exhausted && 'text-destructive',
                  )}
                  data-exhausted={exhausted || undefined}
                  data-testid={`composer-plan-amount-${a.kind}${a.period ? `-${a.period}` : ''}`}
                >
                  <span>{t(amountLabelKey(a))}</span>
                  <span className={cn('tabular-nums', exhausted && 'font-medium')}>
                    {formatAmount(a)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
