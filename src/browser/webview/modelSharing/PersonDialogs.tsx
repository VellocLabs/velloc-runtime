/** Contract: the dialogs that rename or end what one person may use, and the one that deletes a share (F-47). */
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { PersonView, SharerView, ShareView } from '../../modelShare/sharer/sharerView'
import { useT } from '../i18n'
import { NameField } from './fields'
import { ActFailure } from './parts'
import { nameProblem } from './ShareDialog'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

type DialogProps = { conn: ModelSharingConnection; onClose: () => void }

export function RenameDialog({ person, sharing, conn, onClose }: DialogProps & { person: PersonView; sharing: SharerView }) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn)
  const [draft, setDraft] = useState(person.name)
  const name = draft.trim()
  const others = sharing.roster.flatMap(other => (other.id === person.id ? [] : [other.name]))
  const problem = nameProblem(name, others, t, 'modelSharing.invite.nameTaken')
  const save = async (): Promise<void> => {
    if (name === '' || problem) return
    if (name === person.name || (await act('renamePerson', { id: person.id, name }))) onClose()
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent aria-describedby={undefined} data-testid="model-sharing-rename-dialog">
        <form
          className="flex flex-col gap-4"
          onSubmit={event => {
            event.preventDefault()
            void save()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('modelSharing.people.renameTitle', { name: person.name })}</DialogTitle>
          </DialogHeader>
          <NameField
            label={t('modelSharing.invite.nameLabel')}
            hint={[t('modelSharing.people.renameHint'), ...(person.nameTyped ? [t('modelSharing.people.nameTypedHint')] : [])].join(' ')}
            value={draft}
            onChange={setDraft}
            problem={problem}
            testId="model-sharing-rename-name"
          />
          <ActFailure failed={failed} />
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t('modelSharing.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={name === '' || problem !== null || busy} data-testid="model-sharing-rename-save">
              {t('modelSharing.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function StopDialog({ person, conn, onClose }: DialogProps & { person: PersonView }) {
  const t = useT()
  const [name] = useState(person.name)
  return (
    <ConfirmDialog
      title={t('modelSharing.stop.title', { name })}
      body={t('modelSharing.stop.body', { name })}
      confirm={t('modelSharing.stop.confirm')}
      action="stopPerson"
      id={person.id}
      conn={conn}
      onClose={onClose}
      testId="model-sharing-stop-dialog"
    />
  )
}

export function DeleteShareDialog({ share, conn, onClose }: DialogProps & { share: ShareView }) {
  const t = useT()
  return (
    <ConfirmDialog
      title={t('modelSharing.shares.deleteTitle', { name: share.label })}
      body={t('modelSharing.shares.deleteBody')}
      confirm={t('modelSharing.shares.deleteConfirm')}
      action="deleteShare"
      id={share.id}
      conn={conn}
      onClose={onClose}
      testId="model-sharing-delete-dialog"
    />
  )
}

function ConfirmDialog({
  title,
  body,
  confirm,
  action,
  id,
  conn,
  onClose,
  testId,
}: DialogProps & { title: string; body: string; confirm: string; action: 'stopPerson' | 'deleteShare'; id: string; testId: string }) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn)
  const run = async (): Promise<void> => {
    if (await act(action, { id })) onClose()
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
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
