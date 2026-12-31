/**
 * Contract: the box an invite is pasted into, and what this device alone can
 * tell about it (F-47). Reading connects to nobody and uses nothing up.
 *
 * Security: whoever holds an invite can join with it, so once it is read the
 * box shows it masked.
 */
import { useCallback, useEffect, useId, useState } from 'react'

import { cn } from '@/lib/utils'

import type { InvitePreview } from '../../modelShare/consumer/sharedProvidersState'
import { INVITE_LINK_BASE } from '../../modelShare/invite/inviteCode'
import { useT } from '../i18n'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { askSharedProviders } from './useSharedProviders'

const DOT = '•'
const MASKED = `${INVITE_LINK_BASE}#vshare1.${DOT.repeat(20)}`
/** Room for a link in the middle of a long message. */
const TEXT_MAX = 60_000

export type InviteReading = {
  text: string
  setText: (text: string) => void
  /** What the text says; null while it is empty or being read. */
  preview: InvitePreview | null
  /** The runtime could not be asked. */
  failed: boolean
  /** Asks once more about the same text. */
  again: () => void
}

export function useInviteReading(conn: ModelSharingConnection, given = ''): InviteReading {
  const [text, setText] = useState(given)
  const [read, setRead] = useState<{ text: string; preview: InvitePreview | null } | null>(null)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    if (text.trim() === '') return
    let live = true
    askSharedProviders<InvitePreview>(conn, 'preview', { text }).then(
      preview => { if (live) setRead({ text, preview }) },
      () => { if (live) setRead({ text, preview: null }) },
    )
    return () => { live = false }
  }, [conn, text, tries])
  const again = useCallback(() => setTries(count => count + 1), [])
  const current = read?.text === text && text.trim() !== '' ? read : null
  return { text, setText, preview: current?.preview ?? null, failed: current !== null && current.preview === null, again }
}

export function InviteField({
  reading: { text, setText, preview, failed },
  hint,
  problem,
  disabled,
  autoFocus,
}: {
  reading: InviteReading
  hint: string
  /** What is wrong with the invite, said in place of the hint. */
  problem: string | null
  disabled?: boolean
  autoFocus?: boolean
}) {
  const t = useT()
  const id = useId()
  const isRead = preview !== null && (preview.ok || preview.sharerName !== undefined)
  const wrong = failed ? t('modelSharing.actionFailed') : problem
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium text-sm">
        {t('settings.models.shared.inviteLabel')}
      </label>
      <textarea
        id={id}
        rows={isRead ? 1 : 3}
        value={isRead ? MASKED : text}
        maxLength={TEXT_MAX}
        disabled={disabled}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        placeholder={t('settings.models.shared.invitePlaceholder')}
        aria-invalid={wrong !== null}
        aria-describedby={`${id}-hint`}
        onPaste={event => {
          if (!isRead) return
          event.preventDefault()
          setText(event.clipboardData.getData('text').slice(0, TEXT_MAX))
        }}
        // Typing into the masked link can only mean another one is wanted.
        onChange={event => setText(isRead && event.target.value.includes(DOT) ? '' : event.target.value)}
        className={cn(
          'w-full resize-none [overflow-wrap:anywhere] rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:focus-ring disabled:opacity-60',
          wrong !== null && 'border-destructive',
        )}
        data-testid="shared-invite"
      />
      {wrong !== null ? (
        <p id={`${id}-hint`} role="alert" className="text-destructive text-xs" data-testid="shared-invite-problem">
          {wrong}
        </p>
      ) : (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
    </div>
  )
}
