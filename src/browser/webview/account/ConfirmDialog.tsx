/** Contract: the question before something the person cannot simply take back in the account (F-48). */
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

import type { AccountAction } from '../../account/accountState'
import { useT } from '../i18n'
import { problemText } from './accountTexts'
import { NO_FRAME, useByKeys } from './lastInput'
import { LearnMore, Problem } from './SignInParts'
import { askAccount, type AccountConnection } from './useAccount'

/** Stays open while it could not be done. */
export function ConfirmDialog({ conn, title, body, more, confirm, request: [action, payload], mild = false, testId, onClose, onDone }: {
  conn: AccountConnection
  title: string
  body: string
  /** What only some people want to read; opened by a link. */
  more?: string
  confirm: string
  request: [Extract<AccountAction, 'revokeDevice' | 'deleteAccount' | 'signOut'>, object]
  /** It can be undone. */
  mild?: boolean
  testId: string
  onClose: () => void
  onDone?: () => void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Parameters<typeof problemText>[0] | null>(null)
  const byKeys = useByKeys()
  const goOn = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    const answer = await askAccount(conn, action, payload)
    setBusy(false)
    // The person signs in once more, which the row above asks for.
    if (!answer.ok && answer.reason !== 'confirming') return setProblem(answer.reason)
    onClose()
    if (answer.ok) onDone?.()
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className={cn('max-w-[420px]', !byKeys && NO_FRAME)} data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        {more ? (
          <div className="flex flex-col gap-1.5">
            <LearnMore testId={`${testId}-more`}><p className="text-muted-foreground text-xs leading-relaxed">{more}</p></LearnMore>
          </div>
        ) : null}
        {problem ? <Problem>{problemText(problem, t)}</Problem> : null}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>{t('account.cancel')}</Button>
          <Button variant={mild ? 'default' : 'destructive'} size="sm" disabled={busy} onClick={() => void goOn()} data-testid={`${testId}-confirm`}>{confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
