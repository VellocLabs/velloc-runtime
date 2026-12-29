/**
 * Contract: the dialog that adds the models another person shares (F-47). An
 * invite is read and shown here without connecting to anyone; the sharer is
 * contacted, and a place of the invite is used, only once *Add shared models*
 * is pressed.
 *
 * Security: that takes a tick at the warning, for the invite on screen. The
 * tick is what allows sessions to run tools unasked on this sharer's replies.
 * What the invite asks for beyond the system takes a tick of its own.
 */
import { PencilIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

import { needsAgreement, type AddOutcome, type InvitePreview } from '../../modelShare/consumer/sharedProvidersState'
import { isDisplayText } from '../../modelShare/invite/inviteBody'
import { SHARE_NAME_MAX } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { DirectSwitch } from '../modelSharing/DirectSwitch'
import { NameField } from '../modelSharing/fields'
import { Fold, useNow } from '../modelSharing/parts'
import { useNameDraft } from '../modelSharing/proposedName'
import { day, listed } from '../modelSharing/sharingFormat'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { WideDialogContent } from '../modelSharing/WideDialog'
import { SettingsNotice } from '../settings/SettingsSubpageLayout'
import { AllowanceLine, AskedInfo, TrustParagraphs } from './facts'
import { holdArrivingInvite, sameInvite, type ArrivedInvite } from './arrivingInvite'
import { InviteField, useInviteReading } from './InviteField'
import { inviteProblem, refusalText } from './sharedTexts'
import { askSharedProviders } from './useSharedProviders'

export type Added = Extract<AddOutcome, { ok: true }> & { name: string; sharerName: string; text: string }
type Readable = Extract<InvitePreview, { ok: true }>

/** Longest name a provider can be given here. */
const PROVIDER_NAME_MAX = 100

export function AddSharedProvider({
  conn,
  isNameTaken,
  labelOf,
  arrived,
  onCancel,
  onAdded,
}: {
  conn: ModelSharingConnection
  isNameTaken: (name: string) => boolean
  /** What the provider with this id is called. */
  labelOf: (id: string) => string | undefined
  /** The invite of the link that opened this dialog. */
  arrived?: ArrivedInvite
  onCancel: () => void
  onAdded: (added: Added) => void
}) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const reading = useInviteReading(conn, arrived?.text)
  const { text, setText, preview } = reading
  const typed = useRef(text)
  typed.current = text
  useEffect(() => {
    if (arrived && !sameInvite(arrived.text, typed.current)) setText(arrived.text)
  }, [arrived, setText])
  const [contacting, setContacting] = useState(false)
  const [direct, setDirect] = useState(true)
  /** What came of the last press; it is about that text only. */
  const [refused, setRefused] = useState<{ text: string; said: string } | null>(null)
  /** The invite the warning was ticked for. */
  const [riskTaken, setRiskTaken] = useState('')
  const accepted = riskTaken !== '' && riskTaken === text
  /** The invite whose sharer may have what it asks for. */
  const [infoFor, setInfoFor] = useState('')
  const infoAgreed = infoFor !== '' && infoFor === text
  const title = useRef<HTMLHeadingElement>(null)
  const names = useNames(preview?.ok ? preview : null, isNameTaken, contacting)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => (contacting ? holdArrivingInvite() : undefined), [contacting])

  const words = { t, locale, now }
  const readable = preview?.ok ? preview : null
  const asksMet = readable !== null && readable.cannotTell.length === 0 && (infoAgreed || !needsAgreement(readable.asks))
  // The provider being added is listed before the answer is here, under this very name.
  const nameProblem = !contacting && names.provider.trim() !== '' && isNameTaken(names.provider)
    ? t('settings.models.providerNameExists', { name: names.provider.trim() })
    : null
  const own = names.own.trim()
  const ownProblem = own === ''
    ? names.ownAsked ? t('settings.models.shared.yourNameRequired') : null
    : isDisplayText(own, SHARE_NAME_MAX) ? null : t('settings.models.shared.yourNameTooLong')

  const add = async (): Promise<void> => {
    if (!readable || contacting || nameProblem || !accepted || !asksMet) return
    if (!isDisplayText(own, SHARE_NAME_MAX)) return names.askOwn()
    const { sharerName, nameNeeded } = readable
    const name = names.provider.trim() || names.unnamed
    setContacting(true)
    setRefused(null)
    const outcome = await askSharedProviders<AddOutcome>(conn, 'add', {
      text,
      displayName: name,
      name: own,
      riskAccepted: true,
      infoAgreed,
      ...(direct ? {} : { direct }),
    }).catch(() => null)
    if (!mounted.current) return
    setContacting(false)
    if (outcome?.ok) return onAdded({ ...outcome, name, sharerName, text })
    setRefused({
      text,
      said: outcome ? refusalText(outcome, { name: sharerName, severalPlaces: nameNeeded }, words) : t('modelSharing.actionFailed'),
    })
  }

  const problem = preview && !preview.ok
    ? inviteProblem(preview, preview.providerId === undefined ? undefined : labelOf(preview.providerId), words)
    : refused?.text === text ? refused.said : null
  /** Which tick is still to be made: it may be out of view. */
  const missing: MessageKey | null = !readable || readable.cannotTell.length > 0 ? null
    : !asksMet ? 'settings.models.shared.missingInfo'
    : accepted ? null : 'settings.models.shared.missingTrust'
  const fromLink = arrived !== undefined && sameInvite(arrived.text, text)
  const origin = t(arrived?.fromClipboard ? 'settings.models.shared.linkCopied' : 'settings.models.shared.linkOpened')
  return (
    <Dialog open onOpenChange={open => { if (!open && !contacting) onCancel() }}>
      <WideDialogContent
        data-testid="shared-add-dialog"
        data-takes-invite=""
        onInteractOutside={event => event.preventDefault()}
        // In the box of the provider's name, Escape leaves the box and not the dialog.
        onEscapeKeyDown={event => { if (event.target instanceof Element && event.target.closest('[data-name-box]')) event.preventDefault() }}
        onOpenAutoFocus={event => {
          // Nobody pressed anything here yet when a link opened it: Enter is to do nothing.
          if (!arrived) return
          event.preventDefault()
          title.current?.focus()
        }}
        onSubmit={() => void add()}
        header={
          <DialogHeader>
            <DialogTitle ref={title} tabIndex={-1} className="outline-none" data-testid="shared-add-title">
              {t('settings.models.shared.addTitle')}
            </DialogTitle>
            <DialogDescription>
              {fromLink ? origin : t('settings.models.shared.inviteHint')}
            </DialogDescription>
          </DialogHeader>
        }
        footer={
          <>
            <span role="status" className="me-auto min-w-0 flex-1 basis-56 text-muted-foreground text-sm" data-testid="shared-add-missing">
              {!readable ? null
                : contacting ? t('settings.models.shared.contacting', { name: readable.sharerName })
                : missing ? t(missing, { name: readable.sharerName }) : null}
            </span>
            <Button type="button" variant="outline" size="sm" disabled={contacting} onClick={onCancel} data-testid="shared-add-cancel">
              {t('settings.models.cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!accepted || !asksMet || contacting || nameProblem !== null}
              data-testid="shared-add-confirm"
            >
              {t('settings.models.shared.addConfirm')}
            </Button>
          </>
        }
      >
        {fromLink ? (
          <InviteProblem said={reading.failed ? t('modelSharing.actionFailed') : problem} />
        ) : (
          <InviteField reading={reading} hint="" problem={problem} disabled={contacting} autoFocus />
        )}
        {arrived ? <Announced key={arrived.seq} text={origin} /> : null}
        {readable ? (
          <>
            <Preview
              preview={readable}
              now={now}
              from={
                <ProviderName
                  key={readable.sharerName}
                  given={names.unnamed}
                  value={names.provider}
                  problem={nameProblem}
                  disabled={contacting}
                  onChange={names.setProvider}
                />
              }
            />
            <NameField
              beside
              label={t('settings.models.shared.yourNameLabel')}
              hint={t('settings.models.shared.yourNameHint', { name: readable.sharerName })}
              value={names.own}
              onChange={names.setOwn}
              onBlur={names.leaveOwn}
              problem={ownProblem}
              testId="shared-your-name"
            />
            <AskedInfo
              name={readable.sharerName}
              asks={readable.asks}
              cannotTell={readable.cannotTell}
              agreed={infoAgreed}
              disabled={contacting}
              onAgree={yes => setInfoFor(yes ? text : '')}
            />
            <DirectSwitch
              on={direct}
              hint={t('settings.models.shared.directHint', { name: readable.sharerName })}
              disabled={contacting}
              onChange={setDirect}
            />
            <Risk
              name={readable.sharerName}
              accepted={accepted}
              disabled={contacting}
              onAccept={yes => setRiskTaken(yes ? text : '')}
            />
          </>
        ) : null}
      </WideDialogContent>
    </Dialog>
  )
}

/** What is wrong with the invite of a link; there is no box to say it under. */
function InviteProblem({ said }: { said: string | null }) {
  return said === null ? null : (
    <p role="alert" className="text-destructive text-sm" data-testid="shared-invite-problem">{said}</p>
  )
}

/** The warning, and the tick without which nothing is added. */
function Risk({ name, accepted, disabled, onAccept }: {
  name: string
  accepted: boolean
  disabled: boolean
  onAccept: (yes: boolean) => void
}) {
  const t = useT()
  return (
    <SettingsNotice tone="warning" testId="shared-trust">
      <div className="flex flex-col gap-2">
        <h3 className="font-medium text-foreground">{t('settings.models.shared.riskTitle')}</h3>
        <p>{t('settings.models.shared.trustSummary', { name })}</p>
        <p>{t('settings.models.shared.riskTools')}</p>
        <Fold title={t('settings.models.shared.trustTitle', { name })} testId="shared-trust-open">
          <div className="flex flex-col gap-2">
            <TrustParagraphs name={name} />
          </div>
        </Fold>
        <label className="flex cursor-pointer items-start gap-2 font-medium text-foreground">
          <input
            type="checkbox"
            checked={accepted}
            disabled={disabled}
            onChange={event => onAccept(event.target.checked)}
            className="mt-0.5 size-4 shrink-0 rounded border-input accent-primary"
            data-testid="shared-risk-accept"
          />
          {t('settings.models.shared.riskAccept', { name })}
        </label>
      </div>
    </SettingsNotice>
  )
}

/** Read out once: a live region says only what changes in it, so the text comes after it. */
function Announced({ text }: { text: string }) {
  const [said, setSaid] = useState('')
  useEffect(() => setSaid(text), [text])
  return <p role="status" className="sr-only" data-testid="shared-link-announced">{said}</p>
}

/** The sharer's name, or with a number after it when a provider is called that already. */
function freeName(name: string, isTaken: (name: string) => boolean): string {
  let free = name
  for (let count = 2; isTaken(free); count += 1) free = `${name} ${count}`
  return free
}

/** The provider's name, proposed for the invite that was read, and the person's own. */
function useNames(readable: Readable | null, isNameTaken: (name: string) => boolean, adding: boolean) {
  const [provider, setProvider] = useState('')
  const [own, setOwn, leaveOwn] = useNameDraft()
  const [ownAsked, setOwnAsked] = useState(false)
  const sharerName = readable?.sharerName
  const taken = useRef(isNameTaken)
  taken.current = isNameTaken
  /** What it is called when the box is left empty; kept while it is added, as it is listed under this name by then. */
  const unnamed = useRef('')
  if (!adding) unnamed.current = sharerName ? freeName(sharerName, isNameTaken) : ''
  useEffect(() => setProvider(sharerName ? freeName(sharerName, taken.current) : ''), [sharerName])
  return { provider, setProvider, unnamed: unnamed.current, own, setOwn, leaveOwn, ownAsked, askOwn: () => setOwnAsked(true) }
}

/** Who it is from, which is also what the provider will be called: the button beside it makes it a box. */
function ProviderName({ given, value, problem, disabled, onChange }: {
  given: string
  value: string
  problem: string | null
  disabled: boolean
  onChange: (name: string) => void
}) {
  const t = useT()
  const about = useId()
  /** The name before the box was opened; null while it is shut. */
  const [before, setBefore] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const shut = (name: string): void => {
    if (name !== value) onChange(name)
    setBefore(null)
    // The button is back only after this render.
    requestAnimationFrame(() => button.current?.focus())
  }
  if (before === null && problem === null) {
    return (
      <span className="flex items-center gap-1.5">
        <span className="min-w-0" data-testid="shared-provider-name-shown">{value.trim() || given}</span>
        <Button
          ref={button}
          type="button"
          variant="ghost"
          size="icon-xs"
          className="-my-1 text-muted-foreground"
          disabled={disabled}
          aria-label={t('settings.models.shared.nameEdit')}
          title={t('settings.models.shared.nameEdit')}
          onClick={() => setBefore(value)}
          data-testid="shared-name-edit"
        >
          <PencilIcon className="size-3.5" />
        </Button>
      </span>
    )
  }
  return (
    // As tall as the name it takes the place of: it closes while something below is being pressed, which must not move.
    <div className="-my-1 flex flex-col gap-1" data-name-box="">
      <Input
        value={value}
        maxLength={PROVIDER_NAME_MAX}
        placeholder={given}
        autoFocus
        autoComplete="off"
        disabled={disabled}
        aria-label={t('settings.models.shared.nameLabel')}
        aria-invalid={problem !== null}
        aria-describedby={about}
        title={t('settings.models.shared.nameHint')}
        className="h-7 max-w-72 px-2"
        onFocus={event => event.target.select()}
        onChange={event => onChange(event.target.value)}
        onBlur={() => { if (problem === null) setBefore(null) }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          // Enter would add the models.
          if (event.key === 'Enter') { event.preventDefault(); if (problem === null) shut(value) }
          if (event.key === 'Escape') shut(before ?? given)
        }}
        data-testid="shared-provider-name"
      />
      <p id={about} role={problem ? 'alert' : undefined} className={problem ? 'text-destructive text-xs' : 'sr-only'}>
        {problem ?? t('settings.models.shared.nameHint')}
      </p>
    </div>
  )
}

