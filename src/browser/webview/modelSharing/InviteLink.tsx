/**
 * Contract: what a dialog shows once it made a link, and the dialog that gives
 * a person's next computer its link (F-47). A new link is copied at once. It
 * lets whoever holds it join, so it is never drawn in full.
 */
import { CheckIcon, CircleAlertIcon, LinkIcon } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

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
export type MadeLink = InviteLinkAnswer & { copied: boolean }

const masked = (link: string): string => `${link.slice(0, link.lastIndexOf('.') + 1)}${'•'.repeat(12)}`

export function InviteLinkView({
  made,
  places,
  from,
  conn,
  now,
  onDone,
}: {
  made: MadeLink
  places: number
  from: string
  conn: ModelSharingConnection
  now: number
  onDone: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const [result, copy] = useCopyResult()
  /** Whether the link is on the clipboard as far as is known here. */
  const [copied, setCopied] = useState(made.copied)
  const date = day(made.useBy, now, locale)
  const resultOf = (what: string): boolean | null => (result?.of === what ? result.ok : null)
  const Icon = copied ? CheckIcon : CircleAlertIcon
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="model-sharing-invite-created" data-copied={copied}>
      <DialogHeader>
        <DialogTitle>{t('modelSharing.invite.createdTitle')}</DialogTitle>
        <DialogDescription>
          {places > 1
            ? t('modelSharing.invite.createdBodyPlaces', { count: places, date })
            : t('modelSharing.invite.createdBody', { date })}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/40 p-1.5 ps-3">
          <LinkIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm" title={t('modelSharing.invite.linkAria')} data-testid="model-sharing-invite-link">
            {masked(made.link)}
          </span>
          <CopyButton
            label={t('modelSharing.invite.copyLink')}
            result={resultOf('link')}
            onClick={() => void copy('link', () => copyOut(conn, made.link)).then(setCopied)}
            data-testid="model-sharing-invite-copy"
          />
        </div>
        <p role="status" className={cn('flex items-center gap-1.5 text-sm', copied ? 'text-success' : 'text-destructive')}>
          <Icon aria-hidden className="size-4 shrink-0" />
          {t(copied ? 'modelSharing.invite.linkCopied' : 'modelSharing.invite.linkNotCopied')}
        </p>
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
        <Button size="sm" autoFocus onClick={onDone} data-testid="model-sharing-invite-done">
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
  const [made, setMade] = useState<MadeLink | null>(null)
  // As it was when the dialog opened: making the invite changes it.
  const [{ name, standing }] = useState(person)
  const stops: MessageKey | null = standing === 'active' ? 'modelSharing.reissue.bodyUsed' : standing === 'invited' ? 'modelSharing.reissue.bodyUnused' : null
  const create = async (): Promise<void> => {
    setSubmitting(true)
    const answer = await act<InviteLinkAnswer>('inviteAgain', { id: person.id })
    if (answer) setMade({ ...answer, copied: await copyOut(conn, answer.link) })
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
