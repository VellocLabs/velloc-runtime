/**
 * Contract: the account at the foot of the sidebar (F-48): the way in, what a
 * sign-in waits for, and the menu of the signed-in person. Renders nothing off
 * the beta channel and in a window that has no part in the account.
 */
import { useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { ChevronDownIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

import type { AccountState } from '../../account/accountState'
import { useT } from '../i18n'
import { useModContributions } from '../mods/modContributionsView'
import { SessionAreaVisibleContext } from '../sessionAreaVisibility'
import { AccountAvatar } from './AccountAvatar'
import { ModelSharingContext, useModelSharingPart } from '../modelSharing/useModelSharing'
import { currentIdentity, handleOf, problemText, shownName, waitingText } from './accountTexts'
import { IdentityLine } from './IdentityLine'
import { NO_FRAME, useByKeys } from './lastInput'
import { LearnMore, SignInButtons, StoredList, WaitingHelp } from './SignInParts'
import { askAccount, useAccount, type AccountSource } from './useAccount'

/** The app that shows what was used, over all models; it comes with a plugin and may not be there. */
const USAGE_APP = 'insights:insights'

export function AccountRow() {
  const shown = useAccount()
  return shown ? <Row {...shown} /> : null
}

/** False while the element, or one around it, is not displayed. */
function useIsDrawn(ref: RefObject<HTMLElement | null>): boolean {
  const [isDrawn, setIsDrawn] = useState(true)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setIsDrawn((entry?.target.getClientRects().length ?? 0) > 0))
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return isDrawn
}

function Row({ source, state }: { source: AccountSource; state: AccountState }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const byKeys = useByKeys()
  // Hidden with the session area or the sidebar, an open panel would have nothing to hang on.
  const bar = useRef<HTMLDivElement>(null)
  const isDrawn = useIsDrawn(bar)
  const visible = useContext(SessionAreaVisibleContext) && isDrawn
  const { account, attempt } = state
  const waiting = account === null ? attempt : null
  const isIn = account !== null
  useEffect(() => setOpen(false), [isIn])
  // Opened, the menu shows the account as it is now. Not asked by the menu itself: opened
  // again while it closes, it is the same one and not mounted anew.
  useEffect(() => {
    if (open && visible && isIn) void askAccount(source.conn, 'refresh')
  }, [open, visible, isIn, source.conn])
  const panel = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const isOpen = useRef(false)
  // Opened again while it was closing, the panel is still there and takes the focus by nothing else.
  useEffect(() => {
    isOpen.current = open && visible
    if (!open || !visible) return
    const frame = requestAnimationFrame(() => {
      if (!panel.current?.contains(document.activeElement)) panel.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [open, visible])
  const problem = waiting?.problem ?? null
  const isSaid = useRef(false)
  useEffect(() => { isSaid.current = false }, [problem])
  // Opened once for a problem, when there is a place for it. A panel that went with the sidebar does not come back.
  useEffect(() => {
    if (!isDrawn) return setOpen(false)
    if (!problem || isSaid.current) return
    isSaid.current = true
    setOpen(true)
  }, [problem, isDrawn])
  const name = shownName(state)
  const identity = currentIdentity(state)
  const extra = identity ? handleOf(identity) : name === '' ? '' : t('account.signIn')
  return (
    <Popover open={open && visible} onOpenChange={setOpen}>
      {/* It ends under the divider, which stands inside the resize handle; the peek has no handle.
          The window's edge covers about 1 px of its foot, which the padding makes up for. */}
      <div ref={bar} className={cn('relative isolate -me-0.5 flex h-[46px] shrink-0 items-center border-t pb-px in-data-peek-from:me-0', !byKeys && NO_FRAME)} data-testid="account-row" data-signed-in={isIn}>
        <PopoverTrigger asChild>
          <button
            ref={button}
            type="button"
            className={cn('flex h-full min-w-0 flex-1 items-center gap-2 ps-4 pe-2.5 text-start text-sm outline-none before:absolute before:inset-0 before:-z-10 hover:before:bg-highlight', byKeys && 'focus:before:focus-ring-inset')}
            data-testid="account-row-button"
          >
            <AccountAvatar conn={source.conn} name={waiting ? '' : name} account={account} />
            {waiting ? (
              <span className="min-w-0 truncate text-muted-foreground text-xs" title={t('account.finishing')}>{t('account.finishing')}</span>
            ) : (
              <>
                <span className="flex min-w-0 items-baseline gap-1">
                  <span className="min-w-0 truncate" title={name || undefined}>{name || t('account.signIn')}</span>
                  {extra ? <span className="min-w-0 shrink-[2] truncate text-muted-foreground text-xs">· {extra}</span> : null}
                </span>
                <ChevronDownIcon aria-hidden className={cn('ms-auto size-[13px] shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
              </>
            )}
          </button>
        </PopoverTrigger>
        {waiting && !waiting.finishing ? (
          <Button
            variant="outline"
            size="xs"
            className="me-2"
            onClick={() => { setOpen(false); void askAccount(source.conn, 'cancel') }}
            data-testid="account-cancel"
          >
            {t('account.cancel')}
          </Button>
        ) : null}
      </div>
      <PopoverContent
        ref={panel}
        side="top"
        align="start"
        alignOffset={8}
        sideOffset={6}
        className={cn('w-[300px] rounded-xl', isIn ? 'p-2' : 'p-3', !byKeys && NO_FRAME)}
        // Opened by mouse no entry is the chosen one yet, so the panel has the focus.
        onOpenAutoFocus={event => {
          if (byKeys) return
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
        }}
        // Runs a moment after the panel closed: the row takes the focus unless the panel is open again or something
        // else has it. Radix would not give it back to a row that was pressed while the panel was closing.
        onCloseAutoFocus={event => {
          event.preventDefault()
          const { activeElement, body } = document
          if (!isOpen.current && (activeElement === null || activeElement === body)) button.current?.focus()
        }}
        onKeyDown={isIn ? moveFocus : undefined}
        data-testid="account-panel"
      >
        {isIn ? <Menu source={source} state={state} close={() => setOpen(false)} />
          : waiting ? (
            <div className="flex flex-col gap-2">
              <h3 className="font-semibold text-[15px] leading-snug">{waitingText(waiting, t)}</h3>
              <WaitingHelp key={waiting.id} source={source} attempt={waiting} />
            </div>
          ) : <SignInPanel source={source} />}
      </PopoverContent>
    </Popover>
  )
}

function SignInPanel({ source }: { source: AccountSource }) {
  const t = useT()
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold text-[15px] leading-snug">{t('account.panelTitle')}</h3>
      <p className="text-[13px] text-muted-foreground">{t('account.optional')}</p>
      <SignInButtons source={source} />
      <LearnMore testId="account-what-is-stored"><StoredList /></LearnMore>
    </div>
  )
}

/** The arrow keys go round the menu's entries, as in every other menu. */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  if (step === undefined) return
  event.preventDefault()
  const entries = [...event.currentTarget.querySelectorAll('button')]
  const at = entries.indexOf(document.activeElement as HTMLButtonElement)
  entries[at < 0 ? (step > 0 ? 0 : entries.length - 1) : (at + step + entries.length) % entries.length]?.focus()
}

function Menu({ source, state, close }: { source: AccountSource; state: AccountState; close: () => void }) {
  const t = useT()
  const usage = useModContributions().apps?.find(app => app.type === USAGE_APP)
  const identity = currentIdentity(state)
  const { openApp } = source
  const byKeys = useByKeys()
  const sharing = useContext(ModelSharingContext)
  const sharingOn = useModelSharingPart(sharing?.conn, now => now?.on === true)
  const item = (id: string, content: ReactNode, run: () => void, layout = 'truncate px-2.5 py-2') => (
    <button
      key={id}
      type="button"
      className={cn('w-full rounded-lg text-start text-sm outline-none! hover:bg-highlight', layout, byKeys && 'focus:bg-highlight')}
      onClick={() => { close(); run() }}
      data-testid={`account-menu-${id}`}
    >
      {content}
    </button>
  )
  const usageItem = usage && openApp ? item('usage', t('account.menu.usage'), () => openApp(usage.type)) : null
  const sharingItem = sharing && sharingOn ? item('sharing', t('account.menu.sharing'), sharing.open) : null
  const line = <div className="my-1 h-px bg-border" data-testid="account-menu-line" />
  return (
    <div className="flex flex-col">
      {item('profile', <>
        <span className="sr-only">{t('account.menu.profile')}</span>
        <AccountAvatar conn={source.conn} name={shownName(state)} account={state.account} big />
        <span className="flex min-w-0 flex-col gap-1">
          <span className="truncate font-semibold" title={shownName(state)}>{shownName(state)}</span>
          {identity ? <IdentityLine identity={identity} /> : null}
        </span>
      </>, source.openProfile, 'relative flex items-center gap-2.5 px-1.5 py-1.5')}
      {line}
      {usageItem}
      {sharingItem}
      {usageItem || sharingItem ? line : null}
      {item('sign-out', t('account.signOut'), () => void askAccount(source.conn, 'signOut').then(answer => {
        // The menu is closed by then.
        if (answer.ok) return
        if (answer.reason === 'shares_pause') source.askPause()
        else source.say(problemText(answer.reason, t))
      }))}
    </div>
  )
}
