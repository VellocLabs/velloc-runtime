/**
 * Contract: the sharing screen (F-47), in the conversation's place like the
 * Sessions page. While sharing is off only its header shows, with the switch.
 */
import { XIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import type { BrowserBridgeTransport } from '../../bridge/browserBridgeProtocol'
import type { ModelSharingState } from '../../modelShare/modelSharingState'
import { useT } from '../i18n'
import { getSystemPrefs } from '../nexusBridgeActions'
import type { SettingsSectionId } from '../settings/settingsNav'
import { SettingsCard } from '../settings/SettingsSubpageLayout'
import { DirectSwitch } from './DirectSwitch'
import { Fold, useNow } from './parts'
import { StartOverDialog } from './PersonDialogs'
import { SharedGroup, type OpenShare } from './SharedGroup'
import { sharingStatus, type SharingStatus } from './sharingStatus'
import { MEANING_KEYS, SharingSwitch } from './SharingSwitch'
import { UsageGroup } from './UsageGroup'
import { useModelSharing, useSharingAct, useSharingLinkUp, type ModelSharingConnection, type ModelSharingSource } from './useModelSharing'

export type ModelSharingScreenProps = {
  source: ModelSharingSource
  transport: BrowserBridgeTransport
  onOpenSettings: (section: SettingsSectionId) => void
}

export function ModelSharingScreen({ source, transport, onOpenSettings }: ModelSharingScreenProps) {
  const t = useT()
  const { conn, close } = source
  const state = useModelSharing(conn)
  const now = useNow()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const [openShare, setOpenShare] = useState<OpenShare>(null)

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
    return () => {
      // Everyone who joined has been seen once the screen was left.
      conn.request('modelSharing.markSeen', {}).catch(() => {})
    }
  }, [conn])
  const linkUp = useSharingLinkUp(conn)
  useEffect(() => {
    // With sharing off, a runtime loads its side only for whoever looks at it, and one that started again has not been asked.
    if (linkUp) conn.request('modelSharing.show', {}).catch(() => {})
  }, [conn, linkUp])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // A dialog or menu over the screen takes Escape for itself.
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    close()
  }
  const focusOn = (selector: string): void => {
    const found = pageRef.current?.querySelector<HTMLElement>(selector)
    found?.scrollIntoView({ block: 'center' })
    found?.focus({ preventScroll: true })
  }

  const on = state?.on ?? false
  useEffect(() => {
    if (!on) setOpenShare(null)
  }, [on])
  const sharing = on ? (state?.sharing ?? null) : null
  return (
    <div
      ref={pageRef}
      role="region"
      aria-labelledby="model-sharing-title"
      data-testid="model-sharing-screen"
      onKeyDown={onKeyDown}
      className="@container h-full min-w-0 flex-1 overflow-y-auto bg-background"
    >
      <header className="sticky top-0 z-10 mx-auto w-full max-w-[860px] bg-background px-6">
        <div className="flex flex-col gap-1 border-b py-4">
          <div className="flex items-center gap-3">
            <h1
              ref={titleRef}
              id="model-sharing-title"
              tabIndex={-1}
              className="min-w-0 truncate font-semibold text-[22px] leading-tight tracking-tight outline-none"
            >
              {t('modelSharing.title')}
            </h1>
            {state ? (
              <>
                <span aria-hidden className="text-muted-foreground text-sm">
                  {t(state.on ? 'modelSharing.statusOn' : 'modelSharing.statusOffShort')}
                </span>
                <SharingSwitch state={state} conn={conn} label={t('modelSharing.enable')} testId="model-sharing-switch" />
              </>
            ) : null}
            <Button
              variant="ghost"
              size="icon-sm"
              className="ms-auto"
              onClick={close}
              aria-label={t('modelSharing.close')}
              title={t('modelSharing.close')}
              data-testid="model-sharing-close"
            >
              <XIcon className="size-4" />
            </Button>
          </div>
          {state ? (
            <StatusLines
              state={state}
              conn={conn}
              transport={transport}
              onOpenSettings={onOpenSettings}
              onReview={() => focusOn('[data-awaiting] button')}
              onChangeLimit={id => setOpenShare({ id })}
            />
          ) : null}
        </div>
      </header>
      {state && sharing ? (
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-8 px-6 py-6">
          <SharedGroup
            sharing={sharing}
            on={state.on}
            conn={conn}
            now={now}
            openShare={openShare}
            setOpenShare={setOpenShare}
            onOpenModels={() => {
              setOpenShare(null)
              onOpenSettings('models')
            }}
          />
          <UsageGroup conn={conn} now={now} about={sharing.roster.map(person => person.lastUsedAt).join()} />
          <Direct on={sharing.direct} conn={conn} />
          <Fold title={t('modelSharing.howTitle')} testId="model-sharing-how">
            <ul className="flex list-disc flex-col gap-2 ps-5 text-muted-foreground text-sm">
              {[...MEANING_KEYS, 'modelSharing.howRelay' as const, 'modelSharing.howAllowance' as const].map(key => (
                <li key={key}>{t(key)}</li>
              ))}
            </ul>
          </Fold>
        </div>
      ) : null}
    </div>
  )
}

