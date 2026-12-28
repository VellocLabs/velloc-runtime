/**
 * Contract: making an invite, and handing out its link (F-47). The link lets
 * whoever holds it join, so it is copied and never drawn in full.
 */
import { CopyIcon } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { writeClipboard } from '@/utils/clipboard'

import { isDisplayText } from '../../modelShare/invite/inviteBody'
import { INVITE_USE_BY_SECONDS } from '../../modelShare/sharer/limits'
import { SHARE_NAME_MAX, type ShareTier } from '../../modelShare/wire'
import type { SharerView } from '../../modelShare/sharer/sharerView'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'
import { ActFailure, AmountField, ChoiceSelect } from './parts'
import { day, money, typedAmount, UNITS_PER_DOLLAR, unitsOf } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

const DAY_SECONDS = 86_400
const TIER_AMOUNTS = {
  light: 1 * UNITS_PER_DOLLAR,
  regular: 3 * UNITS_PER_DOLLAR,
  generous: 10 * UNITS_PER_DOLLAR,
} as const satisfies Partial<Record<ShareTier, number>>
const TIER_LABELS: Record<ShareTier, MessageKey> = {
  light: 'modelSharing.allowance.light',
  regular: 'modelSharing.allowance.regular',
  generous: 'modelSharing.allowance.generous',
  custom: 'modelSharing.limits.custom',
}
const TIERS: readonly ShareTier[] = ['light', 'regular', 'generous', 'custom']

// ---- a daily allowance -------------------------------------------------------

export type AllowanceDraft = { tier: ShareTier; custom: string }

export const allowanceDraft = (tier: ShareTier, units: number): AllowanceDraft => ({
  // A preset whose amount is another one by now is shown as what it is.
  tier: tier !== 'custom' && TIER_AMOUNTS[tier] === units ? tier : 'custom',
  custom: typedAmount(units),
})

export const allowanceUnits = ({ tier, custom }: AllowanceDraft): number | null =>
  tier === 'custom' ? unitsOf(custom) : TIER_AMOUNTS[tier]

export function AllowanceField({
  draft,
  onChange,
  label,
  overall,
  hint,
}: {
  draft: AllowanceDraft
  onChange: (draft: AllowanceDraft) => void
  label: string
  /** The total daily limit, which holds when it is lower. */
  overall: number
  hint?: string
}) {
  const t = useT()
  const locale = useLocale()
  const id = useId()
  const units = allowanceUnits(draft)
  const aDay = (amount: number): string => t('modelSharing.allowance.amount', { amount: money(amount, locale) })
  return (
    <Field id={id} label={label}>
      <ChoiceSelect
        id={id}
        value={draft.tier}
        testId="model-sharing-allowance"
        className="w-full"
        choices={TIERS.map(tier => ({
          value: tier,
          label: t(TIER_LABELS[tier]),
          ...(tier === 'custom' ? {} : { detail: aDay(TIER_AMOUNTS[tier]) }),
        }))}
        onChange={tier => onChange({ ...draft, tier: tier as ShareTier })}
      />
      {draft.tier === 'custom' ? (
        <AmountField
          label={t('modelSharing.limits.customLabel')}
          value={draft.custom}
          onChange={custom => onChange({ ...draft, custom })}
          invalid={units === null ? t('modelSharing.limits.customInvalid') : null}
          testId="model-sharing-allowance-amount"
        />
      ) : (
        <Hint>{aDay(TIER_AMOUNTS[draft.tier])}</Hint>
      )}
      {units !== null && units > overall ? (
        <p className="text-warning text-xs">
          {t('modelSharing.invite.allowanceOverLimit', { amount: money(units, locale), limit: money(overall, locale) })}
        </p>
      ) : null}
      {hint ? <Hint>{hint}</Hint> : null}
    </Field>
  )
}

// ---- when sharing ends ---------------------------------------------------------

const END_DAYS = ['7', '30', '90'] as const
export type EndsDraft = 'keep' | (typeof END_DAYS)[number]

/** The date a pick stands for, or undefined to leave it as it is. */
export const endsAt = (draft: EndsDraft): number | undefined =>
  draft === 'keep' ? undefined : Math.floor(Date.now() / 1000) + Number(draft) * DAY_SECONDS

