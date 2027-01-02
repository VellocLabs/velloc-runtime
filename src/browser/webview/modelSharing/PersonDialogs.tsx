/** Contract: the dialogs that ask before someone or something of the sharing screen is gone (F-47). */
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import { SHARED_PROVIDERS_CAPABILITY } from '../../modelShare/consumer/sharedProvidersState'
import type { PersonView, ShareView } from '../../modelShare/sharer/sharerView'
import { useT } from '../i18n'
import { ActFailure } from './parts'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

type DialogProps = { conn: ModelSharingConnection; onClose: () => void }

export function RemoveDialog({ person, share, conn, onClose }: DialogProps & { person: PersonView; share: ShareView | undefined }) {
  const t = useT()
  // As it was when the dialog opened: removing someone changes both.
  const [{ name, awaiting, hasLeft, relinked }] = useState({ name: person.name, awaiting: person.awaiting, hasLeft: person.standing === 'left' || person.standing === 'revoked', relinked: share && share.link !== 'lapsed' ? share.label : null })
  return (
    <ConfirmDialog
      title={t(awaiting ? 'modelSharing.approval.declineTitle' : 'modelSharing.remove.title', { name })}
      body={[
        ...(hasLeft ? [] : [t(awaiting ? 'modelSharing.approval.declineBody' : 'modelSharing.remove.body', { name })]),
        ...(relinked !== null ? [t(hasLeft ? 'modelSharing.shares.newAddress' : 'modelSharing.remove.newLink', { link: relinked, name })] : []),
      ]}
      confirm={t(awaiting ? 'modelSharing.approval.decline' : 'modelSharing.shares.deleteConfirm')}
      action="removePerson"
      id={person.id}
      conn={conn}
      onClose={onClose}
      testId="model-sharing-remove-dialog"
    />
  )
}

/** The same for one of the several computers of a person; `system`: what it is called. */
export function RemoveComputerDialog({ id, system, name, share, conn, onClose }: DialogProps & { id: string; system: string; name: string; share: ShareView }) {
  const t = useT()
  const [relinked] = useState(share.link === 'open' ? share.label : null)
  return (
    <ConfirmDialog
      title={t('modelSharing.remove.computerTitle', { system, name })}
      body={[t('modelSharing.remove.computerBody', { name }), ...(relinked !== null ? [t('modelSharing.remove.newLink', { link: relinked, name })] : [])]}
      confirm={t('modelSharing.shares.deleteConfirm')}
      action="removeComputer"
      id={id}
      conn={conn}
      onClose={onClose}
      testId="model-sharing-remove-computer-dialog"
    />
  )
}

export function DeleteShareDialog({ share, conn, onClose }: DialogProps & { share: ShareView }) {
  const t = useT()
  return (
    <ConfirmDialog
      title={t('modelSharing.shares.deleteTitle', { name: share.label })}
      body={[t('modelSharing.shares.deleteBody')]}
      confirm={t('modelSharing.shares.deleteConfirm')}
      action="deleteShare"
      id={share.id}
      conn={conn}
      onClose={onClose}
      testId="model-sharing-delete-dialog"
    />
  )
}

/**
 * For when what is stored of sharing, or this computer's key, cannot be used.
 * `newKey`: this computer gets another key by it, so its places at others go too.
 */
export function StartOverDialog({ conn, newKey, onClose }: DialogProps & { newKey: boolean }) {
  const t = useT()
  return (
    <ConfirmDialog
      title={t('modelSharing.startOver.title')}
      body={[t('modelSharing.startOver.body'), ...(newKey ? [t('modelSharing.startOver.bodyNewKey')] : [])]}
      confirm={t('modelSharing.startOver.confirm')}
      action="startOver"
      conn={conn}
      onClose={onClose}
      testId="model-sharing-start-over-dialog"
    />
  )
}

/** The same for who only uses what others share, on every channel. `onDone` in place of `onClose` once it was done. */
export function StartOverSharedDialog({ conn, onClose, onDone }: DialogProps & { onDone?: () => void }) {
  const t = useT()
  return (
    <ConfirmDialog
      title={t('modelSharing.startOver.title')}
      body={[t('settings.models.shared.startOverBody')]}
      confirm={t('modelSharing.startOver.confirm')}
      capability={SHARED_PROVIDERS_CAPABILITY}
      action="startOver"
      conn={conn}
      onClose={onClose}
      onDone={onDone}
      testId="shared-start-over-dialog"
    />
  )
}

function ConfirmDialog({
  title,
  body,
  confirm,
  action,
  id,
  capability,
  conn,
  onClose,
  onDone = onClose,
  testId,
}: DialogProps & {
  title: string
  body: readonly string[]
  confirm: string
  action: 'removePerson' | 'removeComputer' | 'deleteShare' | 'startOver'
  id?: string
  capability?: string
  onDone?: () => void
  testId: string
}) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn, false, capability)
  const run = async (): Promise<void> => {
    if (await act(action, id === undefined ? {} : { id })) onDone()
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="flex flex-col gap-2">
            {body.map(text => <span key={text}>{text}</span>)}
          </DialogDescription>
        </DialogHeader>
        <ActFailure failed={failed} />
        <DialogFooter>
          <Button variant="outline" size="sm" autoFocus onClick={onClose}>
            {t('modelSharing.cancel')}
          </Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => void run()} data-testid={`${testId}-confirm`}>
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
