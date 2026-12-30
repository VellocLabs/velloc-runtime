/**
 * Contract: the account in the Profile group of Settings (F-48): its first row
 * and, for the signed-in person, the fold with their sign-in methods, their
 * computers and their data. Both render nothing off the beta channel, and a
 * connection that may not change the account itself gets no control for it.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

import { ACCOUNT_CAPABILITY, ACCOUNT_PROVIDERS, type AccountDevice, type AccountProvider, type AccountState } from '../../account/accountState'
import { useLocale, useT } from '../i18n'
import { cn } from '@/lib/utils'
import { Fold } from '../modelSharing/parts'
import { AccountAvatar } from './AccountAvatar'
import {
  currentIdentity, lastUsedText, problemText, providerName, shownName, waitingText,
} from './accountTexts'
import { ConfirmDialog } from './ConfirmDialog'
import { IdentityLine } from './IdentityLine'
import { NO_FRAME, useByKeys } from './lastInput'
import { PICTURE_TYPES, pictureFrom } from './pictureFile'
import { ProviderMark } from './ProviderMark'
import { LearnMore, LinkButton, Problem, SignInButtons, StoredList, WaitingHelp } from './SignInParts'
import { askAccount, useAccount, useAccountAct, type AccountSource } from './useAccount'

type Shown = { source: AccountSource; state: AccountState }

export function ProfileAccountRow() {
  const shown = useAccount()
  if (!shown) return null
  return <ProfileAccountCard {...shown} />
}

function ProfileAccountCard(shown: Shown) {
  const { state, source } = shown
  const byKeys = useByKeys()
  const { account } = state
  // One that changes the account itself waits for the desktop only.
  const attempt = source.isRemote && state.attempt?.purpose !== 'signIn' ? null : state.attempt
  return (
    <div className={cn('flex flex-col gap-3 border-b px-4 py-3.5', !byKeys && NO_FRAME)} data-testid="account-profile">
      {account ? <SignedIn {...shown} /> : null}
      {attempt ? <Waiting {...shown} /> : account ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <AccountAvatar conn={source.conn} name={shownName(state)} account={null} big />
          <NotSignedIn source={source} />
        </div>
      )}
    </div>
  )
}

function NotSignedIn({ source }: { source: AccountSource }) {
  const t = useT()
  return (
    <>
      <div className="min-w-[140px] flex-1 font-semibold text-sm">{t('account.notSignedIn')}</div>
      <div className="w-full max-w-[260px]"><SignInButtons source={source} /></div>
    </>
  )
}

function Waiting({ source, state: { attempt, account } }: Shown) {
  const t = useT()
  if (!attempt) return null
  return (
    <div className="flex items-start gap-3" data-testid="account-waiting">
      {account ? null : <AccountAvatar conn={source.conn} name="" account={null} big />}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="text-sm">{waitingText(attempt, t)}</div>
        <WaitingHelp key={attempt.id} source={source} attempt={attempt} />
      </div>
      {attempt.finishing ? null : (
        <Button variant="outline" size="sm" onClick={() => void askAccount(source.conn, 'cancel')} data-testid="account-profile-cancel">{t('account.cancel')}</Button>
      )}
    </div>
  )
}

function SignedIn({ source, state }: Shown) {
  const t = useT()
  const { act, busy, problem } = useAccountAct(source.conn)
  const identity = currentIdentity(state)
  useEffect(() => { void askAccount(source.conn, 'refresh') }, [source.conn])
  return (
    <div className="flex flex-wrap items-center gap-3">
      <AccountAvatar conn={source.conn} name={shownName(state)} account={state.account} big />
      <div className="min-w-[140px] flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-semibold text-sm" title={shownName(state)}>{shownName(state)}</span>
          {identity ? <Badge variant="secondary">{providerName(identity.provider, t)}</Badge> : null}
        </div>
        {identity ? <IdentityLine identity={identity} mark={false} /> : null}
      </div>
      <div className="flex items-center gap-2">
        {source.conn.can(ACCOUNT_CAPABILITY, 'setPicture') ? <PictureMenu source={source} state={state} /> : null}
        <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void act('signOut', {}, why => { if (why === 'shares_pause') source.askPause() })} data-testid="account-sign-out">{t('account.signOut')}</Button>
      </div>
      {problem ? <Problem>{problemText(problem, t)}</Problem> : null}
    </div>
  )
}

const ITEM = 'flex cursor-default select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-highlight'

function PictureMenu({ source, state: { account } }: Shown) {
  const t = useT()
  const { act, busy, problem } = useAccountAct(source.conn)
  const [unusable, setUnusable] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const upload = async (picked: File | undefined): Promise<void> => {
    if (!picked) return
    const data = await pictureFrom(picked)
    setUnusable(data === null)
    if (data !== null) await act('setPicture', { data })
  }
  const shownProblem = unusable ? 'bad_picture' : problem
  return (
    <div className="relative">
      <input
        ref={file}
        type="file"
        accept={PICTURE_TYPES.join(',')}
        className="hidden"
        onChange={event => {
          void upload(event.target.files?.[0])
          event.target.value = ''
        }}
        data-testid="account-picture-file"
      />
      <DropdownMenuPrimitive.Root>
        <DropdownMenuPrimitive.Trigger asChild>
          <Button variant="outline" size="sm" disabled={busy !== null} data-testid="account-change-picture">{t('account.picture.change')}</Button>
        </DropdownMenuPrimitive.Trigger>
        <DropdownMenuPrimitive.Portal>
          <DropdownMenuPrimitive.Content align="end" sideOffset={4} className="z-50 w-60 overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md outline-none">
            <DropdownMenuPrimitive.Item className={ITEM} onSelect={() => file.current?.click()} data-testid="account-picture-upload">{t('account.picture.upload')}</DropdownMenuPrimitive.Item>
            {account?.identities.map(({ provider }) => (
              <DropdownMenuPrimitive.Item key={provider} className={ITEM} onSelect={() => { setUnusable(false); void act('providerPicture', { provider }) }} data-testid={`account-picture-${provider}`}>
                {t('account.picture.useProvider', { service: providerName(provider, t) })}
              </DropdownMenuPrimitive.Item>
            ))}
            {account?.picture ? (
              <DropdownMenuPrimitive.Item className={ITEM} onSelect={() => { setUnusable(false); void act('removePicture') }} data-testid="account-picture-remove">{t('account.picture.remove')}</DropdownMenuPrimitive.Item>
            ) : null}
            <div className="px-2 pt-1 pb-1.5 text-muted-foreground text-xs">{t('account.picture.rule')}</div>
          </DropdownMenuPrimitive.Content>
        </DropdownMenuPrimitive.Portal>
      </DropdownMenuPrimitive.Root>
      {shownProblem ? <Problem>{problemText(shownProblem, t)}</Problem> : null}
    </div>
  )
}

export function ProfileAccountFold() {
  const t = useT()
  const shown = useAccount()
  const [open, setOpen] = useState(false)
  const byKeys = useByKeys()
  const conn = shown?.source.conn
  const isShown = conn?.can(ACCOUNT_CAPABILITY, 'devices') ?? false
  const failed = isShown ? shown?.state.linkFailure?.id : undefined
  // Why a connection failed is there until the person leaves the page.
  useEffect(() => {
    if (!conn || failed === undefined) return
    return () => { void askAccount(conn, 'noticeSeen', { id: failed }) }
  }, [conn, failed])
  if (!shown?.state.account || !isShown) return null
  return (
    <div className={cn('border-t px-4 py-3', !byKeys && NO_FRAME)} data-testid="account-fold">
      <Fold title={t('account.fold')} open={open} onOpenChange={setOpen} testId="account-fold-toggle">
        <div className="flex flex-col gap-5 pt-1 pb-1">
          <Methods {...shown} />
          <Devices {...shown} />
          <YourData {...shown} />
        </div>
      </Fold>
    </div>
  )
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold text-sm">{title}</h3>
      {children}
    </section>
  )
}

function Methods({ source, state: { account, attempt, linkFailure } }: Shown) {
  const t = useT()
  const { act, busy, problem } = useAccountAct(source.conn)
  const [pressed, setPressed] = useState<{ provider: AccountProvider; connects: boolean } | null>(null)
  const identities = account?.identities ?? []
  const only = identities.length === 1
  return (
    <Group title={t('account.methods.title')}>
      <ul className="divide-y divide-border/60">
        {ACCOUNT_PROVIDERS.map(provider => {
          const identity = identities.find(one => one.provider === provider)
          const press = (): void => {
            setPressed({ provider, connects: !identity })
            void act(identity ? 'unlink' : 'link', { provider })
          }
          const hint = t('account.methods.connectHint', { service: providerName(provider, t) })
          const failed = identity ? null
            : problem && pressed?.connects && pressed.provider === provider ? problemText(problem, t, provider)
            : linkFailure?.provider === provider ? problemText(linkFailure.problem, t, linkFailure.at) : null
          return (
            <li key={provider} className="flex flex-col gap-1 py-2" data-testid={`account-method-${provider}`}>
              <div className="flex items-center gap-3">
                <ProviderMark provider={provider} className="size-4 shrink-0" />
                <span className="w-16 shrink-0 text-sm">{providerName(provider, t)}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs" title={identity ? identity.email ?? undefined : hint} data-testid={`account-method-${provider}-line`}>
                  {identity ? [t('account.methods.connected'), identity.login ? `@${identity.login}` : identity.email].filter(Boolean).join(' · ') : hint}
                </span>
                {/* A disabled button takes no pointer: its place says why. */}
                <span title={identity && only ? t('account.methods.needOne') : undefined} data-testid={`account-method-${provider}-why`}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== null || attempt !== null || (identity !== undefined && only)}
                    onClick={press}
                    data-testid={`account-method-${provider}-${identity ? 'disconnect' : 'connect'}`}
                  >
                    {t(identity ? 'account.methods.disconnect' : 'account.methods.connect')}
                  </Button>
                </span>
              </div>
              {failed ? <div className="ps-7"><Problem>{failed}</Problem></div> : null}
            </li>
          )
        })}
      </ul>
      {problem && pressed && !pressed.connects ? <Problem>{problemText(problem, t, pressed.provider)}</Problem> : null}
    </Group>
  )
}

