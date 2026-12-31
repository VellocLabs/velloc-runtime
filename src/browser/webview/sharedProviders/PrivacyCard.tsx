/** Contract: what a person is told about their privacy before they accept an invite, and the tick it takes (F-47). */
import { Fragment } from 'react'

import { REQUEST_BASES_LIMITS } from '../../modelShare/delta/requestBases'
import { useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { Fold } from '../modelSharing/parts'

const DETAIL_KEYS: readonly MessageKey[] = [
  'sharedInvite.privacyKept',
  'sharedInvite.privacySeen',
  'sharedInvite.privacyAccount',
  'sharedInvite.privacyLimits',
  'sharedInvite.privacyRelay',
]

/** A fold at the panel's text size. */
export const PANEL_FOLD = '[&>button]:text-body [&>button>svg]:size-3.5'

/** How long the sharer's computer keeps a request in memory. */
const KEPT_MINUTES = Math.ceil(REQUEST_BASES_LIMITS.idleMs / 60_000)

export function PrivacyCard({ name, userId, system, accepted, disabled, onAccept }: {
  name: string
  /** The signed-in person's id, which the sharer gets; null: they are not signed in. */
  userId: string | null
  /** What the sharer is told of this computer, in full. */
  system: string | null
  accepted: boolean
  disabled: boolean
  onAccept: (yes: boolean) => void
}) {
  const t = useT()
  return (
    <section className="flex flex-col gap-2 rounded-[10px] border px-3.5 py-3" data-testid="shared-trust">
      <h3 className="font-semibold">{t('sharedInvite.privacyTitle')}</h3>
      <p>{t('sharedInvite.privacyBody', { name })}</p>
      <p>{t('sharedInvite.privacyFit', { name })}</p>
      <Fold title={t('sharedInvite.learnMore')} testId="shared-trust-open" className={PANEL_FOLD}>
        <ul className="list-disc ps-[18px] text-muted-foreground text-xs leading-[17px]" data-testid="shared-trust-details">
          {DETAIL_KEYS.map(key => (
            <Fragment key={key}>
              <li>{t(key, { name, minutes: KEPT_MINUTES })}</li>
              {userId !== null && key === 'sharedInvite.privacySeen' ? (
                <li className="[overflow-wrap:anywhere]" data-testid="shared-user-id-note">{t('sharedInvite.privacyUserId', { name, id: userId })}</li>
              ) : null}
              {system && key === 'sharedInvite.privacySeen' ? (
                <li data-testid="shared-system-note">{t('settings.models.shared.systemSent', { name, system })}</li>
              ) : null}
            </Fragment>
          ))}
        </ul>
      </Fold>
      <label className="flex cursor-pointer items-start gap-2 font-semibold">
        <input
          type="checkbox"
          checked={accepted}
          disabled={disabled}
          onChange={event => onAccept(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 rounded border-input accent-primary"
          data-testid="shared-risk-accept"
        />
        {t('sharedInvite.tick')}
      </label>
    </section>
  )
}
