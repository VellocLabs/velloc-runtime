/** Contract: the pieces a sign-in is made of, wherever it is started (F-48): the two buttons, and what helps while the browser is open. */
import { useEffect, useState, type KeyboardEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

import { ACCOUNT_PROVIDERS, needsNewKey, type AccountAttempt } from '../../account/accountState'
import { useT } from '../i18n'
import { problemText, providerName } from './accountTexts'
import { ProviderMark } from './ProviderMark'
import { useAccountAct, type AccountSource } from './useAccount'

const LINK = 'rounded-sm text-muted-foreground text-[13px] underline underline-offset-2 outline-none hover:text-foreground focus-visible:focus-ring disabled:opacity-50'

export function LinkButton({ className, ...props }: React.ComponentProps<'button'>) {
  return <button type="button" className={cn(LINK, className)} {...props} />
}

/** A quiet link that opens what only some people want to read. */
export function LearnMore({ testId, className, children }: { testId: string; className?: string; children: React.ReactNode }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <>
      <LinkButton className={cn('self-start text-xs', className)} aria-expanded={open} onClick={() => setOpen(!open)} data-testid={testId}>{t('account.learnMore')}</LinkButton>
      {open ? children : null}
    </>
  )
}

/** A browser that is done comes back by itself well within this time. */
export const CODE_AFTER_MS = 15_000

function useIsLate(openedAt: number): boolean {
  const left = openedAt + CODE_AFTER_MS - Date.now()
  const [late, setLate] = useState(left <= 0)
  useEffect(() => {
    if (late) return
    const timer = setTimeout(() => setLate(true), left)
    return () => clearTimeout(timer)
    // One timer per opening: `left` shrinks with each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [late, openedAt])
  return late
}

export function Problem({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="text-[13px] text-destructive" data-testid="account-problem">{children}</p>
}

/** "Continue with Google / GitHub", with why the last press led nowhere. */
export function SignInButtons({ source }: { source: AccountSource }) {
  const t = useT()
  const { act, busy, problem } = useAccountAct(source.conn)
  const [pressed, setPressed] = useState<(typeof ACCOUNT_PROVIDERS)[number]>('google')
  const start = async (provider: (typeof ACCOUNT_PROVIDERS)[number]): Promise<void> => {
    setPressed(provider)
    // With a key that cannot be opened any more the press itself brings up the question, which goes on with `provider`.
    await act('signIn', { provider }, why => { if (needsNewKey(why)) source.askNewKey(why, provider) })
  }
  return (
    <div className="flex flex-col gap-2">
      {ACCOUNT_PROVIDERS.map(provider => (
        <Button
          key={provider}
          type="button"
          variant="outline"
          className="h-10 w-full gap-2.5 rounded-[10px] font-semibold"
          disabled={busy !== null}
          onClick={() => void start(provider)}
          data-testid={`account-continue-${provider}`}
        >
          <ProviderMark provider={provider} className="size-[18px]" />
          {t('account.continueWith', { service: providerName(provider, t) })}
        </Button>
      ))}
      {problem ? (
        <>
          <Problem>{problemText(problem, t, pressed)}</Problem>
          {needsNewKey(problem) ? null : (
            <LinkButton className="self-start" onClick={() => void start(pressed)} data-testid="account-try-again">{t('account.tryAgain')}</LinkButton>
          )}
        </>
      ) : null}
    </div>
  )
}

/** For a browser that shows nothing, or that does not come back by itself. */
export function WaitingHelp({ source, attempt }: { source: AccountSource; attempt: AccountAttempt }) {
  const t = useT()
  const { act, busy, problem } = useAccountAct(source.conn)
  const other = useAccountAct(source.conn)
  // The page's link leads to the app on the device that shows the page, so a remote client needs the code.
  const [codeOpen, setCodeOpen] = useState(source.isRemote)
  const [code, setCode] = useState('')
  const late = useIsLate(attempt.openedAt) || source.isRemote
  if (attempt.problem) {
    const again = needsNewKey(attempt.problem)
    return (
      <div className="flex flex-col items-start gap-1.5">
        <Problem>{problemText(problem ?? attempt.problem, t, attempt.provider)}</Problem>
        <LinkButton
          disabled={busy !== null}
          onClick={() => (again ? source.askNewKey(attempt.problem!, attempt.provider) : void act(source.isRemote && attempt.problem === 'browser_failed' ? 'openAgain' : 'retry'))}
          data-testid={again ? 'account-new-key' : 'account-try-again'}
        >
          {t(again ? 'account.newKey.open' : 'account.tryAgain')}
        </LinkButton>
      </div>
    )
  }
  const isReady = busy === null && !attempt.finishing && code.trim() !== ''
  const enter = (): void => {
    if (isReady) void act('enterCode', { code })
  }
  // Not a form of its own: it can stand in one, which Enter here must not send.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    enter()
  }
  return (
    <div className="flex flex-col items-start gap-1.5">
      <LinkButton disabled={attempt.finishing} onClick={() => void other.act('openAgain')} data-testid="account-open-again">{t('account.openAgain')}</LinkButton>
      {late ? (
        <LinkButton className="text-start" disabled={attempt.finishing} aria-expanded={codeOpen} onClick={() => setCodeOpen(!codeOpen)} data-testid="account-enter-code">{t('account.enterCode')}</LinkButton>
      ) : null}
      {other.problem ? <Problem>{problemText(other.problem, t, attempt.provider)}</Problem> : null}
      {codeOpen ? (
        <div className="flex w-full max-w-[280px] flex-col gap-1.5 pt-0.5">
          <div className="flex gap-1.5">
            <Input
              className="h-8 min-w-0 flex-1"
              value={code}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              maxLength={24}
              placeholder={t('account.codePlaceholder')}
              aria-label={t('account.codeLabel')}
              aria-invalid={problem !== null}
              onChange={event => setCode(event.target.value)}
              onKeyDown={onKeyDown}
              data-testid="account-code"
            />
            <Button type="button" size="sm" disabled={!isReady} onClick={enter} data-testid="account-code-ok">{t('account.codeOk')}</Button>
          </div>
        </div>
      ) : null}
      {problem ? <Problem>{problemText(problem, t, attempt.provider)}</Problem> : null}
    </div>
  )
}

/** What the service keeps of the person, and what it never gets. */
export function StoredList() {
  const t = useT()
  return (
    <ul className="list-disc space-y-1 ps-[18px] text-muted-foreground text-xs leading-relaxed" data-testid="account-stored">
      <li>{t('account.data.shown')}</li>
      <li>{t('account.data.stored')}</li>
      <li>{t('account.data.never')}</li>
    </ul>
  )
}
