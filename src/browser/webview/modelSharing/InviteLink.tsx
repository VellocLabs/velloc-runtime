/**
 * Contract: what a dialog shows once it made a link, and the dialog that gives
 * a person's next computer its link (F-47). It is copied only when asked for,
 * and lets whoever holds it join, so it is never drawn in full.
 */
import { LinkIcon } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { PersonView, SharerView } from '../../modelShare/sharer/sharerView'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { CopyButton, copyOut, messageOf, useCopyResult } from './copying'
import { Hint } from './fields'
import { ActFailure } from './parts'
import { day } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

/** What an action that makes or reads an invite answers. */
export type InviteLinkAnswer = { inviteId: string; useBy: number; link: string }

const masked = (link: string): string => `${link.slice(0, link.lastIndexOf('.') + 1)}${'•'.repeat(12)}`

export function InviteLinkView({
  made,
  places,
  from,
  conn,
  now,
  onDone,
}: {
  made: InviteLinkAnswer
  places: number
  from: string
  conn: ModelSharingConnection
  now: number
  onDone: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const [result, copy] = useCopyResult()
  const date = day(made.useBy, now, locale)
  const resultOf = (what: string): boolean | null => (result?.of === what ? result.ok : null)
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="model-sharing-invite-created">
      <DialogHeader>
        <DialogTitle>{t('modelSharing.invite.createdTitle')}</DialogTitle>
        <DialogDescription>
          {places > 1
            ? t('modelSharing.invite.createdBodyPlaces', { count: places, date })
            : t('modelSharing.invite.createdBody', { date })}
        </DialogDescription>
      </DialogHeader>
      <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/40 p-1.5 ps-3">
        <LinkIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm" title={t('modelSharing.invite.linkAria')} data-testid="model-sharing-invite-link">
          {masked(made.link)}
        </span>
        <CopyButton
          autoFocus
          label={t('modelSharing.invite.copyLink')}
          result={resultOf('link')}
          onClick={() => void copy('link', () => copyOut(conn, made.link))}
          data-testid="model-sharing-invite-copy"
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-4">
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
          <span className="font-medium text-sm">{t('modelSharing.invite.messageTitle')}</span>
          <Hint>{t('modelSharing.invite.messageHint')}</Hint>
        </div>
        <CopyButton
          label={t('modelSharing.invite.copyMessage')}
          result={resultOf('message')}
          onClick={() => void copy('message', () => copyOut(conn, messageOf(made.link, from, t)))}
          data-testid="model-sharing-invite-copy-message"
        />
      </div>
      <DialogFooter className="items-center">
        <p className="me-auto text-muted-foreground text-xs">{t('modelSharing.invite.createdNote')}</p>
        <Button size="sm" onClick={onDone} data-testid="model-sharing-invite-done">
          {t('modelSharing.invite.done')}
        </Button>
      </DialogFooter>
    </div>
  )
}

/** Another computer for the same person. */
export function NewInviteDialog({
  person,
  sharing,
  conn,
  now,
  onClose,
}: {
  person: PersonView
  sharing: SharerView
  conn: ModelSharingConnection
  now: number
  onClose: () => void
}) {
  const t = useT()
  const { act, failed } = useSharingAct(conn)
  /** From the press until it was refused or its link is shown. */
  const [submitting, setSubmitting] = useState(false)
  const [made, setMade] = useState<InviteLinkAnswer | null>(null)
  // As it was when the dialog opened: making the invite changes it.
  const [{ name, standing }] = useState(person)
  const stops: MessageKey | null = standing === 'active' ? 'modelSharing.reissue.bodyUsed' : standing === 'invited' ? 'modelSharing.reissue.bodyUnused' : null
  const create = async (): Promise<void> => {
    setSubmitting(true)
    const answer = await act<InviteLinkAnswer>('inviteAgain', { id: person.id })
    if (answer) setMade(answer)
    setSubmitting(false)
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent className="max-w-xl" data-testid="model-sharing-reinvite-dialog">
        {made ? (
          <InviteLinkView made={made} places={1} from={sharing.sharerName} conn={conn} now={now} onDone={onClose} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('modelSharing.reissue.title', { name })}</DialogTitle>
              <DialogDescription className="flex flex-col gap-2">
                {stops ? <span>{t(stops)}</span> : null}
                <span>{t('modelSharing.reissue.keeps', { name })}</span>
              </DialogDescription>
            </DialogHeader>
            <ActFailure failed={failed} />
            <DialogFooter>
              <Button variant="outline" size="sm" autoFocus onClick={onClose}>
                {t('modelSharing.cancel')}
              </Button>
              <Button size="sm" disabled={submitting} onClick={() => void create()} data-testid="model-sharing-reinvite-create">
                {t('modelSharing.reissue.confirm')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