function Devices({ source }: Shown) {
  const t = useT()
  const locale = useLocale()
  const { act, busy, problem } = useAccountAct(source.conn)
  const [devices, setDevices] = useState<AccountDevice[] | null>(null)
  const [revoking, setRevoking] = useState<AccountDevice | null>(null)
  const load = useCallback(async () => {
    const answer = await act<{ devices: AccountDevice[] }>('devices')
    if (answer) setDevices(answer.devices)
  }, [act])
  useEffect(() => { void load() }, [load])
  const now = Date.now()
  return (
    <Group title={t('account.devices.title')}>
      {problem ? (
        <div className="flex flex-col items-start gap-1.5">
          <Problem>{problemText(problem, t)}</Problem>
          <LinkButton onClick={() => void load()} data-testid="account-devices-again">{t('account.tryAgain')}</LinkButton>
        </div>
      ) : null}
      {devices === null && busy ? <p className="text-muted-foreground text-xs">{t('settings.loading')}</p> : null}
      <ul className="divide-y divide-border/60">
        {devices?.map(device => (
          <li key={device.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2" data-testid="account-device" data-current={device.current}>
            <div className="flex min-w-[160px] flex-1 items-center gap-2 text-sm">
              <span className="truncate" title={device.name}>{device.name}</span>
              {device.current ? <Badge variant="secondary">{t('account.devices.this')}</Badge> : null}
            </div>
            <span className="text-muted-foreground text-xs">{device.os}</span>
            <span className="text-muted-foreground text-xs">
              {device.current ? t('account.devices.now') : device.signedIn ? lastUsedText(device.lastUsedAt, now, locale) : t('account.devices.signedOut')}
            </span>
            {device.current ? null : (
              <Button variant="outline" size="sm" onClick={() => setRevoking(device)} data-testid="account-device-revoke">{t(device.signedIn ? 'account.signOut' : 'account.devices.remove')}</Button>
            )}
          </li>
        ))}
      </ul>
      {revoking ? (
        <ConfirmDialog
          conn={source.conn}
          title={t(revoking.signedIn ? 'account.revoke.title' : 'account.revoke.titleRemove', { name: revoking.name })}
          body={t('account.revoke.body')}
          confirm={t(revoking.signedIn ? 'account.signOut' : 'account.devices.remove')}
          request={['revokeDevice', { id: revoking.id }]}
          testId="account-revoke-dialog"
          onClose={() => setRevoking(null)}
          onDone={() => {
            source.say(t(revoking.signedIn ? 'account.revoke.done' : 'account.revoke.doneRemove', { name: revoking.name }))
            void load()
          }}
        />
      ) : null}
    </Group>
  )
}

function YourData({ source }: Shown) {
  const t = useT()
  const [asking, setAsking] = useState(false)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => setAsking(true)} data-testid="account-delete">{t('account.delete.open')}</Button>
      <LearnMore testId="account-your-data" className="self-center"><StoredList /></LearnMore>
      {asking ? (
        <ConfirmDialog
          conn={source.conn}
          title={t('account.delete.title')}
          body={t('account.delete.body')}
          more={t('account.delete.more')}
          confirm={t('account.delete.confirm')}
          request={['deleteAccount', {}]}
          testId="account-delete-dialog"
          onClose={() => setAsking(false)}
        />
      ) : null}
    </div>
  )
}
