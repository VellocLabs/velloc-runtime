/** Contract: the dialogs that change or end what one person, or one invite, may use (F-47). */
import { useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { InviteView, SharerView } from '../../modelShare/sharer/sharerView'
import type { ShareTier } from '../../modelShare/wire'
import { useT } from '../i18n'
import {
  AllowanceField, allowanceDraft, allowanceUnits, endsAt, endsDraft, EndsField, nameProblem, namesTaken, type EndsDraft,
} from './InviteDialogs'
import { NameField } from './fields'
import { ActFailure } from './parts'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

/** A person on the list, or an invite that stands there for one. */
export type Edited = {
  of: 'person' | 'invite'
  id: string
  name: string
  tier: ShareTier
  dailyAllowance: number
  sharingEnds: number
}

type DialogProps = { sharing: SharerView; conn: ModelSharingConnection; onClose: () => void }

export function EditDialog({ target, sharing, conn, now, onClose }: DialogProps & { target: Edited; now: number }) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn)
  const [allowance, setAllowance] = useState(() => allowanceDraft(target.tier, target.dailyAllowance))
  const [ends, setEnds] = useState<EndsDraft>(() => endsDraft(target.sharingEnds, now))
  const units = allowanceUnits(allowance)
  const save = async (): Promise<void> => {
    if (units === null) return
    const sharingEnds = endsAt(ends)
    const edit = {
      ...(units !== target.dailyAllowance || allowance.tier !== target.tier ? { tier: allowance.tier, dailyAllowance: units } : {}),
      ...(sharingEnds === undefined ? {} : { sharingEnds }),
    }
    const unchanged = Object.keys(edit).length === 0
    if (unchanged || (await act(target.of === 'person' ? 'changePerson' : 'changeInvite', { id: target.id, ...edit }))) onClose()
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent data-testid="model-sharing-edit-dialog">
        <form
          className="flex flex-col gap-4"
          onSubmit={event => {
            event.preventDefault()
            void save()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('modelSharing.edit.title', { name: target.name })}</DialogTitle>
            <DialogDescription>{t('modelSharing.edit.appliesNext')}</DialogDescription>
          </DialogHeader>
          <AllowanceField
            draft={allowance}
            onChange={setAllowance}
            label={t('modelSharing.invite.allowanceLabel')}
            overall={sharing.rules.totalDailyLimit}
          />
          <EndsField draft={ends} onChange={setEnds} current={target.sharingEnds} now={now} />
          <ActFailure failed={failed} sharing={sharing} />
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t('modelSharing.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={units === null || busy} data-testid="model-sharing-edit-save">
              {t('modelSharing.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function RenameDialog({ target, sharing, conn, onClose }: DialogProps & { target: Edited & { nameTyped: boolean } }) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn)
  const [draft, setDraft] = useState(target.name)
  const name = draft.trim()
  const taken = new Set([...namesTaken(sharing)].filter(other => other !== target.name))
  const problem = nameProblem(name, taken, t, target.of === 'person' ? 'modelSharing.invite.nameTaken' : 'modelSharing.invite.labelTaken')
  const save = async (): Promise<void> => {
    if (name === '' || problem) return
    const saved = name === target.name ||
      (await act(target.of === 'person' ? 'changePerson' : 'changeInvite', { id: target.id, [target.of === 'person' ? 'name' : 'label']: name }))
    if (saved) onClose()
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
            <DialogTitle>{t('modelSharing.people.renameTitle', { name: target.name })}</DialogTitle>
          </DialogHeader>
          <NameField
            label={target.of === 'person' ? t('modelSharing.invite.nameLabel') : t('modelSharing.invite.labelLabel')}
            hint={[t('modelSharing.people.renameHint'), ...(target.nameTyped ? [t('modelSharing.people.nameTypedHint')] : [])].join(' ')}
            value={draft}
            onChange={setDraft}
            problem={problem}
            testId="model-sharing-rename-name"
          />
          <ActFailure failed={failed} sharing={sharing} />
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

export function StopDialog({ target, sharing, conn, onClose }: DialogProps & { target: Edited }) {
  const t = useT()
  return (
    <ConfirmDialog
      title={t('modelSharing.stop.title', { name: target.name })}
      body={t('modelSharing.stop.body', { name: target.name })}
      keep={t('modelSharing.cancel')}
      confirm={t('modelSharing.stop.confirm')}
      request={target.of === 'person' ? ['stopPerson', target.id] : ['cancelInvite', target.id]}
      sharing={sharing}
      conn={conn}
      onClose={onClose}
      testId="model-sharing-stop-dialog"
    />
  )
}

export function CancelPlacesDialog({ invite, sharing, conn, onClose }: DialogProps & { invite: InviteView }) {
  const t = useT()
  const [left] = useState(invite.places - invite.used)
  return (
    <ConfirmDialog
      title={t('modelSharing.cancelPlaces.title')}
      body={
        left === 1
          ? t('modelSharing.cancelPlaces.bodyOne', { label: invite.label })
          : t('modelSharing.cancelPlaces.body', { count: left, label: invite.label })
      }
      keep={t('modelSharing.cancelPlaces.keep')}
      confirm={t('modelSharing.cancelPlaces.confirm')}
      request={['cancelInvite', invite.id]}
      sharing={sharing}
      conn={conn}
      onClose={onClose}
      testId="model-sharing-places-dialog"
    />
  )
}

function ConfirmDialog({
  title,
  body,
  keep,
  confirm,
  request,
  sharing,
  conn,
  onClose,
  testId,
}: DialogProps & { title: string; body: ReactNode; keep: string; confirm: string; request: readonly [action: string, id: string]; testId: string }) {
  const { act, busy, failed } = useSharingAct(conn)
  const [action, id] = request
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
        <ActFailure failed={failed} sharing={sharing} />
        <DialogFooter>
          <Button variant="outline" size="sm" autoFocus onClick={onClose}>
            {keep}
          </Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => void run()} data-testid={`${testId}-confirm`}>
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
