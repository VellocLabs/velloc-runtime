/**
 * Contract: who this person shares with, what each one used today, and what
 * can be done about each (F-47). An invite for one person that nobody used
 * stands on the list as that person; one with several places heads the people
 * who came by it.
 */
import { EllipsisIcon } from 'lucide-react'
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'
import { useState, type ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { writeClipboard } from '@/utils/clipboard'

import type { InviteView, PersonStanding, PersonView, SharerView } from '../../modelShare/sharer/sharerView'
import { systemText } from '../../modelShare/thisComputer'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { SettingsCard, SettingsSection } from '../settings/SettingsSubpageLayout'
import { CreateInviteDialog, NewInviteDialog, shareTextOf, type InviteLinkAnswer, type Reinvited } from './InviteDialogs'
import { ActFailure, Fold, roomProblem, UseBar } from './parts'
import { CancelPlacesDialog, EditDialog, RenameDialog, StopDialog, type Edited } from './PersonDialogs'
import { ago, day, dayOrClock, money } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

const DAY_SECONDS = 86_400
/** An end date is on the row once it is this near. */
const ENDS_SOON_DAYS = 7

type Over = Extract<PersonStanding, 'expired' | 'revoked' | 'declined' | 'left'>
const OVER: Record<Over, MessageKey> = {
  expired: 'modelSharing.people.statusEnded',
  revoked: 'modelSharing.people.statusStopped',
  declined: 'modelSharing.people.statusDeclined',
  left: 'modelSharing.people.statusLeft',
}
const isOver = (person: PersonView): person is PersonView & { standing: Over } => person.standing in OVER

/** The dialog that is open, and who it is about. */
type Asking =
  | { kind: 'invite' }
  | { kind: 'again'; target: Reinvited }
  | { kind: 'edit'; target: Edited }
  | { kind: 'rename'; target: Edited & { nameTyped: boolean } }
  | { kind: 'stop'; target: Edited }
  | { kind: 'places'; invite: InviteView }

type MenuAction = {
  id: string
  label: string
  run: () => void
  /** Why it cannot be done now. */
  blocked?: string | null
  danger?: boolean
}

export function PeopleGroup({ sharing, conn, now }: { sharing: SharerView; conn: ModelSharingConnection; now: number }) {
  const t = useT()
  const locale = useLocale()
  const { act, failed } = useSharingAct(conn, true)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [copied, setCopied] = useState<{ id: string; ok: boolean } | null>(null)
  const { rules, people, roster, invites } = sharing

  const full = people.count >= rules.peopleLimit
  const noRoom = full ? roomProblem(sharing, t) : null
  const blocked = sharing.models === 0 ? t('modelSharing.people.inviteNeedsModels') : noRoom
  const close = (): void => setAsking(null)

  const copyLink = async (id: string, inviteId: string): Promise<void> => {
    const answer = await act<InviteLinkAnswer>('inviteLink', { inviteId })
    if (!answer) return
    setCopied({ id, ok: await writeClipboard(shareTextOf(answer.link, rules.sharerName, t)) })
    setTimeout(() => setCopied(null), 2000)
  }
  const copyAction = (id: string, inviteId: string): MenuAction => ({
    id: 'copy', label: t('modelSharing.people.copyInvite'), run: () => void copyLink(id, inviteId),
  })

  const actionsOf = (person: PersonView): MenuAction[] => {
    const { id, name, sharingEnds, tier, dailyAllowance, standing } = person
    const edited = { of: 'person', id, name, sharingEnds, tier, dailyAllowance } as const
    const again: MenuAction = {
      id: 'again',
      label: t('modelSharing.people.newInvite'),
      run: () => setAsking({
        kind: 'again',
        target: {
          action: 'inviteAgain', id, name, sharingEnds,
          stops: standing === 'active' ? 'computer' : standing === 'invited' ? 'invite' : null,
        },
      }),
      // Someone who counts already takes no second place.
      blocked: isOver(person) || standing === 'lapsed' ? noRoom : null,
    }
    const edit: MenuAction = {
      id: 'edit',
      label: t('modelSharing.people.edit'),
      run: () => setAsking({ kind: 'edit', target: edited }),
      blocked: standing === 'expired' ? noRoom : null,
    }
    if (isOver(person)) {
      return [
        ...(standing === 'expired' ? [edit] : []),
        again,
        { id: 'remove', label: t('modelSharing.people.removeFromList'), run: () => void act('hidePerson', { id }) },
      ]
    }
    const cameByGroup = person.group !== null
    // Someone who had ended and has a new invite waiting has nothing to pause yet.
    const pausable = standing !== 'lapsed' && person.endedAt === 0
    return [
      ...(pausable
        ? [{
            id: 'pause',
            label: t(person.paused ? 'modelSharing.people.resume' : 'modelSharing.people.pause'),
            run: () => void act('pausePerson', { id, paused: !person.paused }),
          }]
        : []),
      ...(standing === 'lapsed' ? [] : [edit]),
      ...(cameByGroup
        ? [{
            id: 'rename',
            label: t('modelSharing.people.rename'),
            run: () => setAsking({ kind: 'rename', target: { ...edited, nameTyped: person.nameTyped } }),
          }]
        : []),
      ...(person.invite ? [copyAction(id, person.invite.id)] : []),
      again,
      { id: 'stop', label: t('modelSharing.people.stop', { name }), danger: true, run: () => setAsking({ kind: 'stop', target: edited }) },
    ]
  }

  const actionsOfInvite = (invite: InviteView): MenuAction[] => {
    const { id, label, sharingEnds, tier, dailyAllowance, open } = invite
    const edited = { of: 'invite', id, name: label, sharingEnds, tier, dailyAllowance } as const
    if (invite.places > 1) {
      return [
        ...(open ? [copyAction(id, id)] : []),
        {
          id: 'rename',
          label: t('modelSharing.people.rename'),
          run: () => setAsking({ kind: 'rename', target: { ...edited, nameTyped: false } }),
        },
        ...(open
          ? [{ id: 'places', label: t('modelSharing.people.cancelPlaces'), danger: true, run: () => setAsking({ kind: 'places', invite }) }]
          : []),
      ]
    }
    return [
      ...(open
        ? [
            { id: 'edit', label: t('modelSharing.people.edit'), run: () => setAsking({ kind: 'edit', target: edited }) },
            copyAction(id, id),
          ]
        : []),
      {
        id: 'again',
        label: t('modelSharing.people.newInvite'),
        run: () => setAsking({
          kind: 'again',
          target: { action: 'renewInvite', id, name: label, sharingEnds, stops: open ? 'invite' : null },
        }),
        blocked: open ? null : noRoom,
      },
      { id: 'stop', label: t('modelSharing.people.stop', { name: label }), danger: true, run: () => setAsking({ kind: 'stop', target: edited }) },
    ]
  }

  const useBy = (at: number): string => t('modelSharing.people.useBy', { date: day(at, now, locale) })
  const note = (id: string): string | null =>
    copied?.id === id ? t(copied.ok ? 'modelSharing.invite.copied' : 'modelSharing.invite.copyFailed') : null

  const personRow = (person: PersonView, indented = false): ReactNode => (
    <PersonRow
      key={person.id}
      person={person}
      now={now}
      indented={indented}
      note={note(person.id)}
      onAnswer={allow => void act('answerPerson', { id: person.id, allow })}
      menu={<RowMenu label={t('modelSharing.people.actionsAria', { name: person.name })} testId={`model-sharing-menu-${person.id}`} actions={actionsOf(person)} />}
    />
  )
  const inviteRow = (invite: InviteView): ReactNode => (
    <Row
      key={invite.id}
      testId={`model-sharing-invite-${invite.id}`}
      name={invite.label}
      status={t(invite.open ? 'modelSharing.people.statusNotUsed' : 'modelSharing.people.statusNotUsedInTime')}
      detail={invite.open ? useBy(invite.useBy) : null}
      note={note(invite.id)}
      end={
        <RowMenu
          label={t('modelSharing.people.actionsAria', { name: invite.label })}
          testId={`model-sharing-menu-${invite.id}`}
          actions={actionsOfInvite(invite)}
        />
      }
    />
  )

  const current = roster.filter(person => !isOver(person))
  const ended = roster.filter(isOver)
  const groups = invites.filter(invite => invite.places > 1)
  const grouped = new Set(groups.map(group => group.id))
  const alone = current.filter(person => person.group === null || !grouped.has(person.group))

  const groupRow = (invite: InviteView): ReactNode => {
    const members = current.filter(person => person.group === invite.id)
    const joined = members.length === 1
      ? t('modelSharing.people.groupJoinedOne')
      : t('modelSharing.people.groupJoined', { count: members.length })
    const places = t('modelSharing.people.groupPlaces', { used: invite.used, total: invite.places })
    return (
      <div key={invite.id} className="divide-y divide-border/60" data-testid={`model-sharing-group-${invite.id}`}>
        <Row
          testId={`model-sharing-invite-${invite.id}`}
          name={invite.label}
          status={invite.open ? `${places} · ${useBy(invite.useBy)}` : joined}
          note={note(invite.id)}
          end={
            <RowMenu
              label={t('modelSharing.people.groupActionsAria', { label: invite.label })}
              testId={`model-sharing-menu-${invite.id}`}
              actions={actionsOfInvite(invite)}
            />
          }
        />
        {members.map(person => personRow(person, true))}
      </div>
    )
  }

  const unused = people.unusedPlaces
  const counted = unused === 0
    ? undefined
    : unused === 1 ? t('modelSharing.people.countReservedOne') : t('modelSharing.people.countReserved', { count: unused })
  const listed = current.length > 0 || invites.length > 0
  return (
    <SettingsSection
      title={t('modelSharing.people.title')}
      description={t('modelSharing.people.description')}
      actions={
        <>
          {people.count > 0 ? (
            <span className="text-muted-foreground text-xs" title={counted} data-testid="model-sharing-people-count">
              {rules.peopleLimit === 1
                ? t('modelSharing.people.countOne', { count: people.count })
                : t('modelSharing.people.count', { count: people.count, limit: rules.peopleLimit })}
              {counted ? <span className="sr-only"> {counted}</span> : null}
            </span>
          ) : null}
          <Button
            size="sm"
            disabled={blocked !== null}
            aria-describedby={blocked ? 'model-sharing-invite-blocked' : undefined}
            onClick={() => setAsking({ kind: 'invite' })}
            data-testid="model-sharing-invite"
          >
            {t('modelSharing.people.invite')}
          </Button>
        </>
      }
      className="mt-0"
      testId="model-sharing-people"
    >
      {blocked ? (
        <p id="model-sharing-invite-blocked" className="text-muted-foreground text-xs">
          {blocked}
        </p>
      ) : null}
      <ActFailure failed={failed} sharing={sharing} />
      {listed ? (
        <SettingsCard>
          {alone.map(person => personRow(person))}
          {invites.filter(invite => invite.places === 1).map(inviteRow)}
          {groups.map(groupRow)}
        </SettingsCard>
      ) : (
        <p className="rounded-xl border border-border/70 bg-card px-4 py-3.5 text-muted-foreground text-sm">
          {t('modelSharing.people.empty')}
        </p>
      )}
      {ended.length > 0 ? (
        <Fold title={t('modelSharing.people.ended', { count: ended.length })} testId="model-sharing-ended">
          <SettingsCard className="text-muted-foreground">
            {ended.map(person => (
              <Row
                key={person.id}
                testId={`model-sharing-person-${person.id}`}
                name={person.name}
                status={t(OVER[person.standing], {
                  date: day(person.standing === 'expired' ? person.sharingEnds : person.endedAt, now, locale),
                })}
                end={
                  <RowMenu
                    label={t('modelSharing.people.actionsAria', { name: person.name })}
                    testId={`model-sharing-menu-${person.id}`}
                    actions={actionsOf(person)}
                  />
                }
              />
            ))}
          </SettingsCard>
        </Fold>
      ) : null}
      {asking?.kind === 'invite' ? <CreateInviteDialog sharing={sharing} conn={conn} now={now} onClose={close} /> : null}
      {asking?.kind === 'again' ? (
        <NewInviteDialog target={asking.target} sharing={sharing} conn={conn} now={now} onClose={close} />
      ) : null}
      {asking?.kind === 'edit' ? (
        <EditDialog target={asking.target} sharing={sharing} conn={conn} now={now} onClose={close} />
      ) : null}
      {asking?.kind === 'rename' ? <RenameDialog target={asking.target} sharing={sharing} conn={conn} onClose={close} /> : null}
      {asking?.kind === 'stop' ? <StopDialog target={asking.target} sharing={sharing} conn={conn} onClose={close} /> : null}
      {asking?.kind === 'places' ? (
        <CancelPlacesDialog invite={asking.invite} sharing={sharing} conn={conn} onClose={close} />
      ) : null}
    </SettingsSection>
  )
}

function PersonRow({
  person,
  now,
  indented,
  note,
  menu,
  onAnswer,
}: {
  person: PersonView
  now: number
  indented: boolean
  note: string | null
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
    ...(person.system ? [systemText(person.system)] : []),
  ].join(' · ')
  const joined = (key: MessageKey, at: number): string => t(key, { when: dayOrClock(at, now, locale) })

  if (standing === 'awaiting') {
    return (
      <Row
        testId={testId}
        awaiting
        name={name}
        status={t('modelSharing.people.statusWaiting')}
        indented={indented}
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
        indented={indented}
        note={note}
        end={menu}
      />
    )
  }
  const status = person.using
    ? t('modelSharing.people.statusActive')
    : usedToday >= dailyAllowance
      ? t('modelSharing.people.statusUsedUp')
      : person.lastUsedAt > 0 ? t('modelSharing.people.lastUsed', { when: ago(person.lastUsedAt, now, locale) }) : null
  const days = person.sharingEnds > 0 ? Math.ceil((person.sharingEnds - now) / DAY_SECONDS) : Infinity
  const detail = [
    person.group !== null
      ? joined('modelSharing.people.joined', person.joinedAt)
      : joined('modelSharing.people.inviteUsed', person.redeemedAt || person.joinedAt),
    ...(days <= 1 ? [t('modelSharing.people.endsTomorrow')] : days <= ENDS_SOON_DAYS ? [t('modelSharing.people.endsInDays', { count: days })] : []),
  ].join(' · ')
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
      indented={indented}
      note={note}
      end={menu}
    >
      <UseBar
        used={usedToday}
        limit={dailyAllowance}
        text={t('modelSharing.people.usedToday', { used: money(usedToday, locale), limit: money(dailyAllowance, locale) })}
        title={t('modelSharing.people.usedIncludesCancelled')}
      />
    </Row>
  )
}

/** One line of the list: the name and how it stands, what was used, and the invite. */
function Row({
  testId,
  name,
  status,
  detail,
  about = '',
  end,
  children,
  note = null,
  paused = false,
  isNew = false,
  using = false,
  awaiting = false,
  indented = false,
}: {
  testId: string
  name: string
  status: string | null
  detail?: string | null
  about?: string
  end: ReactNode
  children?: ReactNode
  /** What came of the last press, for a moment. */
  note?: string | null
  paused?: boolean
  isNew?: boolean
  using?: boolean
  awaiting?: boolean
  indented?: boolean
}) {
  const t = useT()
  return (
    <div
      className={cn('flex items-start gap-3 px-4 py-3', indented && 'ps-8')}
      data-testid={testId}
      {...(awaiting ? { 'data-awaiting': '' } : {})}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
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
        {children}
        {detail ? <p className="text-muted-foreground text-xs">{detail}</p> : null}
        {about ? <p className="text-muted-foreground text-xs" data-testid={`${testId}-about`}>{about}</p> : null}
      </div>
      <span role="status" className="self-center text-muted-foreground text-xs">
        {note}
      </span>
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
