/** Contract: the small pieces the sharing screen's groups are made of (F-47). */
import { ChevronRightIcon } from 'lucide-react'
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui'
import { useEffect, useId, useState, type ReactNode } from 'react'

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { SelectContent, SelectItem, SelectRoot, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

import { PEOPLE_LIMIT_MAX, SHARES_MAX } from '../../modelShare/sharer/limits'
import { useT } from '../i18n'

/** What came of an action that did not work; nothing while `failed` is null. */
export function ActFailure({ failed }: { failed: string | null }) {
  const t = useT()
  if (failed === null) return null
  return (
    <p role="alert" className="text-destructive text-xs" data-testid="model-sharing-failure">
      {failed === 'people_limit'
        ? t('modelSharing.people.inviteAtMax', { max: PEOPLE_LIMIT_MAX })
        : failed === 'share_limit' ? t('modelSharing.shares.atMax', { max: SHARES_MAX })
        : failed === 'no_prices' ? t('modelSharing.models.noPrices')
        : t('modelSharing.actionFailed')}
    </p>
  )
}

/** The current unix second, renewed every half minute. */
export function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** The one column of the sharer's dialogs; a title ends before the X in the corner. */
export const DIALOG_CLASS = 'max-h-[calc(100vh-2rem)] w-[calc(100%-2rem)] max-w-[520px] grid-cols-[minmax(0,1fr)] gap-3.5 overflow-y-auto rounded-2xl p-5 [&_[data-slot=dialog-title]]:text-[17px] [&_[data-slot=dialog-title]]:leading-snug [&_[data-slot=dialog-title]]:pe-6 [&_[data-slot=dialog-header]]:text-start'

export function Fold({ title, titleId, children, testId, className, open, onOpenChange }: {
  title: string
  /** Given, what is inside can be named by the title. */
  titleId?: string
  children: ReactNode
  testId?: string
  className?: string
  /** Given, the reader opens and closes it. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  return (
    <Collapsible className={className} open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger
        id={titleId}
        className="group flex items-start gap-1.5 rounded-sm py-1 pe-1.5 text-start text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:focus-ring"
        data-testid={testId}
      >
        <ChevronRightIcon aria-hidden className="mt-0.5 size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90 rtl:-scale-x-100" />
        {title}
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">{children}</CollapsibleContent>
    </Collapsible>
  )
}

/** How much of `limit` is used; full and over it, in the warning colour. */
export function UseBar({ used, limit, text }: { used: number; limit: number; text: string }) {
  const full = used >= limit
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Meter used={used} limit={limit} text={text} className={cn('h-1.5 min-w-24 flex-1', full ? '[&>div]:bg-warning' : '[&>div]:bg-primary')} />
      <span className={cn('text-xs tabular-nums', full ? 'text-warning' : 'text-muted-foreground')}>{text}</span>
    </div>
  )
}

/** The bar alone; `text` says it to a screen reader. */
export function Meter({ used, limit, text, className }: { used: number; limit: number; text: string; className?: string }) {
  const share = limit > 0 ? Math.min(100, (used / limit) * 100) : 100
  return (
    <div
      role="progressbar"
      aria-label={text}
      aria-valuemin={0}
      aria-valuemax={limit}
      aria-valuenow={Math.min(used, limit)}
      aria-valuetext={text}
      className={cn('overflow-hidden rounded-full bg-muted', className)}
    >
      <div className="h-full rounded-full" style={{ width: `${share}%` }} />
    </div>
  )
}

export type Choice = { value: string; label: string; detail?: string }

export function ChoiceSelect({
  id,
  value,
  choices,
  onChange,
  label,
  testId,
  disabled,
  className,
}: {
  id?: string
  value: string
  choices: readonly Choice[]
  onChange: (value: string) => void
  /** The accessible name, where no visible label points at it. */
  label?: string
  testId: string
  disabled?: boolean
  className?: string
}) {
  return (
    <SelectRoot value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} size="sm" aria-label={label} className={className} data-testid={testId}>
        <SelectValue>{choices.find(choice => choice.value === value)?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        {choices.map(choice => (
          <SelectItem key={choice.value} value={choice.value} data-testid={`${testId}-${choice.value}`}>
            <span className="flex flex-col">
              <span>{choice.label}</span>
              {choice.detail ? <span className="text-muted-foreground text-xs">{choice.detail}</span> : null}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </SelectRoot>
  )
}

/** One of a few, all of them in view, side by side in one frame that is as wide as they are. */
export function Segments({ label, hint, value, choices, onChange, testId, children }: {
  label: string
  hint: string | null
  value: string
  choices: readonly Choice[]
  onChange: (value: string) => void
  testId: string
  /** What the choice made opens below. */
  children?: ReactNode
}) {
  const id = useId()
  const hintId = useId()
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span id={id} className="font-semibold text-sm">{label}</span>
      <RadioGroupPrimitive.Root
        value={value}
        onValueChange={onChange}
        aria-labelledby={id}
        aria-describedby={hint ? hintId : undefined}
        className="flex max-w-full flex-wrap gap-0.5 self-start rounded-lg border p-0.5"
        data-testid={testId}
      >
        {choices.map(choice => (
          <RadioGroupPrimitive.Item
            key={choice.value}
            value={choice.value}
            className="min-h-[26px] rounded-md px-[11px] py-0.5 text-sm outline-none transition-colors hover:bg-highlight focus-visible:focus-ring data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground"
            data-testid={`${testId}-${choice.value}`}
          >
            {choice.label}
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
      {children}
      {hint ? <span id={hintId} className="text-muted-foreground text-xs">{hint}</span> : null}
    </div>
  )
}
