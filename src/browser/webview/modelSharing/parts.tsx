/** Contract: the small pieces the sharing screen's groups are made of (F-47). */
import { ChevronRightIcon } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SelectContent, SelectItem, SelectRoot, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

import { PEOPLE_LIMIT_MAX } from '../../modelShare/sharer/limits'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'
import type { SharerView } from '../../modelShare/sharer/sharerView'
import { money, typedAmount, UNITS_PER_DOLLAR, unitsOf } from './sharingFormat'

/** Why nobody more can be invited: the person's own limit, or the most there can be. */
export const roomProblem = ({ rules, people }: SharerView, t: TranslateFn): string =>
  people.count >= PEOPLE_LIMIT_MAX
    ? t('modelSharing.people.inviteAtMax', { max: PEOPLE_LIMIT_MAX })
    : t('modelSharing.people.inviteAtLimit')

/** What came of an action that did not work; nothing while `failed` is null. */
export function ActFailure({ failed, sharing }: { failed: string | null; sharing: SharerView }) {
  const t = useT()
  if (failed === null) return null
  return (
    <p role="alert" className="text-destructive text-xs" data-testid="model-sharing-failure">
      {failed === 'people_limit'
        ? roomProblem(sharing, t)
        : t(failed === 'price_needed' ? 'modelSharing.models.priceNeeded' : 'modelSharing.actionFailed')}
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

export function Fold({ title, children, testId, className }: { title: string; children: ReactNode; testId?: string; className?: string }) {
  return (
    <Collapsible className={className}>
      <CollapsibleTrigger
        className="group flex items-center gap-1.5 rounded-sm py-1 text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:focus-ring"
        data-testid={testId}
      >
        <ChevronRightIcon aria-hidden className="size-4 transition-transform group-data-[state=open]:rotate-90 rtl:-scale-x-100" />
        {title}
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">{children}</CollapsibleContent>
    </Collapsible>
  )
}

/** How much of `limit` is used; full and over it, in the warning colour. */
export function UseBar({ used, limit, text, title }: { used: number; limit: number; text: string; title?: string }) {
  const full = used >= limit
  const share = limit > 0 ? Math.min(100, (used / limit) * 100) : 100
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" title={title}>
      <div
        role="progressbar"
        aria-label={text}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
        aria-valuetext={text}
        className="h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-muted"
      >
        <div className={cn('h-full rounded-full', full ? 'bg-warning' : 'bg-primary')} style={{ width: `${share}%` }} />
      </div>
      <span className={cn('text-xs tabular-nums', full ? 'text-warning' : 'text-muted-foreground')}>{text}</span>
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

/** One dollar amount: the label, the field, and what is wrong with it. */
export function AmountField({
  label,
  value,
  onChange,
  invalid,
  testId,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  /** The sentence under the field, once there is something wrong with it. */
  invalid: string | null
  testId: string
}) {
  const id = useId()
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium text-sm">
        {label}
      </label>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={event => onChange(event.target.value)}
        aria-invalid={invalid !== null}
        aria-describedby={invalid ? `${id}-error` : undefined}
        data-testid={testId}
      />
      {invalid ? (
        <p id={`${id}-error`} role="alert" className="text-destructive text-xs">
          {invalid}
        </p>
      ) : null}
    </div>
  )
}

/** A limit picked from round amounts, or typed in a dialog of its own. */
export function LimitSelect({
  value,
  presets,
  amountKey,
  title,
  customLabel,
  onPick,
  testId,
}: {
  value: number
  /** In dollars. */
  presets: readonly number[]
  amountKey: Extract<MessageKey, 'modelSharing.allowance.amount' | 'modelSharing.limits.totalAmount'>
  title: string
  customLabel: string
  onPick: (units: number) => void
  testId: string
}) {
  const t = useT()
  const locale = useLocale()
  const [draft, setDraft] = useState<string | null>(null)
  const amounts = [...new Set([...presets.map(preset => preset * UNITS_PER_DOLLAR), value])].sort((a, b) => a - b)
  const units = draft === null ? null : unitsOf(draft)
  return (
    <>
      <ChoiceSelect
        value={String(value)}
        label={title}
        testId={testId}
        choices={[
          ...amounts.map(amount => ({ value: String(amount), label: t(amountKey, { amount: money(amount, locale) }) })),
          { value: 'custom', label: t('modelSharing.limits.custom') },
        ]}
        onChange={picked => (picked === 'custom' ? setDraft(typedAmount(value)) : onPick(Number(picked)))}
      />
      <Dialog open={draft !== null} onOpenChange={open => (open ? undefined : setDraft(null))}>
        <DialogContent aria-describedby={undefined} data-testid={`${testId}-dialog`}>
          <form
            className="flex flex-col gap-4"
            onSubmit={event => {
              event.preventDefault()
              if (units === null) return
              setDraft(null)
              onPick(units)
            }}
          >
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
            </DialogHeader>
            <AmountField
              label={customLabel}
              value={draft ?? ''}
              onChange={setDraft}
              invalid={units === null ? t('modelSharing.limits.customInvalid') : null}
              testId={`${testId}-amount`}
            />
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setDraft(null)}>
                {t('modelSharing.cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={units === null} data-testid={`${testId}-save`}>
                {t('modelSharing.save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
