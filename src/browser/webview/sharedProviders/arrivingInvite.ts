/**
 * Contract: an invite link opened on this computer, on its way to the
 * dialog that shows it (F-47). One window takes it: the one in use, once no dialog
 * and no running request is in the way. The invite is only read; nothing is
 * sent before the person presses the button. One that was only on the clipboard
 * is shown when it can be added, and else passed over in silence.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { currentUiChannel } from '@/branding/updateChannels'

import {
  SHARED_PROVIDERS_CAPABILITY,
  SHARED_PROVIDERS_INVITE_TOPIC,
  type InvitePreview,
  type TakenInvite,
  type WaitingInviteState,
} from '../../modelShare/consumer/sharedProvidersState'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { askSharedProviders } from './useSharedProviders'

/** One that was read; `seq` changes with each. `fromClipboard`: found there, not opened. */
export type ArrivedInvite = { seq: number; text: string; preview: InvitePreview; fromClipboard?: boolean }
export type InviteTrouble = 'needsBeta' | 'unavailable'
export type InviteArrival = {
  invite: ArrivedInvite | null
  trouble: InviteTrouble | null
  retry: () => void
  dismiss: () => void
  /** The person is done with `invite`. */
  close: () => void
}

const LOOK_EVERY_MS = 250
/** How long a window that is on screen but not in use leaves it to the one that is. */
const YIELD_MS = 1_500
const BLOCKING = '[data-aria-hidden="true"], [data-slot="dialog-content"], [role="alertdialog"], [aria-modal="true"]'

/** A dialog that shows an invite shows the next one as well. */
const TAKES_INVITE = '[data-takes-invite]'

let holds = 0

/** Keeps an arriving invite waiting until the returned release is called. */
export function holdArrivingInvite(): () => void {
  let held = true
  holds += 1
  return () => {
    if (held) holds -= 1
    held = false
  }
}

const mayShow = (waitedMs: number): boolean =>
  document.visibilityState === 'visible' &&
  (document.hasFocus() || waitedMs >= YIELD_MS) &&
  holds === 0 &&
  (document.querySelector(TAKES_INVITE) !== null || document.querySelector(BLOCKING) === null)

/** The id of the invite that waits at the runtime. */
function useWaitingInvite(conn: ModelSharingConnection | null): string | null {
  const [waiting, setWaiting] = useState<string | null>(null)
  useEffect(() => {
    if (!conn) return
    let unsubscribe: (() => void) | undefined
    const attach = (): void => {
      if (unsubscribe || !conn.can(SHARED_PROVIDERS_CAPABILITY, 'takeInvite')) return
      unsubscribe = conn.subscribe(SHARED_PROVIDERS_INVITE_TOPIC, event => {
        const id = (event.payload as WaitingInviteState | null)?.waiting
        setWaiting(typeof id === 'string' ? id : null)
      })
    }
    attach()
    const unwatch = conn.watchLinkState(attach)
    return () => {
      unwatch()
      unsubscribe?.()
      setWaiting(null)
    }
  }, [conn])
  return waiting
}

/** `conn`: null on a page that has no part in sharing. */
export function useArrivingInvite(conn: ModelSharingConnection | null): InviteArrival {
  const waiting = useWaitingInvite(conn)
  const [invite, setInvite] = useState<ArrivedInvite | null>(null)
  const [failed, setFailed] = useState<{ trouble: InviteTrouble; text: string } | null>(null)
  const seq = useRef(0)

  const read = useCallback(async (from: ModelSharingConnection, text: string, fromClipboard = false): Promise<void> => {
    if (currentUiChannel() !== 'beta') return fromClipboard ? undefined : setFailed({ trouble: 'needsBeta', text: '' })
    const preview = await askSharedProviders<InvitePreview>(from, 'preview', { text }).catch(() => null)
    if (fromClipboard && !preview?.ok) return
    if (!preview) return setFailed({ trouble: 'unavailable', text })
    seq.current += 1
    setInvite({ seq: seq.current, text, preview, fromClipboard })
  }, [])

  useEffect(() => {
    if (!conn || waiting === null) return
    const since = Date.now()
    let asking = false
    const look = (): void => {
      if (asking || !mayShow(Date.now() - since)) return
      asking = true
      const release = holdArrivingInvite()
      askSharedProviders<Partial<TakenInvite>>(conn, 'takeInvite', { id: waiting })
        .then(({ code, fromClipboard }) => (code === undefined ? undefined : read(conn, code, fromClipboard)))
        .catch(() => { asking = false })
        .finally(release)
    }
    look()
    const timer = setInterval(look, LOOK_EVERY_MS)
    return () => clearInterval(timer)
  }, [conn, waiting, read])

  const retry = useCallback(() => {
    if (!failed || !conn) return
    setFailed(null)
    void read(conn, failed.text)
  }, [failed, conn, read])
  const dismiss = useCallback(() => setFailed(null), [])
  const close = useCallback(() => setInvite(null), [])
  const trouble = failed?.trouble ?? null
  return useMemo(() => ({ invite, trouble, retry, dismiss, close }), [invite, trouble, retry, dismiss, close])
}

/** The one provider this person has from the same sharer, whose invite this one can replace. */
export function providerToReplace(preview: InvitePreview): { id: string; sharerName: string } | null {
  if (!preview.ok) return null
  const [id, ...others] = preview.sameSharer
  return id !== undefined && others.length === 0 ? { id, sharerName: preview.sharerName } : null
}

/** Whether two texts hold the same invite, however each was handed over. */
export function sameInvite(one: string, other: string): boolean {
  const codeIn = (text: string) => /vshare[0-9]+\.[A-Za-z0-9_-]+/.exec(text)?.[0]
  const code = codeIn(one)
  return code !== undefined && code === codeIn(other)
}
