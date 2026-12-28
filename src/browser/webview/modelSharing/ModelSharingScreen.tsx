/**
 * Contract: the sharing screen (F-47), in the conversation's place like the
 * Sessions page. Every control takes effect at once. It stays while sharing is
 * turned off in it, so that can be undone and people can still be managed.
 */
import { XIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import type { BrowserBridgeTransport } from '../../bridge/browserBridgeProtocol'
import type { ModelSharingState } from '../../modelShare/modelSharingState'
import { useLocale, useT } from '../i18n'
import { getSystemPrefs } from '../nexusBridgeActions'
import type { SettingsSectionId } from '../settings/settingsNav'
import { LimitsGroup } from './LimitsGroup'
import { ModelsGroup, needsHighestEffort, useSharingModels } from './ModelsGroup'
import { Fold, useNow } from './parts'
import { PeopleGroup } from './PeopleGroup'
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
  const firstModelRef = useRef<HTMLInputElement>(null)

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

  const sharing = state?.sharing ?? null
  const refusing = sharing?.attention.map(item => (item.kind === 'provider' ? item.id : '')).join() ?? ''
  const { list, reload, failed } = useSharingModels(conn, sharing && `${sharing.models}:${refusing}`)
  return (
    <div
      ref={pageRef}
      role="region"
      aria-labelledby="model-sharing-title"
      data-testid="model-sharing-screen"
      onKeyDown={onKeyDown}
      className="@container h-full min-w-0 flex-1 overflow-y-auto bg-background"
    >
      <header className="sticky top-0 z-10 border-b bg-background">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-1 px-6 py-4">
          <div className="flex items-center gap-3">
            <h1
              ref={titleRef}
              id="model-sharing-title"
              tabIndex={-1}
              className="min-w-0 flex-1 truncate font-semibold text-[22px] leading-tight tracking-tight outline-none"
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
            <Button variant="ghost" size="icon-sm" onClick={close} aria-label={t('modelSharing.close')} data-testid="model-sharing-close">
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
              onChangeLimit={which => focusOn(`[data-testid="model-sharing-${which}"]`)}
              onChooseModels={() => {
                firstModelRef.current?.scrollIntoView({ block: 'center' })
                firstModelRef.current?.focus({ preventScroll: true })
              }}
            />
          ) : null}
        </div>
      </header>
      {state && sharing ? (
        <div className="mx-auto grid w-full max-w-[1200px] grid-cols-1 gap-8 px-6 py-6 @[960px]:grid-cols-[minmax(0,1fr)_360px] @[960px]:grid-rows-[auto_1fr]">
          <PeopleGroup sharing={sharing} conn={conn} now={now} />
          <div className="flex min-w-0 flex-col gap-8 @[960px]:row-span-2">
            <ModelsGroup
              sharing={sharing}
              conn={conn}
              list={list}
              reload={reload}
              failed={failed}
              firstRef={firstModelRef}
              onOpenModels={() => onOpenSettings('models')}
            />
            <LimitsGroup
              sharing={sharing}
              on={state.on}
              conn={conn}
              now={now}
              hasModelWithoutDefaultEffort={!!list?.models.some(needsHighestEffort)}
            />
            <Fold title={t('modelSharing.howTitle')} testId="model-sharing-how">
              <ul className="flex list-disc flex-col gap-2 ps-5 text-muted-foreground text-sm">
                {[...MEANING_KEYS, 'modelSharing.howRelay' as const, 'modelSharing.howAllowance' as const].map(key => (
                  <li key={key}>{t(key)}</li>
                ))}
              </ul>
            </Fold>
          </div>
          <UsageGroup conn={conn} now={now} about={String(sharing.cumulative.used)} />
        </div>
      ) : null}
    </div>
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
  onChooseModels,
}: {
  state: ModelSharingState
  conn: ModelSharingConnection
  transport: BrowserBridgeTransport
  onOpenSettings: (section: SettingsSectionId) => void
  onReview: () => void
  onChangeLimit: (which: 'daily' | 'total') => void
  onChooseModels: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const retry = useSharingAct(conn)
  const inBackground = useRunsInBackground(transport)
  const status = sharingStatus(state, t, locale)
  // Read out when how it stands changes, not at every request of the same person.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const spoken = useMemo(() => status.text, [status.spoken])

  const next = (key: Parameters<typeof t>[0], run: () => void, testId: string) => (
    <Button variant="outline" size="xs" onClick={run} data-testid={testId}>
      {t(key)}
    </Button>
  )
  const action =
    status.kind === 'awaiting' ? next('modelSharing.review', onReview, 'model-sharing-review')
    : status.kind === 'totalReached' ? next('modelSharing.changeLimit', () => onChangeLimit('total'), 'model-sharing-change-limit')
    : status.kind === 'dailyReached' ? next('modelSharing.changeLimit', () => onChangeLimit('daily'), 'model-sharing-change-limit')
    : status.kind === 'provider' ? next('modelSharing.openModels', () => onOpenSettings('models'), 'model-sharing-open-models')
    : status.kind === 'noModels' ? next('modelSharing.chooseModels', onChooseModels, 'model-sharing-choose-models')
    : null

  const third =
    status.kind === 'relay' ? (
      <>
        {t('modelSharing.relayUnreachableDetail')}
        {next('modelSharing.retryNow', () => void retry.act('retryRelay'), 'model-sharing-retry')}
        {next('modelSharing.openNetwork', () => onOpenSettings('network'), 'model-sharing-open-network')}
      </>
    ) : !state.on ? (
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
    </>
  )
}
