/**
 * Contract: adding the models another person shares (F-47). An invite is read
 * and shown here without connecting to anyone; the sharer is contacted, and a
 * place of the invite is used, only once *Add shared models* is pressed.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { useUnsavedEditsGate } from '@/glic/unsavedEditsGate'
import { Button } from '@/components/ui/button'

import type { AddOutcome, InvitePreview } from '../../modelShare/consumer/sharedProvidersState'
import { isDisplayText } from '../../modelShare/invite/inviteBody'
import { SHARE_NAME_MAX } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import { NameField } from '../modelSharing/fields'
import { useNow } from '../modelSharing/parts'
import { day, listed } from '../modelSharing/sharingFormat'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { useSettingsBridge } from '../nexusSettingsBridge'
import { profileSnapshot } from '../settings/clients'
import { SettingsNotice } from '../settings/SettingsSubpageLayout'
import { AllowanceLines, TrustParagraphs } from './facts'
import { holdArrivingInvite, sameInvite, type ArrivedInvite } from './arrivingInvite'
import { InviteField, useInviteReading } from './InviteField'
import { inviteProblem, refusalText } from './sharedTexts'
import { askSharedProviders } from './useSharedProviders'

export type Added = Extract<AddOutcome, { ok: true }> & { name: string; sharerName: string }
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
  /** The invite of the link that opened this page. */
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
  /** What came of the last press; it is about that text only. */
  const [refused, setRefused] = useState<{ text: string; said: string } | null>(null)
  const names = useNames(preview?.ok ? preview : null, isNameTaken)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useUnsavedEditsGate(text.trim() !== '')
  useEffect(() => (contacting ? holdArrivingInvite() : undefined), [contacting])

  const words = { t, locale, now }
  const readable = preview?.ok ? preview : null
  const nameProblem = names.provider.trim() !== '' && isNameTaken(names.provider)
    ? t('settings.models.providerNameExists', { name: names.provider.trim() })
    : null
  const own = names.own.trim()
  const ownProblem = !readable?.nameNeeded || (own === '' && !names.ownAsked)
    ? null
    : own === ''
      ? t('settings.models.shared.yourNameRequired')
      : isDisplayText(own, SHARE_NAME_MAX)
        ? null
        : t('settings.models.shared.yourNameTooLong')

  const add = async (): Promise<void> => {
    if (!readable || contacting || nameProblem) return
    if (readable.nameNeeded && !isDisplayText(own, SHARE_NAME_MAX)) return names.askOwn()
    const { sharerName, nameNeeded } = readable
    const name = names.provider.trim() || freeName(sharerName, isNameTaken)
    setContacting(true)
    setRefused(null)
    const outcome = await askSharedProviders<AddOutcome>(conn, 'add', {
      text,
      displayName: name,
      ...(nameNeeded ? { name: own } : {}),
    }).catch(() => null)
    if (!mounted.current) return
    setContacting(false)
    if (outcome?.ok) return onAdded({ ...outcome, name, sharerName })
    setRefused({
      text,
      said: outcome ? refusalText(outcome, { name: sharerName, severalPlaces: nameNeeded }, words) : t('modelSharing.actionFailed'),
    })
  }

  const problem = preview && !preview.ok
    ? inviteProblem(preview, preview.providerId === undefined ? undefined : labelOf(preview.providerId), words)
    : refused?.text === text ? refused.said : null
  const fromLink = arrived !== undefined && sameInvite(arrived.text, text)
  return (
    <form
      className="flex flex-col gap-5"
      data-testid="shared-add-page"
      onSubmit={event => {
        event.preventDefault()
        void add()
      }}
    >
      <InviteField
        reading={reading}
        hint={t(fromLink ? 'settings.models.shared.linkOpened' : 'settings.models.shared.inviteHint')}
        problem={problem}
        disabled={contacting}
        autoFocus={!arrived}
      />
      {arrived ? <Announced key={arrived.seq} text={t('settings.models.shared.linkOpened')} /> : null}
      {readable ? (
        <>
          <Preview preview={readable} now={now} />
          <SettingsNotice tone="warning" testId="shared-trust">
            <div className="flex flex-col gap-2">
              <h2 className="font-medium text-foreground">
                {t('settings.models.shared.trustTitle', { name: readable.sharerName })}
              </h2>
              <TrustParagraphs name={readable.sharerName} />
            </div>
          </SettingsNotice>
          <NameField
            label={t('settings.models.shared.nameLabel')}
            hint={t('settings.models.shared.nameHint')}
            value={names.provider}
            maxLength={PROVIDER_NAME_MAX}
            onChange={names.setProvider}
            problem={nameProblem}
            placeholder={readable.sharerName}
            testId="shared-provider-name"
          />
          {readable.nameNeeded ? (
            <NameField
              label={t('settings.models.shared.yourNameLabel')}
              hint={t('settings.models.shared.yourNameHint', { name: readable.sharerName })}
              value={names.own}
              onChange={names.setOwn}
              problem={ownProblem}
              testId="shared-your-name"
            />
          ) : null}
        </>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span role="status" className="mr-auto text-muted-foreground text-sm">
          {contacting && readable ? t('settings.models.shared.contacting', { name: readable.sharerName }) : null}
        </span>
        <Button type="button" variant="outline" size="sm" disabled={contacting} onClick={onCancel} data-testid="shared-add-cancel">
          {t('settings.models.cancel')}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={!readable || contacting || nameProblem !== null}
          data-testid="shared-add-confirm"
        >
          {t('settings.models.shared.addConfirm')}
        </Button>
      </div>
    </form>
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

/** The two names on the page: each starts as a proposal for the invite that was read. */
function useNames(readable: Readable | null, isNameTaken: (name: string) => boolean) {
  const bridge = useSettingsBridge()
  const [provider, setProvider] = useState('')
  const [own, setOwn] = useState('')
  const [ownAsked, setOwnAsked] = useState(false)
  const sharerName = readable?.sharerName
  const nameNeeded = readable?.nameNeeded === true
  const taken = useRef(isNameTaken)
  taken.current = isNameTaken
  useEffect(() => setProvider(sharerName ? freeName(sharerName, taken.current) : ''), [sharerName])
  useEffect(() => {
    if (!nameNeeded || !bridge) return
    let live = true
    profileSnapshot(bridge).then(
      ({ values }) => { if (live) setOwn(typed => typed || values.callName) },
      () => undefined,
    )
    return () => { live = false }
  }, [nameNeeded, bridge])
  return { provider, setProvider, own, setOwn, ownAsked, askOwn: () => setOwnAsked(true) }
}

function Preview({ preview, now }: { preview: Readable; now: number }) {
  const t = useT()
  const locale = useLocale()
  const name = preview.sharerName
  const names = listed(preview.modelNames, locale)
  const more = preview.modelCount - preview.modelNames.length
  const date = day(preview.useBy, now, locale)
  return (
    <div className="flex flex-col gap-1.5">
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-lg border px-4 py-3 text-sm" data-testid="shared-preview">
        <Row label={t('settings.models.shared.previewFrom')}>{name}</Row>
        <Row label={t('settings.models.shared.previewModels')}>
          {more > 0 ? t('settings.models.shared.previewMoreModels', { names, count: more }) : names}
        </Row>
        <Row label={t('settings.models.shared.previewAllowance')}>
          <AllowanceLines units={preview.perDay} />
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
