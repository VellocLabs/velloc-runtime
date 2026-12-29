/** Contract: the dialog that makes a share or changes one (F-47). The link of a new one is copied at once. */
import { useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

import { isDisplayText, SHARE_ASKS, type ShareAsk } from '../../modelShare/invite/inviteBody'
import { INVITE_USE_BY_SECONDS, PEOPLE_LIMIT_MAX, SPOT_HOLD_MS, WINDOW_LIMIT_DEFAULT, WINDOW_LIMITS } from '../../modelShare/sharer/limits'
import type { ModelChoice } from '../../modelShare/sharer/sharedModels'
import type { SharerView, ShareView } from '../../modelShare/sharer/sharerView'
import { SHARE_NAME_MAX, type ShareTier } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'
import { TIER_AMOUNTS } from './allowance'
import { ASK_TEXTS, askNames } from './askTexts'
import { copyOut } from './copying'
import { Hint, NameField } from './fields'
import { InviteLinkView, type InviteLinkAnswer, type MadeLink } from './InviteLink'
import { ModelPicker } from './ModelPicker'
import { ActFailure, ChoicePills, Fold } from './parts'
import { useNameDraft } from './proposedName'
import { compact, day, roundMoney, typedAmount, UNITS_PER_DOLLAR, unitsOf } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'
import { Halves, WideDialogContent } from './WideDialog'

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
  const errorId = useId()
  const wrong = draft.pick === 'custom' && unitsOf(draft.custom) === null
  return (
    <ChoicePills
      label={label}
      hint={hint}
      value={draft.pick}
      testId={testId}
      choices={[
        ...presets.map(({ value, label: text }) => ({ value, label: text })),
        { value: 'custom', label: t('modelSharing.limits.custom') },
      ]}
      onChange={pick => onChange({ ...draft, pick })}
    >
      {draft.pick === 'custom' ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="flex items-center gap-2 text-sm">
            {customLabel}
            <Input
              inputMode="decimal"
              autoComplete="off"
              className="h-8 w-28"
              value={draft.custom}
              onChange={event => onChange({ ...draft, custom: event.target.value })}
              aria-invalid={wrong}
              aria-describedby={wrong ? errorId : undefined}
              data-testid={`${testId}-amount`}
            />
          </label>
          {wrong ? <p id={errorId} role="alert" className="text-destructive text-xs">{t('modelSharing.limits.customInvalid')}</p> : null}
        </div>
      ) : null}
    </ChoicePills>
  )
}

const NAMED_TIERS = ['light', 'regular', 'generous'] as const
const TOTAL_PRESETS = [25, 50, 100, 250]

const dailyPresets = (locale: string): Preset[] =>
  NAMED_TIERS.map(tier => ({ value: tier, units: TIER_AMOUNTS[tier], label: roundMoney(TIER_AMOUNTS[tier], locale) }))
const totalPresets = (locale: string): Preset[] =>
  TOTAL_PRESETS.map(dollars => {
    const units = dollars * UNITS_PER_DOLLAR
    return { value: String(dollars), units, label: roundMoney(units, locale) }
  })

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

// ---- making and changing a share -------------------------------------------------------

const END_DAYS = ['7', '30', '90'] as const

/** The last second here of the day that is `days` from now: the whole day shown as the end still counts. */
function endOfDay(days: number): number {
  const end = new Date()
  end.setDate(end.getDate() + days)
  end.setHours(23, 59, 59, 0)
  return Math.floor(end.getTime() / 1000)
}

