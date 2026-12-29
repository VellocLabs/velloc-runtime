/** Contract: what a person is told before and after they use somebody's models (F-47). */
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { needsAgreement } from '../../modelShare/consumer/sharedProvidersState'
import type { ShareAsk } from '../../modelShare/invite/inviteBody'
import { systemText, thisComputer } from '../../modelShare/thisComputer'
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

/** The one line for a sharer who asks for nothing but the system. */
function SystemNote({ name }: { name: string }) {
  const t = useT()
  const system = thisComputer()
  if (!system) return null
  return (
    <p className="text-muted-foreground text-xs" data-testid="shared-system-note">
      {t('settings.models.shared.systemSent', { name, system: systemText(system) })}
    </p>
  )
}

/**
 * What the sharer asks for beside the person's name. Where that takes their
 * agreement it is a tick of its own, never set beforehand.
 */
export function AskedInfo({ name, asks, cannotTell, agreed, disabled, onAgree }: {
  name: string
  asks: readonly ShareAsk[]
  cannotTell: readonly ShareAsk[]
  agreed: boolean
  disabled: boolean
  onAgree: (yes: boolean) => void
}) {
  const t = useT()
  const locale = useLocale()
  if (cannotTell.length > 0) {
    return (
      <p role="alert" className="text-destructive text-sm" data-testid="shared-asks-cannot">
        {t('settings.models.shared.asksCannot', { items: askNames(cannotTell, t, locale) })}
      </p>
    )
  }
  if (!needsAgreement(asks)) return asks.length > 0 ? <SystemNote name={name} /> : null
  const system = thisComputer()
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
            <div>{askNames([ask], t, locale)}</div>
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

/** The allowance's name, when it has one, and its amount, in a line. */
export function AllowanceLine({ units }: { units: number }) {
  const t = useT()
  const locale = useLocale()
  const nameKey = allowanceNameKey(units)
  return (
    <span>
      {nameKey ? <><span>{t(nameKey)}</span> · </> : null}
      <span>{t('settings.models.shared.allowanceAmount', { amount: money(units, locale) })}</span>
    </span>
  )
}
