/**
 * Contract: one shared provider's own page (F-47). Opening it checks once;
 * after that only *Refresh* does, so the relay does not see this person there
 * all the time. There is nothing to set up: whose key and which provider
 * answers is the sharer's, and is not known here.
 */
import { TriangleAlertIcon } from 'lucide-react'
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import type { CheckOutcome, SharedProviderView } from '../../modelShare/consumer/sharedProvidersState'
import { useLocale, useT } from '../i18n'
import { DirectSwitch } from '../modelSharing/DirectSwitch'
import { WayMark } from '../modelSharing/WayMark'
import { NameField } from '../modelSharing/fields'
import { Fold, UseBar, useNow } from '../modelSharing/parts'
import { askNames } from '../modelSharing/askTexts'
import { compact, day } from '../modelSharing/sharingFormat'
import { ModelSharingContext, type ModelSharingConnection } from '../modelSharing/useModelSharing'
import { usePlanResetText } from '../planUsageLabels'
import { SettingsCard, SettingsSection } from '../settings/SettingsSubpageLayout'
import { AllowanceLine, TrustParagraphs } from './facts'
import { ReplaceInviteDialog } from './ReplaceInviteDialog'
import { ToneDot } from './SharedRow'
import { StartOverButton } from './StartOverButton'
import { checkedLine, disputeText, endsSoon, showsModels, stateCard, type Words } from './sharedTexts'
import { askSharedProviders, useSharedProvider } from './useSharedProviders'

export type SharedProviderPageProps = {
  id: string
  name: string
  isNameTaken: (name: string) => boolean
  labelOf: (id: string) => string | undefined
  onRename: (name: string) => void
  onRemove: () => void
}

export function SharedProviderPage(props: SharedProviderPageProps) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const conn = useContext(ModelSharingContext)?.conn
  const view = useSharedProvider(props.id)
  const [replacing, setReplacing] = useState(false)
  const pasteNew = (
    <Button variant="outline" size="sm" onClick={() => setReplacing(true)} data-testid="shared-replace">
      {t('settings.models.shared.replaceInvite')}
    </Button>
  )
  /** Only a new invite helps: its button stands first. */
  const replaceFirst = view ? stateCard(view, { t, locale, now }).replace : false
  return (
    <div className="flex flex-col gap-6" data-testid="shared-provider-page">
      {conn && view ? <State id={props.id} conn={conn} view={view} replace={replaceFirst ? pasteNew : null} /> : null}
      <SettingsCard>
        <div className={CARD_ROW}><RenameField {...props} /></div>
        {conn && view ? <div className={CARD_ROW}><Direct view={view} conn={conn} /></div> : null}
        {conn && view ? <GivenInfo conn={conn} view={view} /> : null}
      </SettingsCard>
      {view ? <Trust name={view.sharerName} /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        {conn && view && !replaceFirst ? pasteNew : null}
        <Button
          variant="outline"
          size="sm"
          className="text-destructive"
          onClick={props.onRemove}
          data-testid="shared-remove"
        >
          {t('settings.models.shared.remove')}
        </Button>
      </div>
      {conn && view && replacing ? (
        <ReplaceInviteDialog
          id={props.id}
          sharerName={view.sharerName}
          conn={conn}
          labelOf={props.labelOf}
          onClose={() => setReplacing(false)}
        />
      ) : null}
    </div>
  )
}

const CARD_ROW = 'px-4 py-3.5'

function Trust({ name }: { name: string }) {
  const t = useT()
  return (
    <div className="flex flex-col gap-1 text-muted-foreground text-sm">
      <p>{t('settings.models.shared.trustSummary', { name })}</p>
      <Fold title={t('settings.models.shared.trustTitle', { name })} testId="shared-trust-open">
        <div className="flex flex-col gap-2">
          <TrustParagraphs name={name} />
        </div>
      </Fold>
    </div>
  )
}