export function ShareDialog({
  share,
  extend = false,
  sharing,
  conn,
  now,
  onOpenModels,
  onClose,
}: {
  /** The one to change; null makes a new one. */
  share: ShareView | null
  /** Opened to let an ended one go on: a new end date is picked already. */
  extend?: boolean
  sharing: SharerView
  conn: ModelSharingConnection
  now: number
  onOpenModels: () => void
  onClose: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const { act, failed } = useSharingAct(conn)
  /** From the press until it was refused or its link is shown. */
  const [submitting, setSubmitting] = useState(false)
  const daily = dailyPresets(locale)
  const total = totalPresets(locale)
  const [title, setTitle] = useState(() => share?.label ?? freeTitle(sharing.shares, t))
  const [models, setModels] = useState<ModelChoice[]>(share?.models ?? [])
  const [places, setPlaces] = useState(share?.places ?? 1)
  const [allowance, setAllowance] = useState(() => draftOf(daily, share?.dailyAllowance ?? TIER_AMOUNTS.regular))
  const [limit, setLimit] = useState(() => draftOf(total, share?.totalLimit ?? 50 * UNITS_PER_DOLLAR))
  /** `keep`: the date in force, passed or not. */
  const [ends, setEnds] = useState<string>(share && !extend ? 'keep' : '30')
  const [needsApproval, setNeedsApproval] = useState(share && share.places > 1 ? share.needsApproval : true)
  const [effortCapped, setEffortCapped] = useState(share?.effortCapped ?? true)
  const [windowLimit, setWindowLimit] = useState(share?.windowLimit ?? WINDOW_LIMIT_DEFAULT)
  const [asks, setAsks] = useState<readonly ShareAsk[]>(share?.asks ?? ['system'])
  const [atOnce, setAtOnce] = useState(share?.spotCount ?? PEOPLE_LIMIT_MAX)
  const [from, setFrom] = useNameDraft(sharing.sharerName)
  const [made, setMade] = useState<MadeLink | null>(null)
  // Taken once: people who join while it is open do not change what can be picked.
  const [range] = useState(() => {
    const room = Math.max(0, PEOPLE_LIMIT_MAX - sharing.people)
    const least = Math.max(1, share?.used ?? 0)
    return { least, most: share ? Math.max(least, share.places + room) : Math.max(1, room) }
  })
  const approveId = useId()
  const effortId = useId()
  const asksId = useId()

  const several = places > 1
  const spotCount = Math.min(atOnce, places, PEOPLE_LIMIT_MAX)
  const label = title.trim()
  const sharer = from.trim()
  const others = sharing.shares.flatMap(other => (other.id === share?.id ? [] : [other.label]))
  // The new share is on the list already before its link is shown.
  const problem = made || submitting ? null : nameProblem(label, others, t, 'modelSharing.invite.titleTaken')
  const sharerProblem = nameProblem(sharer, [], t, 'modelSharing.invite.titleTaken')
  const dailyAllowance = unitsIn(daily, allowance)
  const totalLimit = unitsIn(total, limit)
  const missing: MessageKey | null = label === '' ? 'modelSharing.invite.needsTitle'
    : share === null && sharer === '' ? 'modelSharing.invite.needsName'
    : models.length === 0 ? 'modelSharing.invite.needsModel'
    : null
  const ready = missing === null && !problem && dailyAllowance !== null && totalLimit !== null && !submitting &&
    (share !== null || !sharerProblem)

  const save = async (): Promise<void> => {
    if (!ready) return
    setSubmitting(true)
    await send().finally(() => setSubmitting(false))
  }
  const send = async (): Promise<void> => {
    const sharingEnds = endOfDay(Number(ends))
    const tier: ShareTier = NAMED_TIERS.find(name => name === allowance.pick) ?? 'custom'
    const rules = {
      label, models, places, needsApproval: several && needsApproval, tier, dailyAllowance, totalLimit, effortCapped, windowLimit, asks,
      // Picked as everyone, it follows the number of people later on.
      spotCount: spotCount === places ? PEOPLE_LIMIT_MAX : spotCount,
      ...(ends === 'keep' ? {} : { sharingEnds }),
    }
    if (share) {
      if (await act('changeShare', { id: share.id, ...rules })) onClose()
      return
    }
    const answer = await act<InviteLinkAnswer>('createShare', { sharerName: sharer, ...rules })
    if (answer) setMade({ ...answer, copied: await copyOut(conn, answer.link) })
  }
  const testId = share ? 'model-sharing-edit-dialog' : 'model-sharing-invite-dialog'
  if (made) {
    return (
      <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
        <DialogContent className="max-w-xl" data-testid={testId}>
          <InviteLinkView made={made} places={places} from={sharer} conn={conn} now={now} onDone={onClose} />
        </DialogContent>
      </Dialog>
    )
  }
  const titleField = (
    <NameField
      label={t('modelSharing.invite.titleLabel')}
      hint={t('modelSharing.invite.titleHint')}
      placeholder={t('modelSharing.invite.titlePlaceholder')}
      value={title}
      onChange={setTitle}
      problem={problem}
      testId="model-sharing-invite-name"
    />
  )
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <WideDialogContent
        {...(share ? {} : { 'aria-describedby': undefined })}
        data-testid={testId}
        onSubmit={() => void save()}
        header={
          <DialogHeader>
            <DialogTitle>{t(share ? 'modelSharing.edit.title' : 'modelSharing.invite.title')}</DialogTitle>
            {share ? <DialogDescription>{t('modelSharing.edit.appliesNext')}</DialogDescription> : null}
          </DialogHeader>
        }
        footer={
          <>
            <div className="me-auto min-w-0 text-muted-foreground text-sm" data-testid="model-sharing-missing">
              {failed !== null ? <ActFailure failed={failed} /> : missing ? t(missing) : null}
            </div>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t('modelSharing.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!ready} data-testid={share ? 'model-sharing-edit-save' : 'model-sharing-invite-create'}>
              {t(share ? 'modelSharing.save' : 'modelSharing.invite.create')}
            </Button>
          </>
        }
      >
        {share ? titleField : (
          <Halves>
            {titleField}
            <NameField
              label={t('modelSharing.invite.fromLabel')}
              hint={t('modelSharing.invite.fromHint')}
              value={from}
              onChange={setFrom}
              problem={sharerProblem}
              testId="model-sharing-invite-from"
            />
          </Halves>
        )}
        <Halves>
          <ModelPicker conn={conn} share={share?.id} chosen={models} onChange={setModels} effortCapped={effortCapped} onOpenModels={onOpenModels} />
          <div className="flex min-w-0 flex-col gap-5">
            <ChoicePills
              label={t('modelSharing.invite.placesLabel')}
              hint={range.most < PEOPLE_LIMIT_MAX ? t('modelSharing.invite.placesHint', { max: PEOPLE_LIMIT_MAX }) : null}
              value={String(places)}
              testId="model-sharing-places"
              choices={numbered(range.least, range.most)}
              onChange={picked => setPlaces(Number(picked))}
            />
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
            <ChoicePills
              label={t('modelSharing.limits.window')}
              hint={t('modelSharing.limits.windowDescription')}
              value={String(windowLimit)}
              testId="model-sharing-window"
              choices={WINDOW_LIMITS.map(tokens => ({
                value: String(tokens),
                // Written 400K in every language, as model makers do.
                label: tokens === 0 ? t('modelSharing.limits.windowOwn') : compact(tokens, 'en'),
              }))}
              onChange={picked => setWindowLimit(Number(picked))}
            />
            <ChoicePills
              label={t('modelSharing.invite.endsLabel')}
              hint={share ? null : t('modelSharing.invite.endsHint', { count: INVITE_USE_BY_SECONDS / DAY_SECONDS })}
              value={ends}
              testId="model-sharing-ends"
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
            <Fold
              title={t('modelSharing.asks.title', { items: asks.length > 0 ? askNames(asks, t) : t('modelSharing.asks.none') })}
              testId="model-sharing-asks"
            >
              <div className="flex flex-col gap-5">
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
              <div className="flex flex-col gap-5">
                <Toggle
                  id={effortId}
                  label={t('modelSharing.limits.effortCap')}
                  checked={effortCapped}
                  onChange={setEffortCapped}
                  hint={t('modelSharing.limits.effortCapDescription')}
                  testId="model-sharing-effort-cap"
                />
                {several ? (
                  <ChoicePills
                    label={t('modelSharing.limits.using')}
                    hint={t('modelSharing.limits.usingDescription', { minutes: SPOT_HOLD_MS / 60_000 })}
                    value={String(spotCount)}
                    testId="model-sharing-spots"
                    choices={numbered(1, Math.min(places, PEOPLE_LIMIT_MAX))}
                    onChange={count => setAtOnce(Number(count))}
                  />
                ) : null}
              </div>
            </Fold>
          </div>
        </Halves>
      </WideDialogContent>
    </Dialog>
  )
}

const numbered = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => ({ value: String(from + index), label: String(from + index) }))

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
