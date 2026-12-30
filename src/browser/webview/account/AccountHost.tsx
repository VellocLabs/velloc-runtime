/**
 * Contract: what the account says over any screen (F-48): the news that nobody
 * asked for, and the questions before this computer gets a new key and before
 * what is shared pauses.
 */
import { useEffect, useRef, useState } from 'react'

import { noteGreetingProfile } from '@/components/assistant-ui/new-session-greeting'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { AccountProblem, AccountProvider } from '../../account/accountState'
import { useT } from '../i18n'
import { useSettingsBridge } from '../nexusSettingsBridge'
import { profileSnapshot } from '../settings/clients'
import { noticeText, problemText } from './accountTexts'
import { ConfirmDialog } from './ConfirmDialog'
import { NO_FRAME, useByKeys } from './lastInput'
import { Problem } from './SignInParts'
import { askAccount, useAccountAct, useAccountState, type AccountConnection } from './useAccount'

const SHOWN_MS = 5_000

export type NewKeyQuestion = { problem: AccountProblem; provider: AccountProvider }

export function AccountHost({ conn, said, onSaid, newKey, onNewKey, pausing, onPaused }: {
  conn: AccountConnection
  /** What a control of this window wants said; `seq` tells two of the same apart. */
  said: { text: string; seq: number } | null
  onSaid: () => void
  newKey: NewKeyQuestion | null
  onNewKey: (question: NewKeyQuestion | null) => void
  /** The person wants to sign out, which pauses what is shared. */
  pausing: boolean
  onPaused: () => void
}) {
  const t = useT()
  const state = useAccountState(conn)
  const bridge = useSettingsBridge()
  const [shown, setShown] = useState<{ text: string; seq: string } | null>(null)

  const notice = state?.notice ?? null
  const text = notice && noticeText(notice, t)
  const noticeId = notice?.id
  useEffect(() => {
    if (noticeId === undefined || !text) return
    setShown({ text, seq: `notice-${noticeId}` })
    void askAccount(conn, 'noticeSeen', { id: noticeId })
  }, [conn, noticeId, text])
  useEffect(() => {
    if (!said) return
    setShown({ text: said.text, seq: `said-${said.seq}` })
    onSaid()
  }, [said, onSaid])
  const seq = shown?.seq
  useEffect(() => {
    if (seq === undefined) return
    const timer = setTimeout(() => setShown(null), SHOWN_MS)
    return () => clearTimeout(timer)
  }, [seq])

  const isIn = state?.account != null
  const isOut = state !== null && !isIn
  // Signed out some other way there is nothing left to ask.
  useEffect(() => { if (pausing && isOut) onPaused() }, [pausing, isOut, onPaused])

  // A sign-in or another computer can change the name the greeting says.
  const fullName = state?.fullName
  const known = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (fullName === undefined || !bridge) return
    const before = known.current
    known.current = fullName
    if (before === undefined || before === fullName) return
    profileSnapshot(bridge).then(({ values }) => noteGreetingProfile(values), () => {})
  }, [bridge, fullName])

  return (
    <>
      {shown ? (
        <div className="pointer-events-none fixed inset-x-0 top-14 z-[60] flex justify-center px-4">
          <div role="status" aria-live="polite" className="rounded-full bg-foreground px-4 py-2 text-[13px] text-background shadow-lg" data-testid="account-notice">
            {shown.text}
          </div>
        </div>
      ) : null}
      {newKey ? <NewKeyDialog conn={conn} question={newKey} onClose={() => onNewKey(null)} /> : null}
      {pausing && isIn ? (
        <ConfirmDialog
          conn={conn}
          title={t('account.pause.title')}
          body={t('account.pause.body')}
          confirm={t('account.signOut')}
          request={['signOut', { agreed: true }]}
          mild
          testId="account-pause-dialog"
          onClose={onPaused}
        />
      ) : null}
    </>
  )
}

function NewKeyDialog({ conn, question: { provider }, onClose }: { conn: AccountConnection; question: NewKeyQuestion; onClose: () => void }) {
  const t = useT()
  const { act, busy, problem: failed } = useAccountAct(conn)
  const waits = useAccountState(conn)?.attempt != null
  const byKeys = useByKeys()
  const goOn = async (): Promise<void> => {
    // With a code that waits the sign-in ends by this; without one it starts now.
    if (!(await act('renewKey'))) return
    if (waits || (await act('signIn', { provider }))) onClose()
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className={byKeys ? 'max-w-[420px]' : `max-w-[420px] ${NO_FRAME}`} data-testid="account-new-key-dialog">
        <DialogHeader>
          <DialogTitle>{t('account.newKey.title')}</DialogTitle>
          <DialogDescription>{t('account.newKey.body')}</DialogDescription>
        </DialogHeader>
        {failed ? <Problem>{problemText(failed, t, provider)}</Problem> : null}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>{t('account.cancel')}</Button>
          <Button variant="destructive" size="sm" disabled={busy !== null} onClick={() => void goOn()} data-testid="account-new-key-confirm">{t('account.newKey.confirm')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