function State({ id, conn, view, replace }: {
  id: string
  conn: ModelSharingConnection
  view: SharedProviderView
  /** The button for a new invite, when only that helps. */
  replace: ReactNode
}) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const resetText = usePlanResetText()
  const [failed, setFailed] = useState(false)
  const known = `${id} ${view.status} ${view.checkedAt}`
  const knownNow = useRef(known)
  knownNow.current = known
  /** What was known when a check could not use this computer's key, which changes none of it; news of the provider ends that. */
  const [lockedAt, setLockedAt] = useState<string | null>(null)
  const check = useCallback((pressed = false) => {
    setFailed(false)
    askSharedProviders<CheckOutcome>(conn, 'check', { id, ...(pressed ? { pressed } : {}) }).then(
      ({ status }) => setLockedAt(status === 'key_locked' ? knownNow.current : null),
      () => {
        setLockedAt(null)
        setFailed(true)
      },
    )
  }, [conn, id])
  useEffect(() => check(), [check])

  const words = { t, locale, now }
  const name = view.sharerName
  const card = stateCard(lockedAt === known ? { ...view, status: 'key_locked' } : view, words)
  const line = checkedLine(view, words)
  const soon = endsSoon(view, words)
  const { allowance } = view
  const current = allowance !== null && showsModels(view)
  const used = allowance && (allowance.isBudget || allowance.resetsAt > now) ? Math.round(allowance.usedPercent) : null
  return (
    <>
      <BillDispute conn={conn} view={view} words={words} />
      <section
        className={cn(
          'flex flex-col gap-4 rounded-xl border px-4 py-3.5 text-sm',
          card.tone === 'warn' ? 'border-warning/30 bg-warning/10' : 'border-border/70 bg-card',
        )}
        data-testid="shared-state"
        data-status={view.status}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 basis-64 gap-2.5" role="status">
            {card.tone === 'warn'
              ? <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
              : <ToneDot tone={card.tone} className="mt-1.5" />}
            <div className="min-w-0">
              <p>{card.text}</p>
              {line ? <p className="text-muted-foreground text-xs">{line}</p> : null}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            {replace}
            {view.status === 'key_unreadable' ? <StartOverButton conn={conn} /> : null}
            <Button variant="outline" size="sm" disabled={view.checking} onClick={() => check(true)} data-testid="shared-refresh">
              {t('settings.models.shared.refresh')}
            </Button>
          </div>
        </div>
        {failed ? <p role="alert" className="text-destructive text-xs">{t('modelSharing.actionFailed')}</p> : null}
        {current ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
              <h3 className="font-medium">{t(allowance.isBudget ? 'settings.models.shared.budgetTitle' : 'settings.models.shared.allowanceTitle')}</h3>
              <span className="text-muted-foreground text-xs"><AllowanceLine units={allowance.perDay} isBudget={allowance.isBudget} /></span>
            </div>
            {used !== null ? (
              <UseBar
                used={allowance.usedPercent}
                limit={100}
                text={[t('settings.models.shared.allowanceUsed', { pct: used }), allowance.isBudget ? null : resetText(allowance.resetsAt * 1000, now * 1000)]
                  .filter(Boolean)
                  .join(' · ')}
              />
            ) : null}
          </div>
        ) : null}
        {current && allowance.sharingEnds > 0 ? (
          <div className="text-xs">
            <p className="text-muted-foreground">{t('settings.models.shared.sharedUntil', { date: day(allowance.sharingEnds, now, locale) })}</p>
            {soon ? <p className="text-warning">{soon}</p> : null}
          </div>
        ) : null}
      </section>
      <SettingsSection title={t('settings.models.shared.previewModels')} description={t('settings.models.shared.modelsHint', { name })} className="mt-0">
        <Models view={view} />
      </SettingsSection>
    </>
  )
}

/** The sharer's figures for a reply that this computer does not accept, and the way to go on. */
function BillDispute({ conn, view, words }: { conn: ModelSharingConnection; view: SharedProviderView; words: Words }) {
  const { t } = words
  const [failed, setFailed] = useState(false)
  const said = disputeText(view, words)
  if (!said) return null
  const accept = (): void => {
    setFailed(false)
    askSharedProviders(conn, 'acceptBill', { id: view.id }).catch(() => setFailed(true))
  }
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3.5 text-sm" data-testid="shared-bill-dispute">
      <div className="flex gap-2.5" role="status">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="font-medium">{t('settings.models.shared.billTitle')}</h3>
          <p>{said.stated} {said.why}</p>
          <p className="text-muted-foreground text-xs">{t('settings.models.shared.billHint', { name: view.sharerName })}</p>
        </div>
      </div>
      <div className="flex justify-end">
        <Button variant="outline" size="sm" onClick={accept} data-testid="shared-bill-accept">
          {t('settings.models.shared.billAccept')}
        </Button>
      </div>
      {failed ? <p role="alert" className="text-destructive text-xs">{t('modelSharing.actionFailed')}</p> : null}
    </section>
  )
}

