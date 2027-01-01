/** Contract: what a person is told before and after they use somebody's models (F-47). */
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { needsAgreement } from '../../modelShare/consumer/sharedProvidersState'
import type { ShareAsk } from '../../modelShare/invite/inviteBody'
import { systemText } from '../../modelShare/thisComputer'
import type { ShareSystem } from '../../modelShare/wire'
import { allowanceNameKey } from '../modelSharing/allowance'
import { askNames } from '../modelSharing/askTexts'
import { money } from '../modelSharing/sharingFormat'

const TRUST_KEYS: readonly MessageKey[] = [
  'settings.models.shared.trustProcess',
  'settings.models.shared.trustAlter',
  'settings.models.shared.trustAdvice',
  'settings.models.shared.trustRelay',
  'settings.models.shared.trustRunning',
]

export function TrustParagraphs({ name }: { name: string }) {
  const t = useT()
  return (
    <>
      {TRUST_KEYS.map(key => (
        <p key={key}>{t(key, { name })}</p>
      ))}
    </>
  )
}

/**
 * What the sharer asks for beside the person's name, where that takes their
 * agreement: a tick of its own, never set beforehand.
 */
export function AskedInfo({ name, asks, cannotTell, system, agreed, disabled, onAgree }: {
  name: string
  asks: readonly ShareAsk[]
  cannotTell: readonly ShareAsk[]
  /** As it is going to be sent. */
  system: ShareSystem | null
  agreed: boolean
  disabled: boolean
  onAgree: (yes: boolean) => void
}) {
  const t = useT()
  if (cannotTell.length > 0) {
    return (
      <p role="alert" className="text-destructive text-sm" data-testid="shared-asks-cannot">
        {t('settings.models.shared.asksCannot', { items: askNames(cannotTell, t) })}
      </p>
    )
  }
  if (!needsAgreement(asks)) return null
  const hints: Record<ShareAsk, string | null> = {
    system: system && systemText(system),
    device: t('settings.models.shared.asksDevice', { name }),
    country: t('settings.models.shared.asksWhere'),
    ip: t('settings.models.shared.asksWhere'),
  }
  return (
    <section className="flex flex-col gap-3 rounded-lg border px-4 py-3.5 text-sm" data-testid="shared-asks">
      <h3 className="font-medium">{t('settings.models.shared.asksTitle', { name })}</h3>
      <ul className="flex flex-col gap-2">
        {asks.map(ask => (
          <li key={ask} className="grid items-baseline gap-x-4 sm:grid-cols-[10rem_minmax(0,1fr)]" data-testid={`shared-asks-${ask}`}>
            <div>{askNames([ask], t)}</div>
            <p className="text-muted-foreground text-xs">{hints[ask]}</p>
          </li>
        ))}
      </ul>
      <p id="shared-asks-note" className="text-muted-foreground text-xs">{t('settings.models.shared.asksNote', { name })}</p>
      <label className="flex cursor-pointer items-start gap-2 font-medium">
        <input
          type="checkbox"
          checked={agreed}
          disabled={disabled}
          onChange={event => onAgree(event.target.checked)}
          aria-describedby="shared-asks-note"
          className="mt-0.5 size-4 shrink-0 rounded border-input accent-primary"
          data-testid="shared-asks-agree"
        />
        {t('settings.models.shared.asksAgree', { name })}
      </label>
    </section>
  )
}

/** The allowance's name, when it has one, and its amount, in a line; a budget has its amount alone. */
export function AllowanceLine({ units, isBudget }: { units: number; isBudget: boolean }) {
  const t = useT()
  const locale = useLocale()
  const nameKey = isBudget ? null : allowanceNameKey(units)
  return (
    <span>
      {nameKey ? <><span>{t(nameKey)}</span> · </> : null}
      <span>{t(isBudget ? 'settings.models.shared.budgetAmount' : 'settings.models.shared.allowanceAmount', { amount: money(units, locale) })}</span>
    </span>
  )
}
