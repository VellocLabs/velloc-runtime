/**
 * Contract: the sharing screen (F-47), in the conversation's place like the
 * Sessions page. While sharing is off it is the title with the switch and one
 * line, so that a slip can be undone; it is reached only while sharing is on.
 */
import { XIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

import type { BrowserBridgeTransport } from '../../bridge/browserBridgeProtocol'
import { endsByStartingOver, type ModelSharingState } from '../../modelShare/modelSharingState'
import { useT } from '../i18n'
import { getSystemPrefs } from '../nexusBridgeActions'
import type { SettingsSectionId } from '../settings/settingsNav'
import type { ListedProviders } from './ModelPicker'
import { Fold, useNow } from './parts'
import { StartOverDialog } from './PersonDialogs'
import { SharedGroup, type OpenShare } from './SharedGroup'
import { sharingStatus, type SharingStatus } from './sharingStatus'
import { MEANING_KEYS, MORE_MEANING_KEYS, SharingSwitch } from './SharingSwitch'
import { RemovedUsage } from './UsageDetails'
import { useModelSharing, useSharingAct, type ModelSharingConnection, type ModelSharingSource } from './useModelSharing'

export type ModelSharingScreenProps = {
  source: ModelSharingSource
  transport: BrowserBridgeTransport
  onOpenSettings: (section: SettingsSectionId) => void
  /** The model this person works with now; a new link starts with it. */
  currentModel?: { providerId: string; modelId: string } | null
  /** The providers in the order, and by the names, that the model picker has them. */
  providers?: ListedProviders
}

export function ModelSharingScreen({ source, transport, onOpenSettings, currentModel = null, providers }: ModelSharingScreenProps) {
  const t = useT()
  const { conn, close } = source
  const state = useModelSharing(conn)
  const now = useNow()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const [openShare, setOpenShare] = useState<OpenShare>(null)

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
    return () => {
      // Everyone who joined has been seen once the screen was left.
      conn.request('modelSharing.markSeen', {}).catch(() => {})
    }
  }, [conn])
  const isOff = state?.on === false
  useEffect(() => {
    if (!isOff) return
    setOpenShare(null)
    // What had the focus may be gone with the rest of the page.
    if (document.activeElement === document.body) titleRef.current?.focus({ preventScroll: true })
  }, [isOff])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // A dialog or menu over the screen takes Escape for itself.
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    close()
  }
  const sharing = state?.on ? state.sharing : null
  return (
    <div
      role="region"
      aria-labelledby="model-sharing-title"
      data-testid="model-sharing-screen"
      onKeyDown={onKeyDown}
      className="@container h-full min-w-0 flex-1 overflow-y-auto bg-background"
    >
      <header className="sticky top-0 z-10 mx-auto w-full max-w-[940px] bg-background px-7">
        <div className="flex flex-col gap-1 border-b pt-[26px] pb-[18px]">
          <div className="mb-1 flex items-center gap-3">
            <h1
              ref={titleRef}
              id="model-sharing-title"
              tabIndex={-1}
              className="min-w-0 truncate font-semibold text-[26px] leading-8 outline-none"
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
              onChangeLimit={id => setOpenShare({ id })}
            />
          ) : null}
        </div>
      </header>
      {sharing ? (
        <div className="mx-auto flex w-full max-w-[940px] flex-col gap-[30px] px-7 pt-[30px] pb-11">
          <SharedGroup
            sharing={sharing}
            conn={conn}
            now={now}
            openShare={openShare}
            setOpenShare={setOpenShare}
            currentModel={currentModel}
            listed={providers}
            onOpenModels={() => {
              setOpenShare(null)
              onOpenSettings('models')
            }}
          />
          <div className="flex flex-col gap-1.5">
            <RemovedUsage conn={conn} now={now} about={sharing.roster.map(person => person.id).join()} />
            <Fold title={t('modelSharing.settingsTitle')} testId="model-sharing-settings">
              <Direct on={sharing.direct} conn={conn} />
            </Fold>
            <Fold title={t('modelSharing.howTitle')} testId="model-sharing-how">
              <ul className="flex list-disc flex-col gap-1.5 ps-[18px] text-muted-foreground text-sm">
                {[...MEANING_KEYS, ...MORE_MEANING_KEYS].map(key => (
                  <li key={key}>{t(key)}</li>
                ))}
              </ul>
            </Fold>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** The switch that lets their computers connect without the relay. */
function Direct({ on, conn }: { on: boolean; conn: ModelSharingConnection }) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn)
  return (
    <div className="flex items-start gap-2.5 py-2 text-sm" data-testid="shared-direct">
      <Switch
        checked={on}
        disabled={busy}
        onCheckedChange={next => void act('setDirect', { on: next })}
        aria-labelledby="model-sharing-direct"
        aria-describedby="model-sharing-direct-hint"
        data-testid="shared-direct-switch"
      />
      <div className="min-w-0">
        <div id="model-sharing-direct" className="font-semibold">{t('modelSharing.directLabel')}</div>
        <p id="model-sharing-direct-hint" className="text-muted-foreground text-xs">{t('modelSharing.directHint')}</p>
        {failed !== null ? <p role="alert" className="text-destructive text-xs">{t('modelSharing.actionFailed')}</p> : null}
      </div>
    </div>
  )
}