function Direct({ on, conn }: { on: boolean; conn: ModelSharingConnection }) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn)
  return (
    <SettingsCard className="px-4 py-3.5">
      <DirectSwitch
        on={on}
        hint={t('modelSharing.directHint')}
        disabled={busy}
        failed={failed !== null}
        onChange={next => void act('setDirect', { on: next })}
      />
    </SettingsCard>
  )
}

const DOTS: Record<SharingStatus['tone'], string> = {
  on: 'bg-success',
  quiet: 'bg-muted-foreground/50',
  warning: 'bg-warning',
  error: 'bg-destructive',
}

/** Whether sharing goes on with the window closed; null until known. */
function useRunsInBackground(transport: BrowserBridgeTransport): boolean | null {
  const [runs, setRuns] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    getSystemPrefs(transport).then(
      prefs => live && setRuns(prefs.backgroundModeEnabled),
      () => {},
    )
    return () => {
      live = false
    }
  }, [transport])
  return runs
}

function StatusLines({
  state,
  conn,
  transport,
  onOpenSettings,
  onReview,
  onChangeLimit,
}: {
  state: ModelSharingState
  conn: ModelSharingConnection
  transport: BrowserBridgeTransport
  onOpenSettings: (section: SettingsSectionId) => void
  onReview: () => void
  onChangeLimit: (share: string) => void
}) {
  const t = useT()
  const retry = useSharingAct(conn)
  const [startingOver, setStartingOver] = useState(false)
  const inBackground = useRunsInBackground(transport)
  const status = sharingStatus(state, t)
  // Read out when how it stands changes, not at every request of the same person.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const spoken = useMemo(() => status.text, [status.spoken])

  const next = (key: Parameters<typeof t>[0], run: () => void, testId: string) => (
    <Button variant="outline" size="xs" onClick={run} data-testid={testId}>
      {t(key)}
    </Button>
  )
  const action =
    status.kind === 'unreadable' ? next('modelSharing.startOver.open', () => setStartingOver(true), 'model-sharing-start-over')
    : status.kind === 'failed' ? next('modelSharing.retryNow', () => void retry.act('setOn', { on: true }), 'model-sharing-start-again')
    : status.kind === 'awaiting' ? next('modelSharing.review', onReview, 'model-sharing-review')
    : status.share !== undefined ? next('modelSharing.changeLimit', () => onChangeLimit(status.share!), 'model-sharing-change-limit')
    : status.kind === 'provider' ? next('modelSharing.openModels', () => onOpenSettings('models'), 'model-sharing-open-models')
    : null

  const third =
    status.kind === 'relay' ? (
      <>
        {t('modelSharing.relayUnreachableDetail')}
        {next('modelSharing.retryNow', () => void retry.act('retryRelay'), 'model-sharing-retry')}
        {next('modelSharing.openNetwork', () => onOpenSettings('network'), 'model-sharing-open-network')}
      </>
    ) : status.kind === 'unreadable' || status.kind === 'failed' ? null
    : !state.on ? (
      t('modelSharing.offReturnHint')
    ) : inBackground === false ? (
      <>
        {t('modelSharing.backgroundOffHint')}
        {next('modelSharing.openGeneral', () => onOpenSettings('general'), 'model-sharing-open-general')}
      </>
    ) : (
      t('modelSharing.runsWhile')
    )
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOTS[status.tone])} />
          <span className={cn('min-w-0', status.tone === 'error' && 'text-destructive')} data-testid="model-sharing-status" data-kind={status.kind}>
            {status.text}
          </span>
        </span>
        {action}
      </div>
      <span role="status" className="sr-only">
        {spoken}
      </span>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">{third}</div>
      {startingOver ? <StartOverDialog conn={conn} onClose={() => setStartingOver(false)} /> : null}
    </>
  )
}
