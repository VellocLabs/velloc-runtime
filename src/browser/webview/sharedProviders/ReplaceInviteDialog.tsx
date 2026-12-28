/**
 * Contract: gives a shared provider the new invite its sharer sent (F-47).
 * The provider stays, so sessions keep their model; the old place is let go
 * only once the new invite was taken.
 */
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { AddOutcome } from '../../modelShare/consumer/sharedProvidersState'
import { isDisplayText } from '../../modelShare/invite/inviteBody'
import { SHARE_NAME_MAX } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import { NameField } from '../modelSharing/fields'
import { useNow } from '../modelSharing/parts'
import { useNameDraft } from '../modelSharing/proposedName'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { holdArrivingInvite } from './arrivingInvite'
import { SystemNote } from './facts'
import { InviteField, useInviteReading } from './InviteField'
import { inviteProblem, refusalText } from './sharedTexts'
import { askSharedProviders } from './useSharedProviders'

export function ReplaceInviteDialog({
  id,
  sharerName,
  conn,
  labelOf,
  arrivedText,
  onAddSeparately,
  onReplaced,
  onClose,
}: {
  id: string
  sharerName: string
  conn: ModelSharingConnection
  labelOf: (id: string) => string | undefined
  /** The invite of the link that opened this dialog. */
  arrivedText?: string
  /** Adds that invite as a provider of its own instead. */
  onAddSeparately?: () => void
  /** In place of `onClose`, once the new invite is in use. */
  onReplaced?: () => void
  onClose: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const words = { t, locale, now }
  const reading = useInviteReading(conn, arrivedText)
  const { text, preview } = reading
  const [own, setOwn] = useNameDraft()
  const [contacting, setContacting] = useState(false)
  const [refused, setRefused] = useState<{ text: string; said: string } | null>(null)
  useEffect(() => (contacting ? holdArrivingInvite() : undefined), [contacting])
  const readable = preview?.ok ? preview : null
  const nameNeeded = readable?.nameNeeded === true
  const ownFits = isDisplayText(own.trim(), SHARE_NAME_MAX)

  const replace = async (): Promise<void> => {
    if (!readable || contacting || !ownFits) return
    setContacting(true)
    setRefused(null)
    const outcome = await askSharedProviders<AddOutcome>(conn, 'replaceInvite', {
      id,
      text,
      name: own.trim(),
    }).catch(() => null)
    if (outcome?.ok) return (onReplaced ?? onClose)()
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
  const fromLink = arrivedText !== undefined
  return (
    <Dialog open onOpenChange={open => { if (!open && !contacting) onClose() }}>
      <DialogContent
        data-testid="shared-replace-dialog"
        {...(arrivedText !== undefined ? { 'data-takes-invite': '' } : {})}
        onInteractOutside={event => event.preventDefault()}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={event => {
            event.preventDefault()
            void replace()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('settings.models.shared.replaceTitle')}</DialogTitle>
            <DialogDescription>
              {t(fromLink ? 'settings.models.shared.replaceFromLink' : 'settings.models.shared.replaceHint', { name: sharerName })}
            </DialogDescription>
          </DialogHeader>
          <InviteField reading={reading} hint="" problem={problem} disabled={contacting} autoFocus={!fromLink} />
          <NameField
            label={t('settings.models.shared.yourNameLabel')}
            hint={t('settings.models.shared.yourNameHint', { name: sharerName })}
            value={own}
            onChange={setOwn}
            problem={own.trim() !== '' && !ownFits ? t('settings.models.shared.yourNameTooLong') : null}
            testId="shared-your-name"
          />
          <SystemNote name={sharerName} />
          <DialogFooter className="flex-wrap items-center">
            <span role="status" className="mr-auto text-muted-foreground text-sm">
              {contacting ? t('settings.models.shared.contacting', { name: sharerName }) : null}
            </span>
            {onAddSeparately ? (
              <Button type="button" variant="outline" size="sm" disabled={contacting} onClick={onAddSeparately} data-testid="shared-replace-separate">
                {t('settings.models.shared.replaceSeparate')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={contacting}
              autoFocus={fromLink}
              onClick={onClose}
              data-testid="shared-replace-cancel"
            >
              {t('settings.models.cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!readable || contacting || !ownFits}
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
