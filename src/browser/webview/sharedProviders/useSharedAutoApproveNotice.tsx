/**
 * Contract: the one notice before a session that runs tools without asking
 * sends to a shared model for the first time (F-47). Asked once per shared
 * provider; the answer is kept with the provider. A remote client's page, which
 * is never told whether it was given, does not ask.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { currentUiChannel } from '@/branding/updateChannels'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import { isSharedProviderId } from '../../../config/sharedProviderId'
import type { BrowserLlmCatalog } from '../../bridge/protocol/nexus_llm'
import { useT } from '../i18n'
import { ModelSharingContext } from '../modelSharing/useModelSharing'
import { askSharedProviders, useSharedProvider } from './useSharedProviders'

/** The modes in which a reply can act on this computer before anyone saw it. */
const UNASKED_MODES: ReadonlySet<string> = new Set(['bypassPermissions', 'acceptEdits'])

/** How long a message waits for the answer kept with the provider, which the runtime may still be loading. */
const ANSWER_WAIT_MS = 3_000

function startWait(onEnd: () => void): { over: Promise<void>; end: () => void } {
  let end = (): void => undefined
  const over = new Promise<void>(resolve => {
    const timer = setTimeout(() => end(), ANSWER_WAIT_MS)
    end = () => {
      clearTimeout(timer)
      onEnd()
      resolve()
    }
  })
  return { over, end }
}

type Asking = { name: string; answer: (send: boolean) => void }

export function useSharedAutoApproveNotice({ providerId, catalog, permissionMode, isForeground }: {
  providerId: string | undefined
  catalog: BrowserLlmCatalog | null | undefined
  permissionMode: string | undefined
  isForeground: boolean
}) {
  const conn = useContext(ModelSharingContext)?.conn
  const view = useSharedProvider(isSharedProviderId(providerId) ? providerId : undefined)
  const [asking, setAsking] = useState<Asking | null>(null)
  const asked = useRef<Asking | null>(null)
  const accepted = useRef(new Set<string>())
  const wait = useRef<{ over: Promise<void>; end: () => void } | null>(null)
  const mounted = useRef(true)
  const now = { conn, view, providerId, catalog, permissionMode, isForeground }
  const latest = useRef(now)
  latest.current = now

  const settle = useCallback((send: boolean) => {
    asked.current?.answer(send)
    asked.current = null
    setAsking(null)
  }, [])
  // Left without an answer, the message goes back to the composer.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      settle(false)
    }
  }, [settle])
  useEffect(() => {
    if (view) wait.current?.end()
  }, [view])
  useEffect(() => {
    if (!isForeground) settle(false)
  }, [isForeground, settle])

  /** Resolves false when the message is not to be sent. */
  const confirmSend = useCallback(async (): Promise<boolean> => {
    const concerned = (): boolean =>
      latest.current.conn != null && currentUiChannel() === 'beta'
      && isSharedProviderId(latest.current.providerId) && UNASKED_MODES.has(latest.current.permissionMode ?? '')
    const agreed = (): boolean => accepted.current.has(latest.current.providerId ?? '')
    if (!concerned() || agreed()) return true
    if (!latest.current.view) {
      // One wait for every message sent meanwhile, so that they go on in their order.
      wait.current ??= startWait(() => { wait.current = null })
      await wait.current.over
      if (!mounted.current) return false
      if (!concerned() || agreed()) return true
    }
    const { conn, view, catalog, isForeground } = latest.current
    const id = latest.current.providerId!
    if (view?.autoRunAccepted) return true
    const name = view?.sharerName ?? catalog?.providers.find(provider => provider.id === id)?.shared?.sharerName
    // In neither list: there is no such provider to send to.
    if (name === undefined) return true
    if (!isForeground) return false
    settle(false)
    const send = await new Promise<boolean>(answer => {
      asked.current = { name, answer }
      setAsking(asked.current)
    })
    if (!send) return false
    accepted.current.add(id)
    // Not saved: it is asked again after a restart, and this message still goes.
    askSharedProviders(conn!, 'acceptAutoRun', { id }).catch(() => undefined)
    return true
  }, [settle])

  return { confirmSend, notice: asking ? <Notice name={asking.name} onAnswer={settle} /> : null }
}

/** `send`, which starts a turn without the composer, asking first as well. A press while one is under way is dropped. Resolves false when nothing was sent. */
export function useAskedFirst<A extends unknown[]>(
  confirmSend: () => Promise<boolean>,
  send: ((...args: A) => Promise<void>) | undefined,
): ((...args: A) => Promise<boolean>) | undefined {
  const pending = useRef(false)
  return useMemo(
    () => send && (async (...args: A) => {
      if (pending.current) return false
      pending.current = true
      const confirmed = await confirmSend().finally(() => { pending.current = false })
      if (confirmed) await send(...args)
      return confirmed
    }),
    [confirmSend, send],
  )
}

function Notice({ name, onAnswer }: { name: string; onAnswer: (send: boolean) => void }) {
  const t = useT()
  const back = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open onOpenChange={open => { if (!open) onAnswer(false) }}>
      <DialogContent
        data-testid="shared-auto-approve"
        onOpenAutoFocus={event => {
          event.preventDefault()
          back.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('thread.sharedAutoApprove.title')}</DialogTitle>
          <DialogDescription>{t('thread.sharedAutoApprove.body', { name })}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={back} variant="outline" size="sm" onClick={() => onAnswer(false)} data-testid="shared-auto-approve-back">
            {t('thread.sharedAutoApprove.back')}
          </Button>
          <Button size="sm" onClick={() => onAnswer(true)} data-testid="shared-auto-approve-send">
            {t('thread.sharedAutoApprove.send')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
