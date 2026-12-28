/** Contract: what a person is told before and after they use somebody's models (F-47). */
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { systemText, thisComputer } from '../../modelShare/thisComputer'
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

/** What the sharer is told about this computer beside the person's name. */
export function SystemNote({ name }: { name: string }) {
  const t = useT()
  const system = thisComputer()
  if (!system) return null
  return (
    <p className="text-muted-foreground text-xs" data-testid="shared-system-note">
      {t('settings.models.shared.systemSent', { name, system: systemText(system) })}
    </p>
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