/** What the person told this sharer, and the way to have it deleted. */
function GivenInfo({ conn, view }: { conn: ModelSharingConnection; view: SharedProviderView }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const { id, sharerName: name, told } = view
  // Until the invite is redeemed nothing was sent.
  if (told.length === 0 || view.redeemBy !== null) return null
  const items = askNames(told, t)
  // The sharer's computer answers nobody whose access is over.
  if (view.status === 'stopped' || view.status === 'ended') {
    return (
      <p className={cn(CARD_ROW, 'text-muted-foreground text-sm')} data-testid="shared-told-kept">
        {t('settings.models.shared.asksKept', { name, items })}
      </p>
    )
  }
  if (view.forgetting) {
    return (
      <p role="status" className={cn(CARD_ROW, 'text-muted-foreground text-sm')} data-testid="shared-told-deleting">
        {t('settings.models.shared.asksDeleting', { name })}
      </p>
    )
  }
  const takeBack = (): void => {
    setFailed(false)
    askSharedProviders(conn, 'takeBackInfo', { id }).catch(() => setFailed(true))
  }
  return (
    <div className={cn(CARD_ROW, 'flex flex-col gap-1 text-sm')} data-testid="shared-told">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 basis-64">{t('settings.models.shared.asksGiven', { name, items })}</p>
        <Button variant="outline" size="sm" onClick={takeBack} data-testid="shared-told-delete">
          {t('settings.models.shared.asksDelete')}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">{t('settings.models.shared.asksDeleteHint', { name })}</p>
      {failed ? <p role="alert" className="text-destructive text-xs">{t('modelSharing.actionFailed')}</p> : null}
    </div>
  )
}

function Direct({ view, conn }: { view: SharedProviderView; conn: ModelSharingConnection }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const change = (on: boolean): void => {
    setFailed(false)
    askSharedProviders(conn, 'setDirect', { id: view.id, on }).catch(() => setFailed(true))
  }
  return (
    <DirectSwitch
      on={view.direct}
      hint={t('settings.models.shared.directHint', { name: view.sharerName })}
      failed={failed}
      onChange={change}
    >
      <span role="status" className="inline-flex">{view.way ? <WayMark way={view.way} testId="shared-way" /> : null}</span>
    </DirectSwitch>
  )
}

function Models({ view }: { view: SharedProviderView }) {
  const t = useT()
  const locale = useLocale()
  if (view.models.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {view.allowance && showsModels(view)
          ? t('settings.models.shared.modelsEmpty', { name: view.sharerName })
          : t('settings.models.shared.modelsUnknown')}
      </p>
    )
  }
  return (
    <>
      <ul className="divide-y divide-border/60 rounded-xl border border-border/70 bg-card text-sm" data-testid="shared-models">
        {view.models.map(({ row, displayName, contextLength }) => (
          <li key={row} className="flex items-center justify-between gap-4 px-4 py-2.5">
            <span className="min-w-0 truncate" title={displayName}>{displayName}</span>
            <span className="shrink-0 text-muted-foreground text-xs">
              {t('settings.models.contextLabel', { value: compact(contextLength, locale) })}
            </span>
          </li>
        ))}
      </ul>
      {view.models.some(model => model.effortCapped) ? (
        <p className="text-muted-foreground text-xs">{t('settings.models.shared.effortCapped', { name: view.sharerName })}</p>
      ) : null}
    </>
  )
}

/** Saved when the field is left; an empty one goes back to the name in force. */
function RenameField({ name, isNameTaken, onRename }: SharedProviderPageProps) {
  const t = useT()
  const [draft, setDraft] = useState(name)
  useEffect(() => setDraft(name), [name])
  const given = draft.trim()
  const taken = given !== name && isNameTaken(given)
  return (
    <NameField
      beside
      label={t('settings.models.shared.nameLabel')}
      hint={t('settings.models.shared.nameHint')}
      value={draft}
      maxLength={100}
      onChange={setDraft}
      onBlur={() => {
        if (given === '') setDraft(name)
        else if (given !== name && !taken) onRename(given)
      }}
      problem={taken ? t('settings.models.providerNameExists', { name: given }) : null}
      testId="shared-provider-name"
    />
  )
}
