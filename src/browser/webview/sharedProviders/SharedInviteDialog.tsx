/**
 * Contract: the dialog in which a person adds what another person shares, over
 * whatever is on screen (F-47): with the invite of a link that was opened, or
 * empty, to paste one. It ends by saying that the models are there. For the
 * sharer of one provider this person has, it first offers to give that one the
 * new invite.
 */
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { BrowserLlmCatalog } from '../../bridge/protocol/nexus_llm'
import { useT } from '../i18n'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { AddSharedProvider } from './AddSharedProvider'
import { providerToReplace, sameInvite, type ArrivedInvite } from './arrivingInvite'
import { ReplaceInviteDialog } from './ReplaceInviteDialog'
import { addedText } from './sharedTexts'

export function SharedInviteDialog({
  conn,
  arrived,
  catalog,
  onClose,
}: {
  conn: ModelSharingConnection
  arrived: ArrivedInvite | null
  catalog: BrowserLlmCatalog | null | undefined
  onClose: () => void
}) {
  const t = useT()
  /** What came of the invite in `text`. */
  const [done, setDone] = useState<{ text: string; said: string[] } | null>(null)
  /** The invite that is to become a provider of its own. */
  const [separate, setSeparate] = useState('')
  const providers = catalog?.providers ?? []
  const labelOf = (id: string): string | undefined => providers.find(provider => provider.id === id)?.label
  const isNameTaken = (name: string): boolean => {
    const wanted = name.trim().toLowerCase()
    return wanted !== '' && providers.some(provider => provider.label.trim().toLowerCase() === wanted)
  }

  if (done && (!arrived || sameInvite(arrived.text, done.text))) return <Done said={done.said} onClose={onClose} />
  const replaced = arrived && !sameInvite(arrived.text, separate) ? providerToReplace(arrived.preview) : null
  if (arrived && replaced) {
    return (
      <ReplaceInviteDialog
        key={arrived.text}
        id={replaced.id}
        sharerName={replaced.sharerName}
        conn={conn}
        labelOf={labelOf}
        arrivedText={arrived.text}
        fromClipboard={arrived.fromClipboard}
        onAddSeparately={() => setSeparate(arrived.text)}
        onReplaced={() => setDone({ text: arrived.text, said: [t('settings.models.shared.replaced', { name: replaced.sharerName })] })}
        onClose={onClose}
      />
    )
  }
  return (
    <AddSharedProvider
      conn={conn}
      isNameTaken={isNameTaken}
      labelOf={labelOf}
      arrived={arrived ?? undefined}
      onCancel={onClose}
      onAdded={added => setDone({
        text: added.text,
        said: [
          addedText(added, t),
          ...(added.status === 'online' ? [t('settings.models.shared.addedWhere', { name: added.name })] : []),
        ],
      })}
    />
  )
}

function Done({ said, onClose }: { said: string[]; onClose: () => void }) {
  const t = useT()
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent data-testid="shared-added" data-takes-invite="">
        <DialogHeader>
          <DialogTitle>{t('settings.models.shared.addedTitle')}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-2">{said.map(line => <p key={line}>{line}</p>)}</div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button size="sm" autoFocus onClick={onClose} data-testid="shared-added-close">
            {t('settings.models.shared.linkClose')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
