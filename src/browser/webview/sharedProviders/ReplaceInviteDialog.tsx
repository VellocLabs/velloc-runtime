/**
 * Contract: gives a shared provider the new invite its sharer sent (F-47).
 * The provider stays, so sessions keep their model; the old place is let go
 * only once the new invite was taken.
 */
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { AddOutcome } from '../../modelShare/consumer/sharedProvidersState'
import { isDisplayText } from '../../modelShare/invite/inviteBody'
import { SHARE_NAME_MAX } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import { NameField } from '../modelSharing/fields'
import { useNow } from '../modelSharing/parts'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { InviteField, useInviteReading } from './InviteField'
import { inviteProblem, refusalText } from './sharedTexts'
import { askSharedProviders } from './useSharedProviders'

export function ReplaceInviteDialog({
  id,
  sharerName,
  conn,
  labelOf,
  onClose,
}: {
  id: string
  sharerName: string
  conn: ModelSharingConnection
  labelOf: (id: string) => string | undefined
  onClose: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const words = { t, locale, now }
  const reading = useInviteReading(conn)
  const { text, preview } = reading
  const [own, setOwn] = useState('')
  const [contacting, setContacting] = useState(false)
  const [refused, setRefused] = useState<{ text: string; said: string } | null>(null)
  const readable = preview?.ok ? preview : null
  const nameNeeded = readable?.nameNeeded === true
  const ownFits = isDisplayText(own.trim(), SHARE_NAME_MAX)

  const replace = async (): Promise<void> => {
    if (!readable || contacting || (nameNeeded && !ownFits)) return
    setContacting(true)
    setRefused(null)
    const outcome = await askSharedProviders<AddOutcome>(conn, 'replaceInvite', {
      id,
      text,
      ...(nameNeeded ? { name: own.trim() } : {}),
    }).catch(() => null)
    if (outcome?.ok) return onClose()
    setContacting(false)
    setRefused({
      text,
      said: outcome
        ? refusalText(outcome, { name: readable.sharerName, severalPlaces: nameNeeded }, words)
        : t('modelSharing.actionFailed'),
    })
  }

  const problem = preview && !preview.ok
    ? inviteProblem(preview, preview.providerId === undefined ? undefined : labelOf(preview.providerId), words)
    : refused?.text === text ? refused.said : null
  return (
    <Dialog open onOpenChange={open => { if (!open && !contacting) onClose() }}>
      <DialogContent data-testid="shared-replace-dialog">
        <form
          className="flex flex-col gap-4"
          onSubmit={event => {
            event.preventDefault()
            void replace()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('settings.models.shared.replaceTitle')}</DialogTitle>
            <DialogDescription>{t('settings.models.shared.replaceHint', { name: sharerName })}</DialogDescription>
          </DialogHeader>
          <InviteField reading={reading} hint="" problem={problem} disabled={contacting} autoFocus />
          {nameNeeded ? (
            <NameField
              label={t('settings.models.shared.yourNameLabel')}
              hint={t('settings.models.shared.yourNameHint', { name: sharerName })}
              value={own}
              onChange={setOwn}
              problem={own.trim() !== '' && !ownFits ? t('settings.models.shared.yourNameTooLong') : null}
              testId="shared-your-name"
            />
          ) : null}
          <DialogFooter className="items-center">
            <span role="status" className="mr-auto text-muted-foreground text-sm">
              {contacting ? t('settings.models.shared.contacting', { name: sharerName }) : null}
            </span>
            <Button type="button" variant="outline" size="sm" disabled={contacting} onClick={onClose} data-testid="shared-replace-cancel">
              {t('settings.models.cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!readable || contacting || (nameNeeded && !ownFits)}
              data-testid="shared-replace-confirm"
            >
              {t('settings.models.shared.replaceConfirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