/** The pick a dialog opens with: a date still to come is kept. */
export const endsDraft = (current: number, now: number): EndsDraft => (current > now ? 'keep' : '30')

export function EndsField({
  draft,
  onChange,
  current,
  now,
  hint,
}: {
  draft: EndsDraft
  onChange: (draft: EndsDraft) => void
  /** The date in force, offered while it is still to come. */
  current?: number
  now: number
  hint?: string
}) {
  const t = useT()
  const locale = useLocale()
  const id = useId()
  return (
    <Field id={id} label={t('modelSharing.invite.endsLabel')}>
      <ChoiceSelect
        id={id}
        value={draft}
        testId="model-sharing-ends"
        className="w-full"
        choices={[
          ...(current !== undefined && current > now
            ? [{ value: 'keep', label: t('modelSharing.edit.endsKeep', { date: day(current, now, locale) }) }]
            : []),
          ...END_DAYS.map(days => ({ value: days, label: t('modelSharing.invite.endsInDays', { count: Number(days) }) })),
        ]}
        onChange={picked => onChange(picked as EndsDraft)}
      />
      {hint ? <Hint>{hint}</Hint> : null}
    </Field>
  )
}

// ---- names -----------------------------------------------------------------------

/** Every name on the list and every label of an invite; no two may be the same. */
export const namesTaken = (sharing: SharerView): ReadonlySet<string> =>
  new Set([...sharing.roster.map(person => person.name), ...sharing.invites.map(invite => invite.label)])

/** What is wrong with a name, or null. An empty one is only not finished. */
export function nameProblem(name: string, taken: ReadonlySet<string>, t: TranslateFn, takenKey: MessageKey): string | null {
  if (name === '') return null
  if (!isDisplayText(name, SHARE_NAME_MAX)) return t('modelSharing.people.nameTooLong')
  return taken.has(name) ? t(takenKey, { name }) : null
}

