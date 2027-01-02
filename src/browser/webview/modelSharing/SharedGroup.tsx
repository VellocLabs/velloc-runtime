/**
 * Contract: the invite links and the people who joined with each (F-47): what a
 * link holds, how it runs, and what can be done about it and about each person.
 */
import { BoxIcon, CalendarClockIcon, GaugeIcon, UsersIcon, WalletIcon, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { PEOPLE_LIMIT_MAX, SHARES_MAX } from '../../modelShare/sharer/limits'
import type { PersonEdit } from '../../modelShare/sharer/people'
import type { ComputerView, PersonView, SharerView, ShareView } from '../../modelShare/sharer/sharerView'
import { useLocale, useT } from '../i18n'
import type { TranslateFn } from '../i18n/translate'
import { CopyButton, CopyNote, copyOut, messageOf, useCopyResult } from './copying'
import { NewInviteDialog, type InviteLinkAnswer } from './InviteLink'
import { ActFailure, Fold } from './parts'
import { DeleteShareDialog, RemoveDialog } from './PersonDialogs'
import { PersonEditDialog } from './PersonEditDialog'
import { isOver, PeopleHeader, PersonRow } from './PersonRow'
import type { ListedProviders } from './ModelPicker'
import { RowMenu, type MenuAction } from './RowMenu'
import { ShareDialog } from './ShareDialog'
import { day, money, UNITS_PER_DOLLAR } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

/** The share whose dialog is open: `new`, or the id of the one that is changed. */
export type OpenShare = 'new' | { id: string; extend?: boolean } | null

type Asking =
  | { kind: 'edit' | 'remove'; person: PersonView }
  | { kind: 'again'; person: PersonView; computer: ComputerView }
  | { kind: 'delete'; share: ShareView }

const EMPTY_PICTURE_URL = `${import.meta.env.BASE_URL}model_sharing_192.png`

/** What the menu of a person can add for today, in dollars. */
const QUICK_ADDS = [1, 3]

type ShareRun = { state: 'ended' | 'paused' | 'limit' | 'unavailable' | 'using' | 'sharing'; text: string }

/** How a share runs now, what stops it first. */
function runOf(share: ShareView, using: boolean, now: number, locale: string, t: TranslateFn): ShareRun {
  if (share.ended) return { state: 'ended', text: t('modelSharing.people.statusEnded', { date: day(share.sharingEnds, now, locale) }) }
  if (share.paused) return { state: 'paused', text: t('modelSharing.people.statusPaused') }
  if (share.limitReached) return { state: 'limit', text: t('modelSharing.shares.statusLimit') }
  if (share.usable === 0) return { state: 'unavailable', text: t('modelSharing.shares.statusUnavailable') }
  return { state: using ? 'using' : 'sharing', text: t('modelSharing.shares.statusSharing') }
}

const RUN_DOTS: Record<ShareRun['state'], string> = {
  ended: 'bg-muted-foreground', paused: 'bg-muted-foreground',
  limit: 'bg-warning', unavailable: 'bg-warning', using: 'bg-success', sharing: 'bg-success',
}

export function SharedGroup({
  sharing,
  conn,
  now,
  openShare,
  setOpenShare,
  currentModel,
  listed,
  onOpenModels,
}: {
  sharing: SharerView
  conn: ModelSharingConnection
  now: number
  openShare: OpenShare
  setOpenShare: (open: OpenShare) => void
  currentModel: { providerId: string; modelId: string } | null
  listed: ListedProviders | undefined
  onOpenModels: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const { act, failed } = useSharingAct(conn, true)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [result, copy] = useCopyResult()
  /** The full shares whose link was copied here: they say that it lets nobody new in. */
  const [copiedFull, setCopiedFull] = useState<ReadonlySet<string>>(new Set())
  /** By share: the person whose pause here gave its link a new address, until that is copied. */
  const [relinkedBy, setRelinkedBy] = useState<Readonly<Record<string, string>>>({})
  /** By person: all that is added for today once the requests still unanswered are done. */
  const asked = useRef(new Map<string, number>())
  const { roster, shares } = sharing

  const noRoom = shares.length >= SHARES_MAX ? t('modelSharing.shares.atMax', { max: SHARES_MAX }) : null
  const edited = openShare !== null && openShare !== 'new' ? shares.find(share => share.id === openShare.id) : undefined
  const close = (): void => setAsking(null)

  const createRef = useRef<HTMLButtonElement>(null)
  const wasCreating = useRef(false)
  useEffect(() => {
    // The button that opened the dialog is gone once the first link was made in it.
    if (wasCreating.current && openShare === null && document.activeElement === document.body) {
      createRef.current?.focus({ preventScroll: true })
    }
    wasCreating.current = openShare === 'new'
  }, [openShare])

  /** `place` says what came of it. */
  const copyInvite = (place: string, id: string, linkOnly = false): Promise<boolean> =>
    copy(place, async () => {
      const answer = await act<InviteLinkAnswer>('inviteLink', { id })
      return answer !== null && copyOut(conn, linkOnly ? answer.link : messageOf(answer.link, sharing.sharerName, t))
    })
  const resultAt = (place: string): boolean | null => (result?.of === place ? result.ok : null)
  const copyShare = async ({ id, link }: ShareView, linkOnly = false): Promise<void> => {
    const ok = await copyInvite(linkOnly ? `menu-${id}` : id, id, linkOnly)
    if (ok && link === 'full') setCopiedFull(full => new Set(full).add(id))
    if (ok) setRelinkedBy(({ [id]: _said, ...others }) => others)
  }

  const change = (id: string, edit: PersonEdit): Promise<object | null> => act('changePerson', { id, ...edit })
  /** To their budget, or for today. */
  const addMore = async ({ id, extraToday, budget }: PersonView, units: number): Promise<void> => {
    const whole = (asked.current.get(id) ?? budget?.added ?? extraToday) + units
    asked.current.set(id, whole)
    await change(id, budget ? { added: whole } : { extraToday: whole })
    if (asked.current.get(id) === whole) asked.current.delete(id)
  }
  /** Who was stopped may know the link, which got a new address if it was open. */
  const sayRelinked = ({ name }: PersonView, { id, link }: ShareView): void => {
    if (link === 'open') setRelinkedBy(said => ({ ...said, [id]: name }))
  }
  const pausePerson = async (person: PersonView, share: ShareView): Promise<void> => {
    if (await change(person.id, { paused: true })) sayRelinked(person, share)
  }

  const actionsOf = (person: PersonView, share: ShareView): MenuAction[] => {
    const { id, invite, paused, standing, computers } = person
    const [computer] = computers
    // Nothing is taken from someone it is over for already, but the link they still know changes.
    const asks = (standing !== 'revoked' || share.linkKnownTo !== null) && (!isOver(person) || standing === 'expired' || share.link !== 'lapsed')
    return [
      ...(invite ? [{ id: 'copy', label: t('modelSharing.people.copyInvite'), run: () => void copyInvite(id, invite.id, true) }] : []),
      // It takes the place of one computer: of several, each has it in *More information*.
      ...(computer === undefined || computers.length > 1 ? [] : [{
        id: 'again',
        label: t('modelSharing.people.newInvite'),
        run: () => setAsking({ kind: 'again', person, computer }),
        // Someone who counts already takes no second place.
        blocked: share.ended ? t('modelSharing.shares.endedFirst')
          : share.people >= PEOPLE_LIMIT_MAX && isOver(person)
            ? t('modelSharing.people.inviteAtMax', { max: PEOPLE_LIMIT_MAX })
            : null,
      }]),
      ...(isOver(person) ? [] : [
        ...QUICK_ADDS.map(dollars => ({
          id: `add-${dollars}`,
          label: t(person.budget ? 'modelSharing.budget.addAmount' : 'modelSharing.people.addAmountToday', { amount: money(dollars * UNITS_PER_DOLLAR, locale) }),
          run: () => void addMore(person, dollars * UNITS_PER_DOLLAR),
        })),
        // Who waits can use nothing as it is.
        ...(person.awaiting ? [] : [paused
          ? { id: 'resume', label: t('modelSharing.people.resume'), run: () => void change(id, { paused: false }) }
          : { id: 'pause', label: t('modelSharing.people.pause'), run: () => void pausePerson(person, share) }]),
      ]),
      {
        id: 'remove',
        label: t(asks ? 'modelSharing.shares.delete' : 'modelSharing.shares.deleteConfirm'),
        danger: true,
        run: () => (asks ? setAsking({ kind: 'remove', person }) : void act('removePerson', { id })),
      },
    ]
  }
  const menuOf = (person: PersonView, share: ShareView): ReactNode => (
    <RowMenu
      label={t('modelSharing.people.actionsAria', { name: person.name })}
      testId={`model-sharing-menu-${person.id}`}
      actions={actionsOf(person, share)}
    />
  )

  const shareCard = (share: ShareView): ReactNode => {
    const { id, label, paused } = share
    const members = roster.filter(person => person.share === id)
    const current = members.filter(person => !isOver(person))
    const over = members.filter(isOver)
    const rows = (people: readonly PersonView[]): ReactNode => (
      <div role="list" aria-label={label} className="divide-y divide-border/60">
        {people.map(person => (
          <PersonRow
            key={person.id}
            person={person}
            share={share}
            now={now}
            conn={conn}
            note={<CopyNote ok={resultAt(person.id)} />}
            menu={menuOf(person, share)}
            onEdit={() => setAsking({ kind: 'edit', person })}
            onApprove={() => void change(person.id, { approved: true })}
            onDecline={() => setAsking({ kind: 'remove', person })}
          />
        ))}
      </div>
    )
    return (
      <div
        key={id}
        className="@container divide-y divide-border/60 overflow-hidden rounded-[14px] border"
        data-testid={`model-sharing-share-${id}`}
      >
        <ShareRow
          share={share}
          run={runOf(share, current.some(person => person.using), now, locale, t)}
          now={now}
          copied={resultAt(id)}
          note={<CopyNote ok={resultAt(`menu-${id}`)} />}
          fullSaid={share.link === 'full' && copiedFull.has(id)}
          relinkedBy={relinkedBy[id] ?? null}
          onCopy={() => void copyShare(share)}
          onExtend={() => setOpenShare({ id, extend: true })}
          onRaise={() => setOpenShare({ id })}
          onResume={() => void act('pauseShare', { id, paused: false })}
          menu={
            <RowMenu
              label={t('modelSharing.people.actionsAria', { name: label })}
              testId={`model-sharing-menu-${id}`}
              actions={[
                ...(share.ended ? [] : [{ id: 'link', label: t('modelSharing.invite.copyLink'), run: () => void copyShare(share, true) }]),
                { id: 'edit', label: t('modelSharing.shares.edit'), run: () => setOpenShare({ id }) },
                {
                  id: 'restart',
                  label: t('modelSharing.shares.restart'),
                  run: () => void act('restartShare', { id }),
                  blocked: share.spent.used === 0 ? t('modelSharing.shares.nothingUsed') : null,
                },
                ...(paused ? [] : [{ id: 'pause', label: t('modelSharing.people.pause'), run: () => void act('pauseShare', { id, paused: true }) }]),
                { id: 'delete', label: t('modelSharing.shares.delete'), danger: true, run: () => setAsking({ kind: 'delete', share }) },
              ]}
            />
          }
        />
        {members.length === 0 ? <p className="px-3.5 py-3 ps-7 text-muted-foreground text-xs">{t('modelSharing.shares.nobodyJoined')}</p> : null}
        {current.length > 0 ? <PeopleHeader /> : null}
        {current.length > 0 ? rows(current) : null}
        {over.length > 0 ? (
          <Fold title={t('modelSharing.people.ended', { count: over.length })} testId={`model-sharing-ended-${id}`} className="py-1.5 ps-5">
            <div className="-ms-5">{rows(over)}</div>
          </Fold>
        ) : null}
      </div>
    )
  }
  const inAll = shares.reduce((sum, share) => sum + share.total, 0)
  /** As they are now, for a dialog that is open while things go on. */
  const editedPerson = asking?.kind === 'edit' ? roster.find(person => person.id === asking.person.id) : undefined
  const editedShare = shares.find(share => share.id === editedPerson?.share)

  const createButton = (
    <Button
      ref={createRef}
      size="sm"
      disabled={noRoom !== null}
      aria-describedby={noRoom ? 'model-sharing-invite-about' : undefined}
      onClick={() => setOpenShare('new')}
      data-testid="model-sharing-invite"
    >
      {t('modelSharing.shares.create')}
    </Button>
  )

  return (
    <section data-testid="model-sharing-shares">
      <div className="mb-2.5 flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-base leading-normal">{t('modelSharing.shares.title')}</h2>
          <p id="model-sharing-invite-about" className="text-muted-foreground text-sm">{noRoom ?? t('modelSharing.shares.description')}</p>
        </div>
        {shares.length > 0 ? createButton : null}
      </div>
      <ActFailure failed={failed} />
      {shares.length > 0 ? (
        <>
          <div className="flex flex-col gap-2.5">{shares.map(shareCard)}</div>
          {inAll > 0 || roster.length > 0 ? (
            <p className="mt-2.5 text-muted-foreground text-xs" data-testid="model-sharing-all-links">
              {t('modelSharing.usage.allLinks', { amount: money(inAll, locale) })}
            </p>
          ) : null}
        </>
      ) : (
        <div className="flex flex-col items-center gap-3.5 rounded-[14px] border px-[22px] py-8 text-center" data-testid="model-sharing-empty">
          {/* Its lines are black: on a dark page it needs a light ground. */}
          <img
            src={EMPTY_PICTURE_URL}
            alt=""
            width={96}
            height={96}
            draggable={false}
            className="size-24 dark:rounded-2xl dark:bg-foreground dark:p-2.5"
          />
          <p className="text-muted-foreground text-sm">{t('modelSharing.shares.empty')}</p>
          {createButton}
        </div>
      )}
      {openShare === 'new' || edited ? (
        <ShareDialog
          key={edited?.id ?? 'new'}
          share={edited ?? null}
          extend={openShare !== 'new' && openShare?.extend === true}
          sharing={sharing}
          conn={conn}
          now={now}
          currentModel={currentModel}
          listed={listed}
          onOpenModels={onOpenModels}
          onClose={() => setOpenShare(null)}
        />
      ) : null}
      {asking?.kind === 'again' ? (
        <NewInviteDialog person={asking.person} computer={asking.computer} sharing={sharing} conn={conn} now={now} onClose={close} />
      ) : null}
      {editedPerson && editedShare ? (
        <PersonEditDialog key={editedPerson.id} person={editedPerson} share={editedShare} sharing={sharing} conn={conn} now={now} onRelinked={() => sayRelinked(editedPerson, editedShare)} onClose={close} />
      ) : null}
      {asking?.kind === 'remove' ? (
        <RemoveDialog person={asking.person} share={shares.find(share => share.id === asking.person.share)} conn={conn} onClose={close} />
      ) : null}
      {asking?.kind === 'delete' ? <DeleteShareDialog share={asking.share} conn={conn} onClose={close} /> : null}
    </section>
  )
}

function ShareRow({
  share,
  run,
  now,
  copied,
  note,
  fullSaid,
  relinkedBy,
  onCopy,
  onExtend,
  onRaise,
  onResume,
  menu,
}: {
  share: ShareView
  run: ShareRun
  now: number
  /** What came of the last press of the copy button, for a moment. */
  copied: boolean | null
  note: ReactNode
  fullSaid: boolean
  /** Who was paused, when the link got a new address by it. */
  relinkedBy: string | null
  onCopy: () => void
  onExtend: () => void
  onRaise: () => void
  onResume: () => void
  menu: ReactNode
}) {
  const t = useT()
  const locale = useLocale()
  const { id, label, places, used, models, dailyAllowance, totalLimit, spent, sharingEnds, paused, ended } = share
  const limit = { used: money(spent.used, locale), limit: money(totalLimit, locale) }
  return (
    <div className="divide-y divide-border/60" data-testid={`model-sharing-row-${id}`} data-run={run.state}>
      <div className="flex flex-wrap items-center gap-2.5 px-3.5 py-3.5">
        <div className="min-w-0 flex-1 basis-40">
          <h3 className="break-words font-semibold text-sm">{label}</h3>
          <span className={cn('flex items-center gap-1.5 text-xs', RUN_DOTS[run.state] === 'bg-warning' ? 'text-warning' : 'text-muted-foreground')}>
            <span aria-hidden className={cn('size-2 shrink-0 rounded-full', RUN_DOTS[run.state])} />
            {run.text}
          </span>
        </div>
        {note}
        {ended ? (
          <Button size="sm" onClick={onExtend} data-testid={`model-sharing-extend-${id}`}>
            {t('modelSharing.shares.extend')}
          </Button>
        ) : (
          <CopyButton
            variant={copied === null ? 'default' : 'outline'}
            label={t('modelSharing.invite.copyMessage')}
            result={copied}
            aria-label={copied === null ? t('modelSharing.shares.copyAria', { name: label }) : undefined}
            onClick={onCopy}
            data-testid={`model-sharing-copy-${id}`}
          />
        )}
        {paused ? (
          <Button
            variant="outline"
            size="sm"
            aria-label={t('modelSharing.shares.resumeAria', { name: label })}
            onClick={onResume}
            data-testid={`model-sharing-resume-${id}`}
          >
            {t('modelSharing.people.resume')}
          </Button>
        ) : null}
        {menu}
      </div>
      <div className="flex flex-wrap items-center gap-x-[22px] gap-y-1 px-3.5 py-2.5 text-muted-foreground text-xs">
        <Chip icon={UsersIcon} text={t('modelSharing.shares.joined', { used, total: places })} />
        <Chip icon={BoxIcon} text={models.length === 1 ? t('modelSharing.shares.modelsOne') : t('modelSharing.shares.models', { count: models.length })} />
        <Chip icon={WalletIcon} text={t(share.period === 'none' ? 'modelSharing.budget.each' : 'modelSharing.shares.eachDay', { amount: money(dailyAllowance, locale) })} title={t('modelSharing.shares.eachDayHint')} />
        {spent.used >= totalLimit * LIMIT_NEAR ? (
          <Chip
            icon={GaugeIcon}
            text={t('modelSharing.shares.totalUsed', limit)}
            title={t('modelSharing.limits.totalUsed', { ...limit, date: day(spent.since, now, locale) })}
          />
        ) : null}
        {sharingEnds > 0 && sharingEnds - now < END_NEAR_SECONDS && !ended ? <Chip icon={CalendarClockIcon} text={t('modelSharing.shares.ends', { date: day(sharingEnds, now, locale) })} /> : null}
        {used > 0 || share.total > 0 ? (
          <b className="ms-auto font-semibold text-foreground tabular-nums" data-testid={`model-sharing-link-total-${id}`}>
            {t('modelSharing.people.total', { amount: money(share.total, locale) })}
          </b>
        ) : null}
      </div>
      {fullSaid ? (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2 text-sm text-warning" data-testid={`model-sharing-full-${id}`}>
          {t('modelSharing.shares.linkFull')}
          <Button variant="outline" size="xs" onClick={onRaise} data-testid={`model-sharing-raise-${id}`}>
            {t('modelSharing.shares.raise')}
          </Button>
        </div>
      ) : null}
      {relinkedBy !== null ? (
        <div role="status" className="px-3.5 py-2 text-sm text-warning" data-testid={`model-sharing-relinked-${id}`}>
          {t('modelSharing.remove.linkChanged', { link: label, name: relinkedBy })}
        </div>
      ) : null}
    </div>
  )
}

/** The total limit and the end are said once they come near; until then they are in the dialog that changes the link. */
const LIMIT_NEAR = 0.8
const END_NEAR_SECONDS = 7 * 86_400

const Chip = ({ icon: Icon, text, title }: { icon: LucideIcon; text: string; title?: string }) => (
  <span className="inline-flex items-center gap-[5px]" title={title}>
    <Icon aria-hidden className="size-[13px]" />
    {text}
  </span>
)
