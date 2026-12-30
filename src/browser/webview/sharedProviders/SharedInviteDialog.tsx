/**
 * Contract: the dialog in which a person adds what another person shares, over
 * whatever is on screen (F-47): with the invite of a link that was opened, or
 * empty, to paste one. Accepted, it leaves the person at the conversation,
 * which says what came of it. For the sharer of one provider this person has,
 * it first offers to give that one the new invite.
 */
import { useState } from 'react'

import type { BrowserLlmCatalog } from '../../bridge/protocol/nexus_llm'
import { noteInvite, type InviteNotice } from '../connectModel'
import type { SharedProviderView } from '../../modelShare/consumer/sharedProvidersState'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { AddSharedProvider } from './AddSharedProvider'
import { providerToReplace, sameInvite, type ArrivedInvite } from './arrivingInvite'
import { ReplaceInviteDialog } from './ReplaceInviteDialog'
import { isReached } from './useSharedProviders'

const noticeKind = (status: SharedProviderView['status']): 'usable' | 'waiting' =>
  isReached(status) ? 'usable' : 'waiting'

export function SharedInviteDialog({
  conn,
  arrived,
  catalog,
  onClose,
  onAccepted,
}: {
  conn: ModelSharingConnection
  arrived: ArrivedInvite | null
  catalog: BrowserLlmCatalog | null | undefined
  onClose: () => void
  /** Brings the conversation back on screen. */
  onAccepted: () => void
}) {
  /** The invite that is to become a provider of its own. */
  const [separate, setSeparate] = useState('')
  const providers = catalog?.providers ?? []
  const labelOf = (id: string): string | undefined => providers.find(provider => provider.id === id)?.label
  const isNameTaken = (name: string): boolean => {
    const wanted = name.trim().toLowerCase()
    return wanted !== '' && providers.some(provider => provider.label.trim().toLowerCase() === wanted)
  }
  const accepted = (notice: InviteNotice): void => {
    noteInvite(notice)
    onClose()
    onAccepted()
  }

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
        onReplaced={() => accepted({ kind: 'replaced', name: replaced.sharerName, id: replaced.id })}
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
      onCancel={isUnused => {
        if (arrived && isUnused) noteInvite({ kind: 'notUsed' })
        onClose()
      }}
      onAdded={({ id, sharerName, status }) =>
        accepted({ kind: noticeKind(status), name: sharerName, id })}
    />
  )
}
