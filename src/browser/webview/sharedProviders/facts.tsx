/** Contract: what a person is told before and after they use somebody's models (F-47). */
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { allowanceNameKey } from '../modelSharing/allowance'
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

/** The allowance's name, when it has one, and its amount. */
export function AllowanceLines({ units }: { units: number }) {
  const t = useT()
  const locale = useLocale()
  const nameKey = allowanceNameKey(units)
  return (
    <div>
      {nameKey ? <div>{t(nameKey)}</div> : null}
      <div className={nameKey ? 'text-muted-foreground' : undefined}>
        {t('settings.models.shared.allowanceAmount', { amount: money(units, locale) })}
      </div>
    </div>
  )
}