const DOTS: Record<SharingStatus['tone'], string> = {
  on: 'bg-success',
  quiet: 'bg-muted-foreground/50',
  warning: 'bg-warning',
  error: 'bg-destructive',
}

/** A press that dials rests this long: more of them reach nobody sooner. */
const RETRY_REST_MS = 5_000

/** True from a call of the second for `ms`. */
function useRest(ms: number): [boolean, () => void] {
  const [resting, setResting] = useState(false)
  useEffect(() => {
    if (!resting) return
    const timer = setTimeout(() => setResting(false), ms)
    return () => clearTimeout(timer)
  }, [resting, ms])
  return [resting, () => setResting(true)]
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
  onChangeLimit,
}: {
  state: ModelSharingState
  conn: ModelSharingConnection
  transport: BrowserBridgeTransport
  onOpenSettings: (section: SettingsSectionId) => void
  onChangeLimit: (share: string) => void
}) {
  const t = useT()
  const retry = useSharingAct(conn)
  const [isRetryResting, restRetry] = useRest(RETRY_REST_MS)
  const [startingOver, setStartingOver] = useState(false)
  useEffect(() => {
    if (!state.on) setStartingOver(false)
  }, [state.on])
  const inBackground = useRunsInBackground(transport)
  const status = sharingStatus(state, t)
  // Read out when how it stands changes, not at every request of the same person.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const spoken = useMemo(() => status.text, [status.spoken])

  const next = (key: Parameters<typeof t>[0], run: () => void, testId: string, disabled = false) => (
    <Button variant="outline" size="xs" disabled={disabled} onClick={run} data-testid={testId}>
      {t(key)}
    </Button>
  )
  const action =
    endsByStartingOver(state.problem) ? next('modelSharing.startOver.open', () => setStartingOver(true), 'model-sharing-start-over')
    : status.kind === 'failed' ? next('modelSharing.retryNow', () => void retry.act('setOn', { on: true }), 'model-sharing-start-again')
    : status.share !== undefined ? next('modelSharing.changeLimit', () => onChangeLimit(status.share!), 'model-sharing-change-limit')
    : status.kind === 'provider' ? next('modelSharing.openModels', () => onOpenSettings('models'), 'model-sharing-open-models')
    : null

  const third =
    status.kind === 'relay' ? (
      <>
        {t('modelSharing.relayUnreachableDetail')}
        {next('modelSharing.retryNow', () => {
          restRetry()
          void retry.act('retryRelay')
        }, 'model-sharing-retry', isRetryResting)}
        {next('modelSharing.openNetwork', () => onOpenSettings('network'), 'model-sharing-open-network')}
      </>
    ) : status.kind === 'problem' || status.kind === 'failed' ? null
    : !state.on ? null
    : inBackground === false && !state.staysRunning ? (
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
      {third ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">{third}</div> : null}
      {startingOver ? <StartOverDialog conn={conn} newKey={state.problem === 'key_unreadable'} onClose={() => setStartingOver(false)} /> : null}
    </>
  )
}