export function NameField({
  label,
  hint,
  value,
  onChange,
  problem,
  placeholder,
  testId,
}: {
  label: string
  hint: string
  value: string
  onChange: (value: string) => void
  problem: string | null
  placeholder?: string
  testId: string
}) {
  const id = useId()
  return (
    <Field id={id} label={label}>
      <Input
        id={id}
        value={value}
        autoComplete="off"
        placeholder={placeholder}
        onChange={event => onChange(event.target.value)}
        aria-invalid={problem !== null}
        aria-describedby={`${id}-hint`}
        data-testid={testId}
      />
      {problem ? (
        <p id={`${id}-hint`} role="alert" className="text-destructive text-xs">
          {problem}
        </p>
      ) : (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
    </Field>
  )
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium text-sm">
        {label}
      </label>
      {children}
    </div>
  )
}

const Hint = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground text-xs">{children}</p>

// ---- the link -----------------------------------------------------------------------

/** What an action that makes or reads an invite answers. */
export type InviteLinkAnswer = { inviteId: string; useBy: number; link: string }

/** What is copied: one sentence, and the link on a line of its own. */
export const shareTextOf = (link: string, from: string, t: TranslateFn): string =>
  `${t('modelSharing.invite.shareText', { from })}\n${link}`

const masked = (link: string): string => `${link.slice(0, link.lastIndexOf('.') + 1)}${'•'.repeat(20)}`

/** The second state of every dialog that makes an invite: its link, to copy. */
export function InviteLinkView({
  answer,
  name,
  places,
  from,
  now,
  onDone,
}: {
  answer: InviteLinkAnswer
  name: string
  places: number
  from: string
  now: number
  onDone: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null)
  const date = day(answer.useBy, now, locale)
  const copy = async (): Promise<void> => {
    setCopied((await writeClipboard(shareTextOf(answer.link, from, t))) ? 'copied' : 'failed')
    setTimeout(() => setCopied(null), 2000)
  }
  return (
    <div className="flex flex-col gap-4" data-testid="model-sharing-invite-created">
      <DialogHeader>
        <DialogTitle>{t('modelSharing.invite.createdTitle', { name })}</DialogTitle>
        <DialogDescription>
          {places > 1
            ? t('modelSharing.invite.createdBodyPlaces', { count: places, date })
            : t('modelSharing.invite.createdBody', { name, date })}
        </DialogDescription>
      </DialogHeader>
      <textarea
        readOnly
        rows={3}
        value={shareTextOf(masked(answer.link), from, t)}
        aria-label={t('modelSharing.invite.linkAria')}
        className="w-full resize-none [overflow-wrap:anywhere] rounded-md border bg-muted/40 px-3 py-2 text-sm outline-none focus-visible:focus-ring"
        data-testid="model-sharing-invite-link"
      />
      <Hint>
        {places > 1 ? t('modelSharing.invite.createdBetaNotePlaces') : t('modelSharing.invite.createdBetaNote', { name })}
      </Hint>
      <DialogFooter>
        <Button variant="outline" size="sm" onClick={onDone} data-testid="model-sharing-invite-done">
          {t('modelSharing.invite.done')}
        </Button>
        <Button size="sm" autoFocus onClick={() => void copy()} data-testid="model-sharing-invite-copy">
          <CopyIcon className="size-4" />
          <span role="status">
            {copied === 'copied'
              ? t('modelSharing.invite.copied')
              : copied === 'failed'
                ? t('modelSharing.invite.copyFailed')
                : t('modelSharing.invite.copyLink')}
          </span>
        </Button>
      </DialogFooter>
    </div>
  )
}

// ---- a first invite ------------------------------------------------------------------

export function CreateInviteDialog({
  sharing,
  conn,
  now,
  onClose,
}: {
  sharing: SharerView
  conn: ModelSharingConnection
  now: number
  onClose: () => void
}) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn)
  const [places, setPlaces] = useState(1)
  const [name, setName] = useState('')
  const [allowance, setAllowance] = useState<AllowanceDraft>({ tier: 'regular', custom: typedAmount(TIER_AMOUNTS.regular) })
  const [ends, setEnds] = useState<EndsDraft>('30')
  const [needsApproval, setNeedsApproval] = useState(true)
  const [from, setFrom] = useState(sharing.rules.sharerName)
  const [made, setMade] = useState<InviteLinkAnswer | null>(null)
  const placesId = useId()
  const approveId = useId()

  const several = places > 1
  const free = Math.max(1, sharing.rules.peopleLimit - sharing.people.count)
  const label = name.trim()
  const sharer = from.trim()
  // The new invite is on the list already while its link is shown.
  const problem = made
    ? null
    : nameProblem(label, namesTaken(sharing), t, several ? 'modelSharing.invite.labelTaken' : 'modelSharing.invite.nameTaken')
  const sharerProblem = nameProblem(sharer, new Set(), t, 'modelSharing.invite.nameTaken')
  const units = allowanceUnits(allowance)
  const ready = label !== '' && !problem && sharer !== '' && !sharerProblem && units !== null && !busy

  const create = async (): Promise<void> => {
    if (!ready) return
    if (sharer !== sharing.rules.sharerName && !(await act('setRules', { sharerName: sharer }))) return
    const answer = await act<InviteLinkAnswer>('createInvite', {
      label, places, needsApproval: several && needsApproval, tier: allowance.tier, dailyAllowance: units, sharingEnds: endsAt(ends),
    })
    if (answer) setMade(answer)
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent
        {...(made ? {} : { 'aria-describedby': undefined })}
        className="max-h-[90vh] overflow-y-auto"
        data-testid="model-sharing-invite-dialog"
      >
        {made ? (
          <InviteLinkView answer={made} name={label} places={places} from={sharer} now={now} onDone={onClose} />
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={event => {
              event.preventDefault()
              void create()
            }}
          >
            <DialogHeader>
              <DialogTitle>{t('modelSharing.people.invite')}</DialogTitle>
            </DialogHeader>
            <Field id={placesId} label={t('modelSharing.invite.placesLabel')}>
              <ChoiceSelect
                id={placesId}
                value={String(places)}
                testId="model-sharing-places"
                className="w-full"
                choices={Array.from({ length: free }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }))}
                onChange={picked => setPlaces(Number(picked))}
              />
              <Hint>{free === 1 ? t('modelSharing.invite.placesHintOne') : t('modelSharing.invite.placesHint', { count: free })}</Hint>
            </Field>
            <NameField
              label={several ? t('modelSharing.invite.labelLabel') : t('modelSharing.invite.nameLabel')}
              hint={several ? t('modelSharing.invite.labelHint') : t('modelSharing.invite.nameHint')}
              placeholder={several ? t('modelSharing.invite.labelPlaceholder') : t('modelSharing.invite.namePlaceholder')}
              value={name}
              onChange={setName}
              problem={problem}
              testId="model-sharing-invite-name"
            />
            <AllowanceField
              draft={allowance}
              onChange={setAllowance}
              label={several ? t('modelSharing.invite.allowanceEachLabel') : t('modelSharing.invite.allowanceLabel')}
              overall={sharing.rules.totalDailyLimit}
              hint={t('modelSharing.invite.allowanceHint')}
            />
            <EndsField
              draft={ends}
              onChange={setEnds}
              now={now}
              hint={t('modelSharing.invite.endsHint', { count: INVITE_USE_BY_SECONDS / DAY_SECONDS })}
            />
            {several ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-4">
                  <span className="font-medium text-sm">{t('modelSharing.invite.approveLabel')}</span>
                  <Switch
                    checked={needsApproval}
                    onCheckedChange={setNeedsApproval}
                    aria-label={t('modelSharing.invite.approveLabel')}
                    aria-describedby={approveId}
                    data-testid="model-sharing-approve"
                  />
                </div>
                <p id={approveId} className={needsApproval ? 'text-muted-foreground text-xs' : 'text-warning text-xs'}>
                  {t(needsApproval ? 'modelSharing.invite.approveDescription' : 'modelSharing.invite.approveOffWarning')}
                </p>
              </div>
            ) : null}
            <NameField
              label={t('modelSharing.invite.fromLabel')}
              hint={t('modelSharing.invite.fromHint')}
              value={from}
              onChange={setFrom}
              problem={sharerProblem}
              testId="model-sharing-invite-from"
            />
            <ActFailure failed={failed} sharing={sharing} />
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                {t('modelSharing.cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={!ready} data-testid="model-sharing-invite-create">
                {t('modelSharing.invite.create')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ---- another invite for the same person -------------------------------------------------

/** Who a new invite is for: a person on the list, or an invite nobody used. */
export type Reinvited = {
  action: 'inviteAgain' | 'renewInvite'
  id: string
  name: string
  sharingEnds: number
  /** What stops working when it is made. */
  stops: 'computer' | 'invite' | null
}

export function NewInviteDialog({
  target,
  sharing,
  conn,
  now,
  onClose,
}: {
  target: Reinvited
  sharing: SharerView
  conn: ModelSharingConnection
  now: number
  onClose: () => void
}) {
  const t = useT()
  const { act, busy, failed } = useSharingAct(conn)
  const [ends, setEnds] = useState<EndsDraft>(() => endsDraft(target.sharingEnds, now))
  const [made, setMade] = useState<InviteLinkAnswer | null>(null)
  const { name } = target
  const create = async (): Promise<void> => {
    const sharingEnds = endsAt(ends)
    const answer = await act<InviteLinkAnswer>(target.action, { id: target.id, ...(sharingEnds === undefined ? {} : { sharingEnds }) })
    if (answer) setMade(answer)
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent data-testid="model-sharing-reinvite-dialog">
        {made ? (
          <InviteLinkView answer={made} name={name} places={1} from={sharing.rules.sharerName} now={now} onDone={onClose} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('modelSharing.reissue.title', { name })}</DialogTitle>
              <DialogDescription className="flex flex-col gap-2">
                {target.stops ? (
                  <span>{t(target.stops === 'computer' ? 'modelSharing.reissue.bodyUsed' : 'modelSharing.reissue.bodyUnused')}</span>
                ) : null}
                <span>{t('modelSharing.reissue.keeps', { name })}</span>
              </DialogDescription>
            </DialogHeader>
            <EndsField draft={ends} onChange={setEnds} current={target.sharingEnds} now={now} />
            <ActFailure failed={failed} sharing={sharing} />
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
