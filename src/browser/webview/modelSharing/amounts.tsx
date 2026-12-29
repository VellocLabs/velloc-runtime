/** Contract: picking an amount of money in the sharing dialogs (F-47): a round one, or one that is typed. */
import { useId } from 'react'

import { Input } from '@/components/ui/input'

import { useLocale, useT } from '../i18n'
import { TIER_AMOUNTS, TIER_LABELS } from './allowance'
import { Segments } from './parts'
import { roundMoney, typedAmount, unitsOf } from './sharingFormat'

export type Preset = { value: string; units: number; label: string }
/** `pick` is the value of a preset, or `custom` for what is typed. */
export type AmountDraft = { pick: string; custom: string }

export const draftOf = (presets: readonly Preset[], units: number): AmountDraft => ({
  pick: presets.find(preset => preset.units === units)?.value ?? 'custom',
  custom: typedAmount(units),
})

/** Null: what is typed is no amount. */
export const unitsIn = (presets: readonly Preset[], { pick, custom }: AmountDraft): number | null =>
  presets.find(preset => preset.value === pick)?.units ?? unitsOf(custom)

export const NAMED_TIERS = ['light', 'regular', 'generous'] as const

/** The named daily allowances, each with its amount. */
export function useDailyPresets(): Preset[] {
  const t = useT()
  const locale = useLocale()
  return NAMED_TIERS.map(tier => {
    const units = TIER_AMOUNTS[tier]
    return { value: tier, units, label: `${t(TIER_LABELS[tier])} · ${roundMoney(units, locale)}` }
  })
}

export function AmountSegments({ label, hint, customLabel, presets, draft, onChange, testId }: {
  label: string
  hint: string
  customLabel: string
  presets: readonly Preset[]
  draft: AmountDraft
  onChange: (draft: AmountDraft) => void
  testId: string
}) {
  const t = useT()
  return (
    <Segments
      label={label}
      hint={hint}
      value={draft.pick}
      testId={testId}
      choices={[...presets, { value: 'custom', label: t('modelSharing.limits.custom') }]}
      onChange={pick => onChange({ ...draft, pick })}
    >
      {draft.pick === 'custom' ? <TypedAmount label={customLabel} draft={draft} onChange={onChange} testId={testId} /> : null}
    </Segments>
  )
}

export function TypedAmount({ label, draft, onChange, testId }: {
  label: string
  draft: AmountDraft
  onChange: (draft: AmountDraft) => void
  testId: string
}) {
  const t = useT()
  const errorId = useId()
  const wrong = unitsOf(draft.custom) === null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <label className="flex items-center gap-2 text-sm">
        {label}
        <Input
          inputMode="decimal"
          autoComplete="off"
          className="h-8 w-28"
          value={draft.custom}
          onChange={event => onChange({ ...draft, custom: event.target.value })}
          aria-invalid={wrong}
          aria-describedby={wrong ? errorId : undefined}
          data-testid={`${testId}-amount`}
        />
      </label>
      {wrong ? <p id={errorId} role="alert" className="text-destructive text-xs">{t('modelSharing.limits.customInvalid')}</p> : null}
    </div>
  )
}
