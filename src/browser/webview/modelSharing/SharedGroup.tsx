/**
 * Contract: the list of what this person shares (F-47). Each share has its
 * link, how it runs, and the people who joined it, with what each one used
 * today and what can be done about each.
 */
import { CalendarClockIcon, EllipsisIcon, PauseIcon, PlayIcon } from 'lucide-react'
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'
import { useState, type ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { PEOPLE_LIMIT_MAX, SHARES_MAX } from '../../modelShare/sharer/limits'
import type { PersonStanding, PersonView, SharerView, ShareView } from '../../modelShare/sharer/sharerView'
import { systemText } from '../../modelShare/thisComputer'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'
import { SettingsCard, SettingsSection } from '../settings/SettingsSubpageLayout'
import { CopyButton, CopyNote, copyOut, messageOf, useCopyResult } from './copying'
import { NewInviteDialog, type InviteLinkAnswer } from './InviteLink'
import { ActFailure, Fold, UseBar } from './parts'
import { DeleteShareDialog, RenameDialog, StopDialog } from './PersonDialogs'
import { ShareDialog } from './ShareDialog'
import { ago, day, dayOrClock, listed, money, regionName } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

type Over = Extract<PersonStanding, 'expired' | 'revoked' | 'declined' | 'left'>
const OVER: Record<Over, MessageKey> = {
  expired: 'modelSharing.people.statusEnded',
  revoked: 'modelSharing.people.statusStopped',
  declined: 'modelSharing.people.statusDeclined',
  left: 'modelSharing.people.statusLeft',
}
const isOver = (person: PersonView): person is PersonView & { standing: Over } => person.standing in OVER

/** The share whose dialog is open: `new`, or the id of the one that is changed. */
export type OpenShare = 'new' | { id: string; extend?: boolean } | null

type Asking =
  | { kind: 'again' | 'rename' | 'stop'; person: PersonView }
  | { kind: 'delete'; share: ShareView }

type MenuAction = {
  id: string
  label: string
  run: () => void
  /** Why it cannot be done now. */
  blocked?: string | null
  danger?: boolean
}

type ShareRun = { state: 'off' | 'ended' | 'paused' | 'limit' | 'unavailable' | 'using' | 'sharing'; text: string }

/** How a share runs now, what stops it first. */
function runOf(share: ShareView, on: boolean, using: boolean, now: number, locale: string, t: TranslateFn): ShareRun {
  if (share.ended) return { state: 'ended', text: t('modelSharing.people.statusEnded', { date: day(share.sharingEnds, now, locale) }) }
  if (share.paused) return { state: 'paused', text: t('modelSharing.people.statusPaused') }
  if (share.limitReached) return { state: 'limit', text: t('modelSharing.shares.statusLimit') }
  if (!on) return { state: 'off', text: t('modelSharing.shares.statusOff') }
  if (share.usable === 0) return { state: 'unavailable', text: t('modelSharing.shares.statusUnavailable') }
  return using
    ? { state: 'using', text: t('modelSharing.people.statusActive') }
    : { state: 'sharing', text: t('modelSharing.shares.statusSharing') }
}

const RUN_DOTS: Record<ShareRun['state'], string> = {
  off: 'bg-muted-foreground/50', ended: 'bg-muted-foreground/50', paused: 'bg-muted-foreground/50',
  limit: 'bg-warning', unavailable: 'bg-warning', using: 'bg-success', sharing: 'bg-success',
}

export function SharedGroup({
  sharing,
  on,
  conn,
  now,
  openShare,
  setOpenShare,
  onOpenModels,
}: {
  sharing: SharerView
  on: boolean
  conn: ModelSharingConnection
  now: number
  openShare: OpenShare
  setOpenShare: (open: OpenShare) => void
  onOpenModels: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const { act, failed } = useSharingAct(conn, true)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [result, copy] = useCopyResult()
  /** The full shares whose link was copied here: they say that it lets nobody new in. */
  const [copiedFull, setCopiedFull] = useState<ReadonlySet<string>>(new Set())
  const { roster, shares } = sharing

  const noRoom = shares.length >= SHARES_MAX ? t('modelSharing.shares.atMax', { max: SHARES_MAX }) : null
  const edited = openShare !== null && openShare !== 'new' ? shares.find(share => share.id === openShare.id) : undefined
  const close = (): void => setAsking(null)

  /** `place` says what came of it. */
  const copyInvite = (place: string, id: string, asMessage = false): Promise<boolean> =>
    copy(place, async () => {
      const answer = await act<InviteLinkAnswer>('inviteLink', { id })
      return answer !== null && copyOut(conn, asMessage ? messageOf(answer.link, sharing.sharerName, t) : answer.link)
    })
  const resultAt = (place: string): boolean | null => (result?.of === place ? result.ok : null)
  const copyShare = async ({ id, link }: ShareView, asMessage = false): Promise<void> => {
    const ok = await copyInvite(asMessage ? `menu-${id}` : id, id, asMessage)
    if (ok && link === 'full') setCopiedFull(full => new Set(full).add(id))
  }

  const actionsOf = (person: PersonView, share: ShareView): MenuAction[] => {
    const { id, name, standing, paused, invite } = person
    const again: MenuAction = {
      id: 'again',
      label: t('modelSharing.people.newInvite'),
      run: () => setAsking({ kind: 'again', person }),
      // Someone who counts already takes no second place.
      blocked: share.ended ? t('modelSharing.shares.endedFirst')
        : share.people >= PEOPLE_LIMIT_MAX && isOver(person)
          ? t('modelSharing.people.inviteAtMax', { max: PEOPLE_LIMIT_MAX })
          : null,
    }
    if (isOver(person)) {
      return [again, { id: 'remove', label: t('modelSharing.people.removeFromList'), run: () => void act('hidePerson', { id }) }]
    }
    // Someone who had ended and has a new invite waiting has nothing to pause yet.
    const pausable = standing !== 'lapsed' && person.endedAt === 0
    return [
      ...(pausable
        ? [{
            id: 'pause',
            label: t(paused ? 'modelSharing.people.resume' : 'modelSharing.people.pause'),
            run: () => void act('pausePerson', { id, paused: !paused }),
          }]
        : []),
      { id: 'rename', label: t('modelSharing.people.rename'), run: () => setAsking({ kind: 'rename', person }) },
      ...(invite ? [{ id: 'copy', label: t('modelSharing.people.copyInvite'), run: () => void copyInvite(id, invite.id) }] : []),
      again,
      { id: 'stop', label: t('modelSharing.people.stop', { name }), danger: true, run: () => setAsking({ kind: 'stop', person }) },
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
    return (
      <div key={id} data-testid={`model-sharing-share-${id}`}>
        <SettingsCard>
          <ShareRow
            share={share}
            run={runOf(share, on, current.some(person => person.using), now, locale, t)}
            now={now}
            copied={resultAt(id)}
            note={<CopyNote ok={resultAt(`menu-${id}`)} />}
            fullSaid={share.link === 'full' && copiedFull.has(id)}
            onCopy={() => void copyShare(share)}
            onExtend={() => setOpenShare({ id, extend: true })}
            onRaise={() => setOpenShare({ id })}
            onPause={() => void act('pauseShare', { id, paused: !paused })}
            menu={
              <RowMenu
                label={t('modelSharing.people.actionsAria', { name: label })}
                testId={`model-sharing-menu-${id}`}
                actions={[
                  ...(share.ended ? [] : [{ id: 'message', label: t('modelSharing.invite.copyMessage'), run: () => void copyShare(share, true) }]),
                  { id: 'edit', label: t('modelSharing.shares.edit'), run: () => setOpenShare({ id }) },
                  {
                    id: 'restart',
                    label: t('modelSharing.shares.restart'),
                    run: () => void act('restartShare', { id }),
                    blocked: share.spent.used === 0 ? t('modelSharing.shares.nothingUsed') : null,
                  },
                  { id: 'delete', label: t('modelSharing.shares.delete'), danger: true, run: () => setAsking({ kind: 'delete', share }) },
                ]}
              />
            }
          />
          {current.map(person => (
            <PersonRow
              key={person.id}
              person={person}
              now={now}
              note={<CopyNote ok={resultAt(person.id)} />}
              onAnswer={allow => void act('answerPerson', { id: person.id, allow })}
              menu={menuOf(person, share)}
            />
          ))}
          {over.length > 0 ? (
            <Fold title={t('modelSharing.people.ended', { count: over.length })} testId={`model-sharing-ended-${id}`} className="px-4 py-1.5 ps-7">
              <div className="-ms-7 -me-4 divide-y divide-border/60 text-muted-foreground">
                {over.map(person => (
                  <Row
                    key={person.id}
                    testId={`model-sharing-person-${person.id}`}
                    name={person.name}
                    status={t(OVER[person.standing], {
                      date: day(person.standing === 'expired' ? share.sharingEnds : person.endedAt, now, locale),
                    })}
                    end={menuOf(person, share)}
                  />
                ))}
              </div>
            </Fold>
          ) : null}
        </SettingsCard>
      </div>
    )
  }

  return (
    <SettingsSection
      title={t('modelSharing.shares.title')}
      description={noRoom ? <span id="model-sharing-invite-blocked">{noRoom}</span> : t('modelSharing.shares.description')}
      actions={
        <Button
          size="sm"
          disabled={noRoom !== null}
          aria-describedby={noRoom ? 'model-sharing-invite-blocked' : undefined}
          onClick={() => setOpenShare('new')}
          data-testid="model-sharing-invite"
        >
          {t('modelSharing.shares.create')}
        </Button>
      }
      className="mt-0"
      testId="model-sharing-shares"
    >
      <ActFailure failed={failed} />
      {shares.length > 0 ? (
        <div className="flex flex-col gap-3">{shares.map(shareCard)}</div>
      ) : (
        <p className="rounded-xl border border-border/70 bg-card px-4 py-3.5 text-muted-foreground text-sm">
          {t('modelSharing.shares.empty')}
        </p>
      )}
      {openShare === 'new' || edited ? (
        <ShareDialog
          key={edited?.id ?? 'new'}
          share={edited ?? null}
          extend={openShare !== 'new' && openShare?.extend === true}
          sharing={sharing}
          conn={conn}
          now={now}
          onOpenModels={onOpenModels}
          onClose={() => setOpenShare(null)}
        />
      ) : null}
      {asking?.kind === 'again' ? (
        <NewInviteDialog person={asking.person} sharing={sharing} conn={conn} now={now} onClose={close} />
      ) : null}
      {asking?.kind === 'rename' ? <RenameDialog person={asking.person} sharing={sharing} conn={conn} onClose={close} /> : null}
      {asking?.kind === 'stop' ? (
        <StopDialog person={asking.person} share={shares.find(share => share.id === asking.person.share)} conn={conn} onClose={close} />
      ) : null}
      {asking?.kind === 'delete' ? <DeleteShareDialog share={asking.share} conn={conn} onClose={close} /> : null}
    </SettingsSection>
  )
}

function ShareRow({
  share,
  run,
  now,
  copied,
  note,
  fullSaid,
  onCopy,
  onExtend,
  onRaise,
  onPause,
  menu,
}: {
  share: ShareView
  run: ShareRun
  now: number
  /** What came of the last press of the copy button, for a moment. */
  copied: boolean | null
  note: ReactNode
  fullSaid: boolean
  onCopy: () => void
  onExtend: () => void
  onRaise: () => void
  onPause: () => void
  menu: ReactNode
}) {
  const t = useT()
  const locale = useLocale()
  const { id, label, places, used, models, dailyAllowance, totalLimit, spent, sharingEnds, paused, ended } = share
  const about = [
    t('modelSharing.shares.joined', { used, total: places }),
    models.length === 1 ? t('modelSharing.shares.modelsOne') : t('modelSharing.shares.models', { count: models.length }),
    t('modelSharing.shares.eachDay', { amount: money(dailyAllowance, locale) }),
    ...(sharingEnds > 0 && !ended ? [t('modelSharing.shares.ends', { date: day(sharingEnds, now, locale) })] : []),
  ].join(' · ')
  const total = { used: money(spent.used, locale), limit: money(totalLimit, locale) }
  return (
    <div className="flex flex-col gap-2 px-4 py-3.5" data-testid={`model-sharing-row-${id}`} data-run={run.state}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm">
          <h3 className="min-w-0 break-words font-medium">{label}</h3>
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span aria-hidden className={cn('size-2 shrink-0 rounded-full', RUN_DOTS[run.state])} />
            {run.text}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {note}
          {ended ? (
            <Button variant="outline" size="sm" onClick={onExtend} data-testid={`model-sharing-extend-${id}`}>
              <CalendarClockIcon className="size-4" />
              {t('modelSharing.shares.extend')}
            </Button>
          ) : (
            <CopyButton
              label={t('modelSharing.invite.copyLink')}
              result={copied}
              aria-label={copied === null ? t('modelSharing.shares.copyAria', { name: label }) : undefined}
              onClick={onCopy}
              data-testid={`model-sharing-copy-${id}`}
            />
          )}
          <Button
            variant="outline"
            size="sm"
            aria-label={t(paused ? 'modelSharing.shares.resumeAria' : 'modelSharing.shares.pauseAria', { name: label })}
            onClick={onPause}
            data-testid={`model-sharing-pause-${id}`}
          >
            {paused ? <PlayIcon className="size-4" /> : <PauseIcon className="size-4" />}
            {t(paused ? 'modelSharing.people.resume' : 'modelSharing.people.pause')}
          </Button>
          {menu}
        </div>
      </div>
      <UseBar
        used={spent.used}
        limit={totalLimit}
        text={spent.since === 0
          ? t('modelSharing.shares.totalUsed', total)
          : t('modelSharing.limits.totalUsed', { ...total, date: day(spent.since, now, locale) })}
      />
      <p className="text-muted-foreground text-xs">{about}</p>
      {fullSaid ? (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-sm text-warning" data-testid={`model-sharing-full-${id}`}>
          {t('modelSharing.shares.linkFull')}
          <Button variant="outline" size="xs" onClick={onRaise} data-testid={`model-sharing-raise-${id}`}>
            {t('modelSharing.shares.raise')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function PersonRow({
  person,
  now,
  note,
  menu,
  onAnswer,
}: {
  person: PersonView
  now: number
  note: ReactNode
  menu: ReactNode
  onAnswer: (allow: boolean) => void
}) {
  const t = useT()
  const locale = useLocale()
  const { id, name, standing, usedToday, dailyAllowance } = person
  const testId = `model-sharing-person-${id}`
  /** What they said about themselves: another name than the one on the list, and their computer. */
  const about = [
    ...(person.ownName !== null ? [t('modelSharing.people.callsThemselves', { name: person.ownName })] : []),
    ...(person.info.system ? [systemText(person.info.system)] : []),
    ...(person.info.country ? [regionName(person.info.country, locale)] : []),
    ...(person.info.ip ? [person.info.ip] : []),
    ...(person.billLost ? [t('modelSharing.people.billLost')] : []),
    ...(person.infoTakenBack ? [t('modelSharing.people.infoDeleted')] : []),
    ...(person.sameComputer.length > 0
      ? [t('modelSharing.people.sameComputer', { names: listed(person.sameComputer, t) })]
      : []),
  ].join(' · ')
  const joined = (key: MessageKey, at: number): string => t(key, { when: dayOrClock(at, now, locale) })

  if (standing === 'awaiting') {
    return (
      <Row
        testId={testId}
        awaiting
        name={name}
        status={t('modelSharing.people.statusWaiting')}
        detail={[joined('modelSharing.people.asked', person.joinedAt), ...(person.nameTyped ? [t('modelSharing.people.nameTypedHint')] : [])].join(' · ')}
        about={about}
        end={
          <div className="flex shrink-0 gap-2">
            <Button
              variant="outline"
              size="sm"
              aria-label={t('modelSharing.people.declineAria', { name })}
              onClick={() => onAnswer(false)}
              data-testid={`model-sharing-decline-${id}`}
            >
              {t('modelSharing.people.decline')}
            </Button>
            <Button
              size="sm"
              aria-label={t('modelSharing.people.allowAria', { name })}
              onClick={() => onAnswer(true)}
              data-testid={`model-sharing-allow-${id}`}
            >
              {t('modelSharing.people.allow')}
            </Button>
          </div>
        }
      />
    )
  }
  if (standing === 'invited' || standing === 'lapsed') {
    return (
      <Row
        testId={testId}
        name={name}
        paused={person.paused}
        status={t(standing === 'invited' ? 'modelSharing.people.statusNotUsed' : 'modelSharing.people.statusNotUsedInTime')}
        detail={person.invite ? t('modelSharing.people.useBy', { date: day(person.invite.useBy, now, locale) }) : null}
        note={note}
        end={menu}
      />
    )
  }
  const status = person.using
    ? t('modelSharing.people.statusActive')
    : usedToday >= dailyAllowance
      ? t('modelSharing.people.statusUsedUp')
      : person.lastUsedAt === 0
        ? null
        : now - person.lastUsedAt < 60
          ? t('modelSharing.people.lastUsedNow')
          : t('modelSharing.people.lastUsed', { when: ago(person.lastUsedAt, now, locale) })
  const detail = joined('modelSharing.people.joined', person.joinedAt)
  return (
    <Row
      testId={testId}
      name={name}
      paused={person.paused}
      isNew={person.isNew}
      using={person.using}
      status={status}
      detail={detail}
      about={about}
      note={note}
      way={person.way && t(person.way === 'direct' ? 'settings.models.shared.wayDirect' : 'settings.models.shared.wayRelay')}
      end={menu}
      use={
        <UseBar
          stacked
          used={usedToday}
          limit={dailyAllowance}
          text={t('modelSharing.people.usedToday', { used: money(usedToday, locale), limit: money(dailyAllowance, locale) })}
          title={t('modelSharing.people.usedIncludesCancelled')}
        />
      }
    />
  )
}

/** One line of the list: the name and how it stands, what was used, and the invite. */
function Row({
  testId,
  name,
  status,
  detail,
  about = '',
  way = null,
  end,
  use = null,
  note = null,
  paused = false,
  isNew = false,
  using = false,
  awaiting = false,
}: {
  testId: string
  name: string
  status: string | null
  detail?: string | null
  about?: string
  /** How their computer is connected now. */
  way?: string | null
  end: ReactNode
  /** What they used of today's allowance. */
  use?: ReactNode
  /** What came of the last press, for a moment. */
  note?: ReactNode
  paused?: boolean
  isNew?: boolean
  using?: boolean
  awaiting?: boolean
}) {
  const t = useT()
  return (
    <div
      className="flex items-center gap-3 px-4 py-3 ps-8"
      data-testid={testId}
      {...(awaiting ? { 'data-awaiting': '' } : {})}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm">
            <span className="min-w-0 break-words font-medium">{name}</span>
            {paused ? <Badge variant="secondary">{t('modelSharing.people.statusPaused')}</Badge> : null}
            {isNew ? <Badge variant="secondary">{t('modelSharing.people.statusNew')}</Badge> : null}
            {status ? (
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground" title={status}>
                {using ? <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" /> : null}
                <span className="truncate">{status}</span>
              </span>
            ) : null}
          </div>
          {detail || about || way ? (
            <p className="text-muted-foreground text-xs">
              {detail}
              {detail && about ? ' · ' : null}
              {about ? <span data-testid={`${testId}-about`}>{about}</span> : null}
              {way ? <> · <span data-testid={`${testId}-way`}>{way}</span></> : null}
            </p>
          ) : null}
        </div>
        {use ? <div className="w-44 shrink-0">{use}</div> : null}
      </div>
      {note}
      {end}
    </div>
  )
}

const ITEM_CLASS =
  'flex cursor-default select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-highlight data-[disabled]:opacity-50'

function RowMenu({ label, testId, actions }: { label: string; testId: string; actions: readonly MenuAction[] }) {
  return (
    <DropdownMenuPrimitive.Root>
      <DropdownMenuPrimitive.Trigger asChild>
        <Button variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground hover:text-foreground" aria-label={label} data-testid={testId}>
          <EllipsisIcon className="size-4" />
        </Button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-[12rem] overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {actions.map(({ id, label: text, run, blocked, danger }) => (
            <div key={id}>
              {danger && actions.length > 1 ? <DropdownMenuPrimitive.Separator className="my-1 h-px bg-border" /> : null}
              <DropdownMenuPrimitive.Item
                className={cn(ITEM_CLASS, danger && 'text-destructive data-[highlighted]:bg-destructive/10')}
                disabled={!!blocked}
                title={blocked ?? undefined}
                aria-description={blocked ?? undefined}
                onSelect={run}
                data-testid={`${testId}-${id}`}
              >
                {text}
              </DropdownMenuPrimitive.Item>
            </div>
          ))}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  )
}
