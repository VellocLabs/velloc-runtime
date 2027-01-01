/**
 * Contract: gives a shared provider the new invite its sharer sent (F-47).
 * The provider stays, so sessions keep their model; the old place is let go
 * only once the new invite was taken.
 */
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import { needsAgreement, type AddOutcome } from '../../modelShare/consumer/sharedProvidersState'
import { isDisplayText } from '../../modelShare/invite/inviteBody'
import { SHARE_NAME_MAX } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import { NameField } from '../modelSharing/fields'
import { useNow } from '../modelSharing/parts'
import { useNameDraft, usePreferredName } from '../modelSharing/proposedName'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { WideDialogContent } from '../modelSharing/WideDialog'
import { holdArrivingInvite } from './arrivingInvite'
import { AskedInfo } from './facts'
import { InviteField, useInviteReading } from './InviteField'
import { inviteProblem, refusalText } from './sharedTexts'
import { StartOverButton } from './StartOverButton'
import { askSharedProviders } from './useSharedProviders'

export function ReplaceInviteDialog({
  id,
  sharerName,
  conn,
  labelOf,
  arrivedText,
  fromClipboard = false,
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
  /** That link was only on the clipboard. */
  fromClipboard?: boolean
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
  const [own, setOwn, leaveOwn] = useNameDraft(usePreferredName())
  const [contacting, setContacting] = useState(false)
  /** The invite whose sharer may have what it asks for. */
  const [infoFor, setInfoFor] = useState('')
  const infoAgreed = infoFor !== '' && infoFor === text
  const [refused, setRefused] = useState<{ text: string; said: string; isKeyLost: boolean } | null>(null)
  useEffect(() => (contacting ? holdArrivingInvite() : undefined), [contacting])
  const readable = preview?.ok ? preview : null
  const asksMet = readable !== null && readable.cannotTell.length === 0 && (infoAgreed || !needsAgreement(readable.asks))
  const nameNeeded = readable?.nameNeeded === true
  const ownFits = isDisplayText(own.trim(), SHARE_NAME_MAX)
  const ownProblem = own.trim() === ''
    ? readable ? t('settings.models.shared.yourNameRequired') : null
    : ownFits ? null : t('settings.models.shared.yourNameTooLong')

  const replace = async (): Promise<void> => {
    if (!readable || contacting || !ownFits || !asksMet) return
    setContacting(true)
    setRefused(null)
    const outcome = await askSharedProviders<AddOutcome>(conn, 'replaceInvite', {
      id,
      text,
      name: own.trim(),
      infoAgreed,
    }).catch(() => null)
    if (outcome?.ok) return (onReplaced ?? onClose)()
    setContacting(false)
    setRefused({
      text,
      said: outcome
        ? refusalText(outcome, { name: readable.sharerName, severalPlaces: nameNeeded }, words)
        : t('modelSharing.actionFailed'),
      isKeyLost: outcome?.refusal === 'key_unreadable',
    })
  }

  const problem = preview && !preview.ok
    ? inviteProblem(preview, preview.providerId === undefined ? undefined : labelOf(preview.providerId), words)
    : refused?.text === text ? refused.said : null
  const isKeyLost = preview && !preview.ok ? preview.problem === 'key_unreadable' : refused?.text === text && refused.isKeyLost
  const fromLink = arrivedText !== undefined
  const about = fromClipboard
    ? 'settings.models.shared.replaceFromClipboard'
    : fromLink ? 'settings.models.shared.replaceFromLink' : 'settings.models.shared.replaceHint'
  return (
    <Dialog open onOpenChange={open => { if (!open && !contacting) onClose() }}>
      <WideDialogContent
        data-testid="shared-replace-dialog"
        {...(arrivedText !== undefined ? { 'data-takes-invite': '' } : {})}
        onInteractOutside={event => event.preventDefault()}
        onSubmit={() => void replace()}
        header={
          <DialogHeader>
            <DialogTitle>{t('settings.models.shared.replaceTitle')}</DialogTitle>
            <DialogDescription>{t(about, { name: sharerName })}</DialogDescription>
          </DialogHeader>
        }
        footer={
          <>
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
            <Button type="submit" size="sm" disabled={!asksMet || contacting || !ownFits} data-testid="shared-replace-confirm">
              {t('settings.models.shared.replaceConfirm')}
            </Button>
          </>
        }
      >
        <InviteField reading={reading} hint="" problem={problem} disabled={contacting} autoFocus={!fromLink} />
        {/* The provider goes with it, and so does what this dialog is about. */}
        {isKeyLost ? <StartOverButton conn={conn} onDone={onClose} /> : null}
        <NameField
          label={t('settings.models.shared.yourNameLabel')}
          hint={t('settings.models.shared.yourNameHint', { name: sharerName })}
          value={own}
          onChange={setOwn}
          onBlur={leaveOwn}
          problem={ownProblem}
          testId="shared-your-name"
        />
        {readable ? (
          <AskedInfo
            name={sharerName}
            asks={readable.asks}
            cannotTell={readable.cannotTell}
            system={readable.system}
            agreed={infoAgreed}
            disabled={contacting}
            onAgree={yes => setInfoFor(yes ? text : '')}
          />
        ) : null}
      </WideDialogContent>
    </Dialog>
  )
}
