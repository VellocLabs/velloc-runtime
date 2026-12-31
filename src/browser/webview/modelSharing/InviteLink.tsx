/**
 * Contract: what a dialog shows once it made a link, and the dialog that gives
 * a person's next computer its link (F-47). It is copied only when asked for,
 * and lets whoever holds it join, so it is never drawn in full.
 */
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { ComputerView, PersonView, SharerView } from '../../modelShare/sharer/sharerView'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { CopyButton, copyOut, messageOf, useCopyResult } from './copying'
import { ActFailure, DIALOG_CLASS } from './parts'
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
    <div className="flex min-w-0 flex-col gap-3.5" data-testid="model-sharing-invite-created">
      <DialogHeader>
        <DialogTitle>{t('modelSharing.invite.createdTitle')}</DialogTitle>
        <DialogDescription>
          {places > 1
            ? t('modelSharing.invite.createdBodyPlaces', { count: places, date })
            : t('modelSharing.invite.createdBody', { date })}
        </DialogDescription>
      </DialogHeader>
      <div
        className="rounded-[10px] border bg-muted/40 px-3 py-2.5 text-[13px] [overflow-wrap:anywhere]"
        title={t('modelSharing.invite.linkAria')}
        data-testid="model-sharing-invite-link"
      >
        <span className="whitespace-pre-line">{messageOf(masked(made.link), from, t)}</span>
      </div>
      <DialogFooter>
        <CopyButton
          label={t('modelSharing.invite.copyLink')}
          result={resultOf('link')}
          onClick={() => void copy('link', () => copyOut(conn, made.link))}
          data-testid="model-sharing-invite-copy"
        />
        <CopyButton
          autoFocus
          variant="default"
          label={t('modelSharing.invite.copyMessage')}
          result={resultOf('message')}
          onClick={() => void copy('message', () => copyOut(conn, messageOf(made.link, from, t)))}
          data-testid="model-sharing-invite-copy-message"
        />
        <Button variant="outline" size="sm" onClick={onDone} data-testid="model-sharing-invite-done">
          {t('modelSharing.invite.done')}
        </Button>
      </DialogFooter>
    </div>
  )
}

/** Another computer for the same person, in the place of `computer`. */
export function NewInviteDialog({
  person,
  computer,
  sharing,
  conn,
  now,
  onClose,
}: {
  person: PersonView
  computer: ComputerView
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
  const [{ name, standing }] = useState({ name: person.name, standing: computer.standing })
  const stops: MessageKey | null = standing === 'active' ? 'modelSharing.reissue.bodyUsed' : standing === 'invited' ? 'modelSharing.reissue.bodyUnused' : null
  const create = async (): Promise<void> => {
    setSubmitting(true)
    const answer = await act<InviteLinkAnswer>('inviteAgain', { id: computer.id })
    if (answer) setMade(answer)
    setSubmitting(false)
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent className={DIALOG_CLASS} data-testid="model-sharing-reinvite-dialog">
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