function Preview({ preview, now, from }: { preview: Readable; now: number; from: ReactNode }) {
  const t = useT()
  const locale = useLocale()
  const name = preview.sharerName
  const names = listed(preview.modelNames, t)
  const more = preview.modelCount - preview.modelNames.length
  const date = day(preview.useBy, now, locale)
  return (
    <div className="flex flex-col gap-1.5">
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-lg border px-4 py-3 text-sm" data-testid="shared-preview">
        <Row label={t('settings.models.shared.previewFrom')}>{from}</Row>
        <Row label={t('settings.models.shared.previewModels')}>
          {more > 0 ? t('settings.models.shared.previewMoreModels', { names, count: more }) : names}
        </Row>
        <Row label={t('settings.models.shared.previewAllowance')}>
          <AllowanceLine units={preview.perDay} />
        </Row>
        {preview.sharingEnds > 0 ? (
          <Row label={t('settings.models.shared.previewEnds')}>{day(preview.sharingEnds, now, locale)}</Row>
        ) : null}
        <Row label={t('settings.models.shared.previewUseBy')}>
          {t(preview.nameNeeded ? 'settings.models.shared.previewUseByValuePlaces' : 'settings.models.shared.previewUseByValue', { date })}
        </Row>
      </dl>
      <p className="text-muted-foreground text-xs">
        {t('settings.models.shared.previewNote', { name })}
        {preview.needsApproval ? ` ${t('settings.models.shared.previewApproval', { name })}` : null}
      </p>
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  )
}
