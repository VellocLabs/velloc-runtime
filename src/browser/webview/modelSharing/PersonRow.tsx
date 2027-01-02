/**
 * Contract: one person of an invite link (F-47), in three groups: who it is and
 * on what computer, what they used, and when. Their total opens their days below.
 */
import { useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { getProductName } from '../../../branding/productName'

import type { PersonStanding, PersonView, ShareView } from '../../modelShare/sharer/sharerView'
import { shortOsText } from '../../modelShare/thisComputer'
import { UNKNOWN_COUNTRY } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'
import { speedText } from '../speedText'
import { Meter } from './parts'
import { ago, day, dayAndClock, listed, money, regionName } from './sharingFormat'
import { UsageDetails } from './UsageDetails'
import type { ModelSharingConnection } from './useModelSharing'
import { WayMark } from './WayMark'

type Over = Extract<PersonStanding, 'expired' | 'revoked' | 'left'>
const OVER: Record<Over, MessageKey> = {
  expired: 'modelSharing.people.statusEnded',
  revoked: 'modelSharing.people.statusStopped',
  left: 'modelSharing.people.statusLeft',
}
/** Not signed in, and with the link's allowance, of which they get half. */
export const isHalved = (person: PersonView): boolean => person.user === null && person.ownAllowance === null && !isOver(person)
export const isOver = <T extends Pick<PersonView, 'standing'>>(one: T): one is T & { standing: Over } => one.standing in OVER
/** Why and since when a person or a computer is over. */
export const overText = ({ standing, endedAt }: Pick<PersonView, 'endedAt'> & { standing: Over }, share: ShareView, now: number, locale: string, t: TranslateFn): string =>
  t(OVER[standing], { date: day(standing === 'expired' ? share.sharingEnds : endedAt, now, locale) })

const TAGS = {
  good: 'bg-[color-mix(in_oklab,var(--success)_20%,var(--background))] text-success',
  quiet: 'bg-muted text-muted-foreground',
  warning: 'bg-[color-mix(in_oklab,var(--warning)_18%,var(--background))] text-warning',
  stopped: 'bg-[color-mix(in_oklab,var(--destructive)_16%,var(--background))] text-destructive',
}

/** What they used of what they have: today's, or all of it with a budget. */
export const usedOf = ({ budget, usedToday }: Pick<PersonView, 'budget' | 'usedToday'>): number => budget?.used ?? usedToday

function tagOf(person: PersonView, share: ShareView, now: number, locale: string, t: TranslateFn): { text: string; tone: keyof typeof TAGS } {
  const { standing } = person
  if (isOver(person)) return { text: overText(person, share, now, locale, t), tone: 'quiet' }
  if (person.awaiting) return { text: t('modelSharing.approval.waiting'), tone: 'warning' }
  if (person.paused) return { text: t('modelSharing.people.statusPaused'), tone: 'stopped' }
  if (standing === 'invited') return { text: t('modelSharing.people.statusNotUsed'), tone: 'quiet' }
  if (standing === 'lapsed') return { text: t('modelSharing.people.statusNotUsedInTime'), tone: 'quiet' }
  if (person.using) return { text: t('modelSharing.people.statusActive'), tone: 'good' }
  if (usedOf(person) >= person.dailyAllowance) return { text: t(person.budget ? 'modelSharing.budget.usedUp' : 'modelSharing.people.statusUsedUp'), tone: 'warning' }
  return { text: t(person.isNew ? 'modelSharing.people.statusNew' : 'modelSharing.people.statusJoined'), tone: 'quiet' }
}

export const lastUsedText = (person: Pick<PersonView, 'using' | 'lastUsedAt'>, now: number, locale: string, t: TranslateFn): string =>
  person.using || now - person.lastUsedAt < 60 ? t('modelSharing.people.usedJustNow') : ago(person.lastUsedAt, now, locale)

/** The header and every row share these columns, so that they line up. */
const COLUMNS = '@[640px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1.15fr)_auto]'

export function PeopleHeader() {
  const t = useT()
  return (
    <div aria-hidden className={cn('hidden gap-x-5 bg-muted/40 px-3.5 py-2 ps-7 text-muted-foreground text-xs @[640px]:grid', COLUMNS)}>
      <span>{t('modelSharing.people.colPerson')}</span>
      <span>{t('modelSharing.people.colUsage')}</span>
      <span>{t('modelSharing.people.colTime')}</span>
      {/* As wide as the buttons of a row, whose words have another length in every language. */}
      <span className="invisible flex h-0 gap-1 overflow-hidden">
        <Button tabIndex={-1} variant="outline" size="sm">{t('modelSharing.people.edit')}</Button>
        <span className="size-8" />
      </span>
    </div>
  )
}

export function PersonRow({ person, share, now, conn, note, menu, onEdit, onApprove, onDecline }: {
  person: PersonView
  share: ShareView
  now: number
  conn: ModelSharingConnection
  /** What came of the last press in the menu, for a moment. */
  note: ReactNode
  menu: ReactNode
  onEdit: () => void
  /** For somebody who waits for approval. */
  onApprove: () => void
  onDecline: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const { id, name, info, computers, total, budget, dailyAllowance } = person
  const usedNow = usedOf(person)
  const testId = `model-sharing-person-${id}`
  const tag = tagOf(person, share, now, locale, t)
  const systems = computers.flatMap(one => (one.info.system ? [shortOsText(one.info.system).split(' · ')[0]!] : []))
  const about = computers.length > 1 ? (
    systems.length === computers.length
      ? t('modelSharing.people.computers', { count: computers.length, systems: listed(systems, t) })
      : t('modelSharing.people.computersOnly', { count: computers.length })
  ) : [
    ...(info.system ? [shortOsText(info.system)] : []),
    ...(info.system?.version ? [`${getProductName()} ${info.system.version}`] : []),
    ...(info.country && info.country !== UNKNOWN_COUNTRY ? [regionName(info.country, locale)] : []),
  ].join(' · ')
  /** What the sharer should know without looking for it. */
  const notice = [
    ...(person.billLost ? [t('modelSharing.people.billLost')] : []),
    ...(person.sameComputer.length > 0 ? [t('modelSharing.people.sameComputer', { names: listed(person.sameComputer, t) })] : []),
  ].join(' · ')
  const today = { used: money(usedNow, locale), limit: money(dailyAllowance, locale) }
  const extras = [
    ...(isHalved(person) ? [t('modelSharing.people.half')] : []),
    ...(person.ownAllowance !== null ? [t('modelSharing.people.ownAllowance')] : []),
    ...(person.extraToday > 0 ? [t('modelSharing.people.addedToday', { amount: money(person.extraToday, locale) })] : []),
  ]
  return (
    <div role="listitem" data-testid={testId}>
      <div className={cn('grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-0.5 px-3.5 py-[11px] ps-7', COLUMNS)}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="min-w-0 break-words font-semibold">{name}</span>
            {person.way ? <WayMark way={person.way} testId={`${testId}-way`} /> : null}
            <span className={cn('rounded-[6px] px-1.5 py-0.5 font-semibold text-[11px] leading-[15px]', TAGS[tag.tone])} data-testid={`${testId}-state`}>{tag.text}</span>
            {person.speed ? (
              <span className="text-muted-foreground text-xs tabular-nums" title={t('modelSharing.people.speedHint')} data-testid={`${testId}-speed`}>
                {speedText(t, locale, person.speed)}
              </span>
            ) : null}
            {note}
          </div>
          {about ? <div className="truncate text-muted-foreground text-xs" title={about} data-testid={`${testId}-about`}>{about}</div> : null}
          {notice ? <div className="text-warning text-xs" data-testid={`${testId}-line`}>{notice}</div> : null}
          {person.awaiting ? (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <Button size="xs" aria-label={t('modelSharing.approval.approveAria', { name })} onClick={onApprove} data-testid={`${testId}-approve`}>
                {t('modelSharing.approval.approve')}
              </Button>
              <Button variant="outline" size="xs" aria-label={t('modelSharing.approval.declineAria', { name })} onClick={onDecline} data-testid={`${testId}-decline`}>
                {t('modelSharing.approval.decline')}
              </Button>
            </div>
          ) : null}
        </div>
        <div className="col-start-1 min-w-0 @[640px]:col-start-auto">
          <div aria-hidden className="text-sm tabular-nums">{t(budget ? 'modelSharing.budget.usedShort' : 'modelSharing.people.todayShort', today)}</div>
          <Meter
            used={usedNow}
            limit={dailyAllowance}
            text={t(budget ? 'modelSharing.budget.used' : 'modelSharing.people.usedToday', today)}
            className={cn('mt-[5px] mb-1 h-1 max-w-[150px]', usedNow >= dailyAllowance * 0.8 ? '[&>div]:bg-warning' : '[&>div]:bg-success')}
          />
          <div className="text-muted-foreground text-xs tabular-nums">
            {total === null ? null : (
              <button
                ref={opener}
                type="button"
                aria-expanded={open}
                aria-label={t('modelSharing.usage.showDetails', { name })}
                onClick={() => setOpen(!open)}
                className="rounded-sm underline underline-offset-3 outline-none hover:text-foreground focus-visible:focus-ring"
                data-testid={`model-sharing-total-${id}`}
              >
                {t('modelSharing.people.total', { amount: money(total, locale) })}
              </button>
            )}
            {total !== null && extras.length > 0 ? ' · ' : null}
            {extras.join(' · ')}
          </div>
        </div>
        <div className="col-start-1 min-w-0 text-muted-foreground text-xs @[640px]:col-start-auto">
          <div>{t('modelSharing.people.joined', { when: dayAndClock(person.joinedAt, now, locale) })}</div>
          <div>
            {person.invite
              ? t('modelSharing.people.useBy', { date: day(person.invite.useBy, now, locale) })
              : person.lastUsedAt === 0
                ? t('modelSharing.people.neverUsed')
                : t('modelSharing.people.lastUsed', { when: lastUsedText(person, now, locale, t) })}
          </div>
        </div>
        <div className="col-start-2 row-start-1 flex items-center justify-end gap-1 @[640px]:col-start-auto @[640px]:row-start-auto">
          <Button
            variant="outline"
            size="sm"
            aria-label={t('modelSharing.people.editTitle', { name })}
            onClick={onEdit}
            data-testid={`model-sharing-edit-${id}`}
          >
            {t('modelSharing.people.edit')}
          </Button>
          {menu}
        </div>
      </div>
      {open ? (
        <UsageDetails
          conn={conn}
          person={id}
          name={name}
          now={now}
          about={person.lastUsedAt}
          onClose={() => {
            opener.current?.focus()
            setOpen(false)
          }}
        />
      ) : null}
    </div>
  )
}
