/**
 * Contract: the dialog that makes a share or changes one, and the one that
 * gives a person's next computer its link (F-47). A new link is copied at
 * once. It lets whoever holds it join, so it is never drawn in full.
 */
import { CopyIcon } from 'lucide-react'
import { useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { writeClipboard } from '@/utils/clipboard'

import { isDisplayText, SHARE_ASKS, type ShareAsk } from '../../modelShare/invite/inviteBody'
import { INVITE_USE_BY_SECONDS, PEOPLE_LIMIT_MAX, SPOT_HOLD_MS } from '../../modelShare/sharer/limits'
import type { ModelChoice } from '../../modelShare/sharer/sharedModels'
import type { PersonView, SharerView, ShareView } from '../../modelShare/sharer/sharerView'
import { SHARE_NAME_MAX, type ShareTier } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'
import { TIER_AMOUNTS, TIER_LABELS } from './allowance'
import { ASK_TEXTS, askNames } from './askTexts'
import { Field, Hint, NameField } from './fields'
import { ModelPicker } from './ModelPicker'
import { ActFailure, AmountField, ChoiceSelect, Fold } from './parts'
import { useNameDraft } from './proposedName'
import { day, money, typedAmount, UNITS_PER_DOLLAR, unitsOf } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

const DAY_SECONDS = 86_400

// ---- amounts -------------------------------------------------------------------

type AmountDraft = { pick: string; custom: string }
type Preset = { value: string; units: number; label: string }

const draftOf = (presets: readonly Preset[], units: number): AmountDraft => ({
  pick: presets.find(preset => preset.units === units)?.value ?? 'custom',
  custom: typedAmount(units),
})
const unitsIn = (presets: readonly Preset[], { pick, custom }: AmountDraft): number | null =>
  presets.find(preset => preset.value === pick)?.units ?? unitsOf(custom)

/** An amount picked from round ones, or typed in the field that then follows. */
function AmountChoice({
  label,
  customLabel,
  hint,
  presets,
  draft,
  onChange,
  testId,
}: {
  label: string
  customLabel: string
  hint: string
  presets: readonly Preset[]
  draft: AmountDraft
  onChange: (draft: AmountDraft) => void
  testId: string
}) {
  const t = useT()
  const id = useId()
  return (
    <Field id={id} label={label}>
      <ChoiceSelect
        id={id}
        value={draft.pick}
        testId={testId}
        className="w-full"
        choices={[
          ...presets.map(({ value, label: text }) => ({ value, label: text })),
          { value: 'custom', label: t('modelSharing.limits.custom') },
        ]}
        onChange={pick => onChange({ ...draft, pick })}
      />
      {draft.pick === 'custom' ? (
        <AmountField
          label={customLabel}
          value={draft.custom}
          onChange={custom => onChange({ ...draft, custom })}
          invalid={unitsOf(draft.custom) === null ? t('modelSharing.limits.customInvalid') : null}
          testId={`${testId}-amount`}
        />
      ) : null}
      <Hint>{hint}</Hint>
    </Field>
  )
}

const NAMED_TIERS = ['light', 'regular', 'generous'] as const
const TOTAL_PRESETS = [25, 50, 100, 250]

const dailyPresets = (t: TranslateFn, locale: string): Preset[] =>
  NAMED_TIERS.map(tier => ({
    value: tier,
    units: TIER_AMOUNTS[tier],
    label: `${t(TIER_LABELS[tier])} · ${t('modelSharing.allowance.amount', { amount: money(TIER_AMOUNTS[tier], locale) })}`,
  }))
const totalPresets = (t: TranslateFn, locale: string): Preset[] =>
  TOTAL_PRESETS.map(dollars => ({
    value: String(dollars),
    units: dollars * UNITS_PER_DOLLAR,
    label: t('modelSharing.limits.totalAmount', { amount: money(dollars * UNITS_PER_DOLLAR, locale) }),
  }))

// ---- names -----------------------------------------------------------------------

/** What is wrong with a name, or null. An empty one is only not finished. */
export function nameProblem(name: string, taken: readonly string[], t: TranslateFn, takenKey: MessageKey): string | null {
  if (name === '') return null
  if (!isDisplayText(name, SHARE_NAME_MAX)) return t('modelSharing.people.nameTooLong')
  return taken.includes(name) ? t(takenKey, { name }) : null
}

/** The first numbered title that no share has yet. */
function freeTitle(shares: readonly ShareView[], t: TranslateFn): string {
  for (let number = 1; ; number++) {
    const title = t('modelSharing.invite.titleDefault', { number })
    if (shares.every(share => share.label !== title)) return title
  }
}

// ---- the link -----------------------------------------------------------------------

/** What an action that makes or reads an invite answers. */
export type InviteLinkAnswer = { inviteId: string; useBy: number; link: string }

/** What is copied: one sentence, and the link on a line of its own. */
const shareTextOf = (link: string, from: string, t: TranslateFn): string =>
  `${t('modelSharing.invite.shareText', { from })}\n${link}`

/**
 * False when the clipboard refused. A link is copied after the runtime made it,
 * when the click may no longer count for the page: the host writes it first.
 */
export async function copyInvite(conn: ModelSharingConnection, link: string, from: string, t: TranslateFn): Promise<boolean> {
  const text = shareTextOf(link, from, t)
  const answer = await conn.request<{ copied?: boolean }>('modelSharing.copyText', { text }).catch(() => null)
  return answer?.copied === true || writeClipboard(text)
}

const masked = (link: string): string => `${link.slice(0, link.lastIndexOf('.') + 1)}${'•'.repeat(20)}`

type Made = InviteLinkAnswer & { copied: boolean }

/** The second state of a dialog that makes a link: it is on the clipboard, and can be copied again. */
function InviteLinkView({
  made,
  places,
  from,
  conn,
  now,
  onDone,
}: {
  made: Made
  places: number
  from: string
  conn: ModelSharingConnection
  now: number
  onDone: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const [copied, setCopied] = useState(made.copied)
  const date = day(made.useBy, now, locale)
  return (
    <div className="flex flex-col gap-4" data-testid="model-sharing-invite-created" data-copied={copied}>
      <DialogHeader>
        <DialogTitle>{t('modelSharing.invite.createdTitle')}</DialogTitle>
        <DialogDescription>
          {places > 1
            ? t('modelSharing.invite.createdBodyPlaces', { count: places, date })
            : t('modelSharing.invite.createdBody', { date })}
        </DialogDescription>
      </DialogHeader>
      <textarea
        readOnly
        rows={3}
        value={shareTextOf(masked(made.link), from, t)}
        aria-label={t('modelSharing.invite.linkAria')}
        className="w-full resize-none [overflow-wrap:anywhere] rounded-md border bg-muted/40 px-3 py-2 text-sm outline-none focus-visible:focus-ring"
        data-testid="model-sharing-invite-link"
      />
      <p role="status" className={copied ? 'text-sm' : 'text-destructive text-sm'}>
        {t(copied ? 'modelSharing.invite.linkCopied' : 'modelSharing.invite.linkNotCopied')}
      </p>
      <Hint>{t('modelSharing.invite.createdNote')}</Hint>
      <DialogFooter>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void copyInvite(conn, made.link, from, t).then(setCopied)}
          data-testid="model-sharing-invite-copy"
        >
          <CopyIcon className="size-4" />
          {t('modelSharing.invite.copyLink')}
        </Button>
        <Button size="sm" autoFocus onClick={onDone} data-testid="model-sharing-invite-done">
          {t('modelSharing.invite.done')}
        </Button>
      </DialogFooter>
    </div>
  )
}

// ---- making and changing a share -------------------------------------------------------

const END_DAYS = ['7', '30', '90'] as const

export function ShareDialog({
  share,
  sharing,
  conn,
  now,
  onOpenModels,
  onClose,
}: {
  /** The one to change; null makes a new one. */
  share: ShareView | null
  sharing: SharerView
  conn: ModelSharingConnection
  now: number
  onOpenModels: () => void
  onClose: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const { act, busy, failed } = useSharingAct(conn)
  const daily = dailyPresets(t, locale)
  const total = totalPresets(t, locale)
  const [title, setTitle] = useState(() => share?.label ?? freeTitle(sharing.shares, t))
  const [models, setModels] = useState<ModelChoice[]>(share?.models ?? [])
  const [places, setPlaces] = useState(share?.places ?? 1)
  const [allowance, setAllowance] = useState(() => draftOf(daily, share?.dailyAllowance ?? TIER_AMOUNTS.regular))
  const [limit, setLimit] = useState(() => draftOf(total, share?.totalLimit ?? 50 * UNITS_PER_DOLLAR))
  /** `keep`: the date in force, passed or not. */
  const [ends, setEnds] = useState<string>(share ? 'keep' : '30')
  const [needsApproval, setNeedsApproval] = useState(share && share.places > 1 ? share.needsApproval : true)
  const [effortCapped, setEffortCapped] = useState(share?.effortCapped ?? true)
  const [asks, setAsks] = useState<readonly ShareAsk[]>(share?.asks ?? ['system'])
  const [atOnce, setAtOnce] = useState(share?.spotCount ?? PEOPLE_LIMIT_MAX)
  const [from, setFrom] = useNameDraft(sharing.sharerName)
  const [made, setMade] = useState<Made | null>(null)
  // Taken once: people who join while it is open do not change what can be picked.
  const [range] = useState(() => {
    const room = Math.max(0, PEOPLE_LIMIT_MAX - sharing.people)
    const least = Math.max(1, share?.used ?? 0)
    return { least, most: share ? Math.max(least, share.places + room) : Math.max(1, room) }
  })
  const placesId = useId()
  const endsId = useId()
  const approveId = useId()
  const effortId = useId()
  const onceId = useId()
  const asksId = useId()

  const several = places > 1
  const spotCount = Math.min(atOnce, places, PEOPLE_LIMIT_MAX)
  const label = title.trim()
  const sharer = from.trim()
  const others = sharing.shares.flatMap(other => (other.id === share?.id ? [] : [other.label]))
  // The new share is on the list already while its link is shown.
  const problem = made ? null : nameProblem(label, others, t, 'modelSharing.invite.titleTaken')
  const sharerProblem = nameProblem(sharer, [], t, 'modelSharing.invite.titleTaken')
  const dailyAllowance = unitsIn(daily, allowance)
  const totalLimit = unitsIn(total, limit)
  const ready = label !== '' && !problem && models.length > 0 && dailyAllowance !== null && totalLimit !== null && !busy &&
    (share !== null || (sharer !== '' && !sharerProblem))

  const save = async (): Promise<void> => {
    if (!ready) return
    const sharingEnds = Math.floor(Date.now() / 1000) + Number(ends) * DAY_SECONDS
    const tier: ShareTier = NAMED_TIERS.find(name => name === allowance.pick) ?? 'custom'
    const rules = {
      label, models, places, needsApproval: several && needsApproval, tier, dailyAllowance, totalLimit, effortCapped, asks,
      // Picked as everyone, it follows the number of people later on.
      spotCount: spotCount === places ? PEOPLE_LIMIT_MAX : spotCount,
      ...(ends === 'keep' ? {} : { sharingEnds }),
    }
    if (share) {
      if (await act('changeShare', { id: share.id, ...rules })) onClose()
      return
    }
    const answer = await act<InviteLinkAnswer>('createShare', { sharerName: sharer, ...rules })
    if (answer) setMade({ ...answer, copied: await copyInvite(conn, answer.link, sharer, t) })
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent
        {...(made || share ? {} : { 'aria-describedby': undefined })}
        className="max-h-[90vh] max-w-lg overflow-y-auto"
        data-testid={share ? 'model-sharing-edit-dialog' : 'model-sharing-invite-dialog'}
      >
        {made ? (
          <InviteLinkView made={made} places={places} from={sharer} conn={conn} now={now} onDone={onClose} />
        ) : (
          <form
            className="flex min-w-0 flex-col gap-4"
            onSubmit={event => {
              event.preventDefault()
              void save()
            }}
          >
            <DialogHeader>
              <DialogTitle>{t(share ? 'modelSharing.edit.title' : 'modelSharing.invite.title')}</DialogTitle>
              {share ? <DialogDescription>{t('modelSharing.edit.appliesNext')}</DialogDescription> : null}
            </DialogHeader>
            <NameField
              label={t('modelSharing.invite.titleLabel')}
              hint={t('modelSharing.invite.titleHint')}
              placeholder={t('modelSharing.invite.titlePlaceholder')}
              value={title}
              onChange={setTitle}
              problem={problem}
              testId="model-sharing-invite-name"
            />
            <ModelPicker conn={conn} share={share?.id} chosen={models} onChange={setModels} effortCapped={effortCapped} onOpenModels={onOpenModels} />
            <Field id={placesId} label={t('modelSharing.invite.placesLabel')}>
              <ChoiceSelect
                id={placesId}
                value={String(places)}
                testId="model-sharing-places"
                className="w-full"
                choices={Array.from({ length: range.most - range.least + 1 }, (_, index) => {
                  const count = String(range.least + index)
                  return { value: count, label: count }
                })}
                onChange={picked => setPlaces(Number(picked))}
              />
              <Hint>{t('modelSharing.invite.placesHint', { max: PEOPLE_LIMIT_MAX })}</Hint>
            </Field>
            {several ? (
              <Toggle
                id={approveId}
                label={t('modelSharing.invite.approveLabel')}
                checked={needsApproval}
                onChange={setNeedsApproval}
                hint={t(needsApproval ? 'modelSharing.invite.approveDescription' : 'modelSharing.invite.approveOffWarning')}
                warning={!needsApproval}
                testId="model-sharing-approve"
              />
            ) : null}
            <AmountChoice
              label={t('modelSharing.invite.allowanceLabel')}
              customLabel={t('modelSharing.limits.customLabel')}
              hint={t('modelSharing.invite.allowanceHint')}
              presets={daily}
              draft={allowance}
              onChange={setAllowance}
              testId="model-sharing-allowance"
            />
            <AmountChoice
              label={t('modelSharing.limits.total')}
              customLabel={t('modelSharing.limits.totalCustomLabel')}
              hint={t('modelSharing.limits.totalDescription')}
              presets={total}
              draft={limit}
              onChange={setLimit}
              testId="model-sharing-total"
            />
            <Field id={endsId} label={t('modelSharing.invite.endsLabel')}>
              <ChoiceSelect
                id={endsId}
                value={ends}
                testId="model-sharing-ends"
                className="w-full"
                choices={[
                  ...(share
                    ? [{
                        value: 'keep',
                        label: t(share.ended ? 'modelSharing.people.statusEnded' : 'modelSharing.edit.endsKeep', { date: day(share.sharingEnds, now, locale) }),
                      }]
                    : []),
                  ...END_DAYS.map(days => ({ value: days, label: t('modelSharing.invite.endsInDays', { count: Number(days) }) })),
                ]}
                onChange={setEnds}
              />
              <Hint>{t('modelSharing.invite.endsHint', { count: INVITE_USE_BY_SECONDS / DAY_SECONDS })}</Hint>
            </Field>
            <Fold
              title={t('modelSharing.asks.title', { items: asks.length > 0 ? askNames(asks, t, locale) : t('modelSharing.asks.none') })}
              testId="model-sharing-asks"
            >
              <div className="flex flex-col gap-4">
                <Hint>{t(share ? 'modelSharing.asks.editHint' : 'modelSharing.asks.hint')}</Hint>
                {SHARE_ASKS.map(ask => (
                  <Toggle
                    key={ask}
                    id={`${asksId}-${ask}`}
                    label={t(ASK_TEXTS[ask].name)}
                    checked={asks.includes(ask)}
                    onChange={on => setAsks(SHARE_ASKS.filter(one => (one === ask ? on : asks.includes(one))))}
                    hint={t(ASK_TEXTS[ask].hint)}
                    testId={`model-sharing-ask-${ask}`}
                  />
                ))}
              </div>
            </Fold>
            <Fold title={t('modelSharing.invite.more')} testId="model-sharing-more">
              <div className="flex flex-col gap-4">
                <Toggle
                  id={effortId}
                  label={t('modelSharing.limits.effortCap')}
                  checked={effortCapped}
                  onChange={setEffortCapped}
                  hint={t('modelSharing.limits.effortCapDescription')}
                  testId="model-sharing-effort-cap"
                />
                {several ? (
                  <Field id={onceId} label={t('modelSharing.limits.using')}>
                    <ChoiceSelect
                      id={onceId}
                      value={String(spotCount)}
                      testId="model-sharing-spots"
                      className="w-full"
                      choices={Array.from({ length: Math.min(places, PEOPLE_LIMIT_MAX) }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }))}
                      onChange={count => setAtOnce(Number(count))}
                    />
                    <Hint>{t('modelSharing.limits.usingDescription', { minutes: SPOT_HOLD_MS / 60_000 })}</Hint>
                  </Field>
                ) : null}
              </div>
            </Fold>
            {share ? null : (
              <NameField
                label={t('modelSharing.invite.fromLabel')}
                hint={t('modelSharing.invite.fromHint')}
                value={from}
                onChange={setFrom}
                problem={sharerProblem}
                testId="model-sharing-invite-from"
              />
            )}
            <ActFailure failed={failed} />
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                {t('modelSharing.cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={!ready} data-testid={share ? 'model-sharing-edit-save' : 'model-sharing-invite-create'}>
                {t(share ? 'modelSharing.save' : 'modelSharing.invite.create')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Toggle({
  id,
  label,
  checked,
  onChange,
  hint,
  warning = false,
  testId,
}: {
  id: string
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  hint: string
  warning?: boolean
  testId: string
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-4">
        <span className="font-medium text-sm">{label}</span>
        <Switch checked={checked} onCheckedChange={onChange} aria-label={label} aria-describedby={id} data-testid={testId} />
      </div>
      <p id={id} className={warning ? 'text-warning text-xs' : 'text-muted-foreground text-xs'}>
        {hint}
      </p>
    </div>
  )
}

// ---- another computer for the same person -------------------------------------------------

export function NewInviteDialog({
  person,
  sharing,
  conn,
  now,
  onClose,
}: {
  person: PersonView
  sharing: SharerView
  conn: ModelSharingConnection
  now: number
  onClose: () => void
}) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn)
  const [made, setMade] = useState<Made | null>(null)
  // As it was when the dialog opened: making the invite changes it.
  const [{ name, standing }] = useState(person)
  const stops: MessageKey | null = standing === 'active' ? 'modelSharing.reissue.bodyUsed' : standing === 'invited' ? 'modelSharing.reissue.bodyUnused' : null
  const create = async (): Promise<void> => {
    const answer = await act<InviteLinkAnswer>('inviteAgain', { id: person.id })
    if (answer) setMade({ ...answer, copied: await copyInvite(conn, answer.link, sharing.sharerName, t) })
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent data-testid="model-sharing-reinvite-dialog">
        {made ? (
          <InviteLinkView made={made} places={1} from={sharing.sharerName} conn={conn} now={now} onDone={onClose} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('modelSharing.reissue.title', { name })}</DialogTitle>
              <DialogDescription className="flex flex-col gap-2">
                {stops ? <span>{t(stops)}</span> : null}
                <span>{t('modelSharing.reissue.keeps', { name })}</span>
              </DialogDescription>
            </DialogHeader>
            <ActFailure failed={failed} />
            <DialogFooter>
              <Button variant="outline" size="sm" autoFocus onClick={onClose}>
                {t('modelSharing.cancel')}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void create()} data-testid="model-sharing-reinvite-create">
                {t('modelSharing.reissue.confirm')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
