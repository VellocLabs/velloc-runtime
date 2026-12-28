/**
 * Contract: an invite link opened on this computer, on its way to the page
 * that shows it (F-47). One window takes it: the one in use, once no dialog
 * and no running request is in the way. The invite is only read; nothing is
 * sent before the person presses the button.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { currentUiChannel } from '@/branding/updateChannels'

import {
  SHARED_PROVIDERS_CAPABILITY,
  SHARED_PROVIDERS_INVITE_TOPIC,
  type InvitePreview,
  type WaitingInviteState,
} from '../../modelShare/consumer/sharedProvidersState'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { askSharedProviders } from './useSharedProviders'

/** One that was read; `seq` changes with each. */
export type ArrivedInvite = { seq: number; text: string; preview: InvitePreview }
export type InviteTrouble = 'needsBeta' | 'unavailable'
export type InviteArrival = {
  invite: ArrivedInvite | null
  trouble: InviteTrouble | null
  retry: () => void
  dismiss: () => void
}

const LOOK_EVERY_MS = 250
/** How long a window that is on screen but not in use leaves it to the one that is. */
const YIELD_MS = 1_500
const BLOCKING = '[data-aria-hidden="true"], [data-slot="dialog-content"], [role="alertdialog"], [aria-modal="true"]'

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
  document.querySelector(BLOCKING) === null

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

export function useArrivingInvite({
  conn,
  onModels,
  openModels,
}: {
  /** Null on a page that has no part in sharing. */
  conn: ModelSharingConnection | null
  /** False once Settings shows another section or is closed: the invite is let go. */
  onModels: boolean
  openModels: () => void
}): InviteArrival {
  const waiting = useWaitingInvite(conn)
  const [invite, setInvite] = useState<ArrivedInvite | null>(null)
  const [failed, setFailed] = useState<{ trouble: InviteTrouble; text: string } | null>(null)
  const seq = useRef(0)
  const open = useRef(openModels)
  open.current = openModels

  const read = useCallback(async (from: ModelSharingConnection, text: string): Promise<void> => {
    if (currentUiChannel() !== 'beta') return setFailed({ trouble: 'needsBeta', text: '' })
    const preview = await askSharedProviders<InvitePreview>(from, 'preview', { text }).catch(() => null)
    if (!preview) return setFailed({ trouble: 'unavailable', text })
    seq.current += 1
    setInvite({ seq: seq.current, text, preview })
    open.current()
  }, [])

  useEffect(() => {
    if (!conn || waiting === null) return
    const since = Date.now()
    let asking = false
    const look = (): void => {
      if (asking || !mayShow(Date.now() - since)) return
      asking = true
      const release = holdArrivingInvite()
      askSharedProviders<{ code?: string }>(conn, 'takeInvite', { id: waiting })
        .then(({ code }) => (code === undefined ? undefined : read(conn, code)))
        .catch(() => { asking = false })
        .finally(release)
    }
    look()
    const timer = setInterval(look, LOOK_EVERY_MS)
    return () => clearInterval(timer)
  }, [conn, waiting, read])

  useEffect(() => {
    if (!onModels) setInvite(null)
  }, [onModels])

  const retry = useCallback(() => {
    if (!failed || !conn) return
    setFailed(null)
    void read(conn, failed.text)
  }, [failed, conn, read])
  const dismiss = useCallback(() => setFailed(null), [])
  const trouble = failed?.trouble ?? null
  return useMemo(() => ({ invite, trouble, retry, dismiss }), [invite, trouble, retry, dismiss])
}

export type InviteDestination =
  /** The page that adds it, or says why it cannot be added. */
  | { page: 'add' }
  /** This provider came from the same invite. */
  | { page: 'provider'; id: string; replace: false }
  /** The one provider from the same sharer, whose invite this can replace. */
  | { page: 'provider'; id: string; replace: true }

/** Where an invite is shown; `listed`: whether Settings shows that provider. */
export function inviteDestination(preview: InvitePreview, listed: (id: string) => boolean): InviteDestination {
  if (preview.ok) {
    const [id, ...others] = preview.sameSharer
    return id !== undefined && others.length === 0 && listed(id) ? { page: 'provider', id, replace: true } : { page: 'add' }
  }
  const id = preview.problem === 'already_added' ? preview.providerId : undefined
  return id !== undefined && listed(id) ? { page: 'provider', id, replace: false } : { page: 'add' }
}

/** Whether two texts hold the same invite, however each was handed over. */
export function sameInvite(one: string, other: string): boolean {
  const codeIn = (text: string) => /vshare[0-9]+\.[A-Za-z0-9_-]+/.exec(text)?.[0]
  const code = codeIn(one)
  return code !== undefined && code === codeIn(other)
}
