/**
 * Contract: the dialog that makes an invite link or changes one (F-47). Models,
 * people and the daily allowance are in view; the rest has a value already and
 * is under More options.
 */
import { ChevronDownIcon, InfoIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

import { isDisplayText, SHARE_ASKS, type ShareAsk } from '../../modelShare/invite/inviteBody'
import { INVITE_USE_BY_SECONDS, PEOPLE_LIMIT_MAX, PLACES_DEFAULT, SPOT_HOLD_MS, WINDOW_LIMIT_DEFAULT, WINDOW_LIMITS } from '../../modelShare/sharer/limits'
import type { ModelChoice } from '../../modelShare/sharer/sharedModels'
import type { SharerView, ShareView } from '../../modelShare/sharer/sharerView'
import { SHARE_NAME_MAX, type ShareTier } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'
import { TIER_AMOUNTS } from './allowance'
import { AmountSegments, NAMED_TIERS, TypedAmount, draftOf, unitsIn, useDailyPresets, type Preset } from './amounts'
import { ASK_TEXTS, askNames } from './askTexts'
import { Hint } from './fields'
import { IconMark } from './IconMark'
import { InviteLinkView, type InviteLinkAnswer } from './InviteLink'
import { ModelPicker, type ListedProviders } from './ModelPicker'
import { ActFailure, ChoiceSelect, DIALOG_CLASS, Fold, Segments, type Choice } from './parts'
import { useNameDraft, useProposedName } from './proposedName'
import { compact, day, roundMoney, UNITS_PER_DOLLAR } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

const DAY_SECONDS = 86_400
const TOTAL_PRESETS = [25, 50, 100, 250]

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

/** The first title that no share has: the plain one, then those with a number from 2. */
function freeTitle(shares: readonly ShareView[], t: TranslateFn): string {
  for (let number = 1; ; number++) {
    const title = number === 1 ? t('modelSharing.invite.titleFirst') : t('modelSharing.invite.titleDefault', { number })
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
  currentModel,
  listed,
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
  /** Ticked from the start in a new one. */
  currentModel: { providerId: string; modelId: string } | null
  listed: ListedProviders | undefined
  onOpenModels: () => void
  onClose: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const { act, failed } = useSharingAct(conn)
  /** From the press until it was refused or its link is shown. */
  const [submitting, setSubmitting] = useState(false)
  const daily = useDailyPresets()
  const total = totalPresets(locale)
  const [title, setTitle] = useState(() => share?.label ?? freeTitle(sharing.shares, t))
  const [models, setModels] = useState<ModelChoice[]>(share?.models ?? [])
  // Taken once: people who join while it is open do not change what can be picked.
  const [range] = useState(() => {
    if (!share) return { least: 1, most: PEOPLE_LIMIT_MAX }
    return { least: Math.max(1, share.used), most: share.places + Math.max(0, PEOPLE_LIMIT_MAX - share.people) }
  })
  const [places, setPlaces] = useState(share?.places ?? PLACES_DEFAULT)
  /** A budget lasts until it is used up. Picked in a new one only. */
  const [period, setPeriod] = useState<ShareView['period']>(share?.period ?? 'day')
  const isBudget = period === 'none'
  const [allowance, setAllowance] = useState(() => draftOf(daily, share?.dailyAllowance ?? TIER_AMOUNTS.regular))
  const [limit, setLimit] = useState(() => draftOf(total, share?.totalLimit ?? 50 * UNITS_PER_DOLLAR))
  /** `keep`: the date in force, passed or not. */
  const [ends, setEnds] = useState<string>(share && !extend ? 'keep' : '30')
  const [effortCapped, setEffortCapped] = useState(share?.effortCapped ?? true)
  const [windowLimit, setWindowLimit] = useState(share?.windowLimit ?? WINDOW_LIMIT_DEFAULT)
  const [approval, setApproval] = useState(share?.approval ?? false)
  const [asks, setAsks] = useState<readonly ShareAsk[]>(share?.asks ?? ['system', 'country'])
  const [atOnce, setAtOnce] = useState(share?.spotCount ?? PEOPLE_LIMIT_MAX)
  const [from, setFrom, leaveFrom] = useNameDraft(useProposedName(), sharing.sharerName)
  const [made, setMade] = useState<InviteLinkAnswer | null>(null)
  /** It was pressed with something missing, which is said from then on. */
  const [tried, setTried] = useState(false)
  // What the sharer comes to change in an existing one is mostly there.
  const [moreOpen, setMoreOpen] = useState(share !== null)
  const [asksOpen, setAsksOpen] = useState(false)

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
    : null
  const hiddenProblem = missing !== null || problem !== null || (share === null && sharerProblem !== null) || totalLimit === null

  const save = async (): Promise<void> => {
    if (submitting) return
    setTried(true)
    if (hiddenProblem) setMoreOpen(true)
    if (hiddenProblem || models.length === 0 || dailyAllowance === null || totalLimit === null) return
    setSubmitting(true)
    await send(dailyAllowance, totalLimit).finally(() => setSubmitting(false))
  }
  const send = async (dailyAllowance: number, totalLimit: number): Promise<void> => {
    const sharingEnds = endOfDay(Number(ends))
    const tier: ShareTier = NAMED_TIERS.find(name => name === allowance.pick) ?? 'custom'
    const rules = {
      label, models, places, tier, dailyAllowance, totalLimit, effortCapped, windowLimit, asks, approval,
      // Picked as everyone, it follows the number of people later on.
      spotCount: spotCount === places ? PEOPLE_LIMIT_MAX : spotCount,
      ...(ends === 'keep' ? {} : { sharingEnds }),
    }
    if (share) {
      if (await act('changeShare', { id: share.id, ...rules })) onClose()
      return
    }
    const answer = await act<InviteLinkAnswer>('createShare', { sharerName: sharer, ...rules, ...(isBudget ? { period } : {}) })
    if (answer) setMade(answer)
  }
  const testId = share ? 'model-sharing-edit-dialog' : 'model-sharing-invite-dialog'
  if (made) {
    return (
      <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
        <DialogContent className={DIALOG_CLASS} data-testid={testId}>
          <InviteLinkView made={made} places={places} from={sharer} conn={conn} now={now} onDone={onClose} />
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent {...(share ? {} : { 'aria-describedby': undefined })} className={DIALOG_CLASS} data-testid={testId}>
        <form
          className="flex min-w-0 flex-col gap-3.5"
          onSubmit={event => {
            event.preventDefault()
            void save()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t(share ? 'modelSharing.edit.title' : 'modelSharing.invite.title')}</DialogTitle>
            {share ? <DialogDescription>{t('modelSharing.edit.appliesNext')}</DialogDescription> : null}
          </DialogHeader>
          <ModelPicker
            conn={conn}
            share={share?.id}
            suggested={currentModel}
            listed={listed}
            missing={tried && models.length === 0}
            chosen={models}
            onChange={setModels}
            effortCapped={effortCapped}
            onOpenModels={onOpenModels}
          />
          <Segments
            label={t('modelSharing.invite.placesLabel')}
            hint={t('modelSharing.invite.placesHint')}
            value={String(places)}
            testId="model-sharing-places"
            choices={share ? numbered(range.least, range.most) : NEW_PLACES.map(count => ({ value: String(count), label: String(count) }))}
            onChange={picked => setPlaces(Number(picked))}
          >
            {share && share.linkKnownTo !== null && places > share.places ? (
              <span role="status" className="text-xs" data-testid="model-sharing-places-relink">
                {t('modelSharing.shares.newAddress', { link: share.label, name: share.linkKnownTo })}
              </span>
            ) : null}
          </Segments>
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="font-semibold text-sm">{t('modelSharing.approval.label')}</span>
              <p id="model-sharing-approval-about" className="text-muted-foreground text-xs">{t(share ? 'modelSharing.approval.editHint' : 'modelSharing.approval.hint')}</p>
            </div>
            <Switch
              checked={approval}
              onCheckedChange={setApproval}
              aria-label={t('modelSharing.approval.label')}
              aria-describedby="model-sharing-approval-about"
              data-testid="model-sharing-approval"
            />
          </div>
          <AmountSegments
            label={t(isBudget ? 'modelSharing.budget.label' : 'modelSharing.invite.allowanceLabel')}
            customLabel={t(isBudget ? 'modelSharing.budget.customLabel' : 'modelSharing.limits.customLabel')}
            hint={t(isBudget ? 'modelSharing.budget.hint' : 'modelSharing.invite.allowanceHint')}
            presets={daily}
            draft={allowance}
            onChange={setAllowance}
            testId="model-sharing-allowance"
          />
          <Fold title={t('modelSharing.invite.more')} testId="model-sharing-more" open={moreOpen} onOpenChange={setMoreOpen}>
            <div className="divide-y divide-border/60 rounded-[14px] border">
              <NameOption
                label={t('modelSharing.invite.titleLabel')}
                value={title}
                onChange={setTitle}
                problem={problem ?? (tried && label === '' ? t('modelSharing.invite.needsTitle') : null)}
                testId="model-sharing-invite-name"
              />
              {share ? null : (
                <NameOption
                  label={t('modelSharing.invite.fromLabel')}
                  value={from}
                  onChange={setFrom}
                  onBlur={leaveFrom}
                  problem={sharerProblem ?? (tried && sharer === '' ? t('modelSharing.invite.needsName') : null)}
                  testId="model-sharing-invite-from"
                />
              )}
              {share ? null : (
                <PickOption
                  label={t('modelSharing.budget.kind')}
                  about={t('modelSharing.budget.kindHint')}
                  value={period}
                  choices={[{ value: 'day', label: t('modelSharing.budget.daily') }, { value: 'none', label: t('modelSharing.budget.lasting') }]}
                  onChange={picked => setPeriod(picked === 'none' ? 'none' : 'day')}
                  testId="model-sharing-period"
                />
              )}
              <PickOption
                label={t('modelSharing.limits.total')}
                about={t('modelSharing.limits.totalDescription')}
                value={limit.pick}
                choices={[...total, { value: 'custom', label: t('modelSharing.limits.custom') }]}
                onChange={pick => setLimit({ ...limit, pick })}
                testId="model-sharing-total"
              >
                {limit.pick === 'custom'
                  ? <TypedAmount label={t('modelSharing.limits.totalCustomLabel')} draft={limit} onChange={setLimit} testId="model-sharing-total" />
                  : null}
              </PickOption>
              <PickOption
                label={t('modelSharing.invite.endsLabel')}
                about={share ? null : t('modelSharing.invite.endsHint', { count: INVITE_USE_BY_SECONDS / DAY_SECONDS })}
                value={ends}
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
                testId="model-sharing-ends"
              />
              <PickOption
                label={t('modelSharing.limits.window')}
                about={t('modelSharing.limits.windowDescription')}
                value={String(windowLimit)}
                choices={WINDOW_LIMITS.map(tokens => ({
                  value: String(tokens),
                  // Written 400K in every language, as model makers do.
                  label: tokens === 0 ? t('modelSharing.limits.windowOwn') : compact(tokens, 'en'),
                }))}
                onChange={picked => setWindowLimit(Number(picked))}
                testId="model-sharing-window"
              />
              <Option
                label={t('modelSharing.asks.title')}
                control={
                  <button
                    type="button"
                    aria-expanded={asksOpen}
                    aria-label={t('modelSharing.asks.title')}
                    aria-describedby="model-sharing-asked"
                    onClick={() => setAsksOpen(!asksOpen)}
                    className="flex items-center gap-1.5 rounded-sm text-end text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:focus-ring"
                    data-testid="model-sharing-asks"
                  >
                    <span id="model-sharing-asked">{asks.length > 0 ? askNames(asks, t) : t('modelSharing.asks.none')}</span>
                    <ChevronDownIcon aria-hidden className={cn('size-4 shrink-0 opacity-60 transition-transform', asksOpen && 'rotate-180')} />
                  </button>
                }
              >
                {asksOpen ? (
                  <div className="flex flex-col gap-3 pt-1">
                    <Hint>{t(share ? 'modelSharing.asks.editHint' : 'modelSharing.asks.hint')}</Hint>
                    {SHARE_ASKS.map(ask => (
                      <div key={ask} className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <div className="text-sm">{t(ASK_TEXTS[ask].name)}</div>
                          <p id={`model-sharing-ask-${ask}`} className="text-muted-foreground text-xs">{t(ASK_TEXTS[ask].hint)}</p>
                        </div>
                        <Switch
                          checked={asks.includes(ask)}
                          onCheckedChange={on => setAsks(SHARE_ASKS.filter(one => (one === ask ? on : asks.includes(one))))}
                          aria-label={t(ASK_TEXTS[ask].name)}
                          aria-describedby={`model-sharing-ask-${ask}`}
                          data-testid={`model-sharing-ask-${ask}`}
                        />
                      </div>
                    ))}
                  </div>
                ) : null}
              </Option>
              {several ? (
                <PickOption
                  label={t('modelSharing.limits.using')}
                  about={t('modelSharing.limits.usingDescription', { minutes: SPOT_HOLD_MS / 60_000 })}
                  value={String(spotCount)}
                  choices={numbered(1, Math.min(places, PEOPLE_LIMIT_MAX))}
                  onChange={count => setAtOnce(Number(count))}
                  testId="model-sharing-spots"
                />
              ) : null}
              <Option
                label={t('modelSharing.limits.effortCap')}
                about={t('modelSharing.limits.effortCapDescription')}
                control={
                  <Switch
                    checked={effortCapped}
                    onCheckedChange={setEffortCapped}
                    aria-label={t('modelSharing.limits.effortCap')}
                    data-testid="model-sharing-effort-cap"
                  />
                }
              />
            </div>
          </Fold>
          <ActFailure failed={failed} />
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t('modelSharing.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting} data-testid={share ? 'model-sharing-edit-save' : 'model-sharing-invite-create'}>
              {t(share ? 'modelSharing.save' : 'modelSharing.invite.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** For how many people a new link can be. */
const NEW_PLACES = [1, 3, 5, PEOPLE_LIMIT_MAX]

const numbered = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => ({ value: String(from + index), label: String(from + index) }))

/** One line of More options: what it is, and its value at the end. `about` is behind an icon. */
function Option({ label, about = null, control, children }: { label: ReactNode; about?: string | null; control: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 px-3.5 py-2">
      <div className="flex min-h-[30px] flex-wrap items-center justify-between gap-x-2.5 gap-y-1 text-sm">
        <span className="flex min-w-0 items-center gap-1.5">{label}{about ? <IconMark icon={InfoIcon} text={about} /> : null}</span>
        {control}
      </div>
      {children}
    </div>
  )
}

const QUIET_BOX = 'border-transparent bg-transparent text-muted-foreground shadow-none hover:border-border dark:bg-transparent'

function PickOption({ label, about, value, choices, onChange, testId, children }: {
  label: string
  about: string | null
  value: string
  choices: readonly Choice[]
  onChange: (value: string) => void
  testId: string
  children?: ReactNode
}) {
  return (
    <Option
      label={label}
      about={about}
      control={<ChoiceSelect value={value} label={label} choices={choices} onChange={onChange} testId={testId} className={cn(QUIET_BOX, 'pe-0')} />}
    >
      {children}
    </Option>
  )
}

function NameOption({ label, value, onChange, onBlur, problem, testId }: {
  label: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  problem: string | null
  testId: string
}) {
  return (
    <Option
      label={<label htmlFor={testId}>{label}</label>}
      control={
        <Input
          id={testId}
          value={value}
          autoComplete="off"
          onChange={event => onChange(event.target.value)}
          onBlur={onBlur}
          aria-invalid={problem !== null}
          aria-describedby={problem ? `${testId}-problem` : undefined}
          className={cn('h-[30px] w-44 px-1.5 text-end text-sm focus:text-foreground', QUIET_BOX)}
          data-testid={testId}
        />
      }
    >
      {problem ? <p id={`${testId}-problem`} role="alert" className="text-destructive text-xs">{problem}</p> : null}
    </Option>
  )
}
