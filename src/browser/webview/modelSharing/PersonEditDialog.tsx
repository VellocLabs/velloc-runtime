/**
 * Contract: a person's name and what they may use, and in a fold what is known
 * of them (F-47). Nothing of the person is changed before Save, which sends all
 * of it at once; the menu of one computer acts by itself.
 */
import { CheckIcon, CircleAlertIcon, CloudIcon, CopyIcon, ZapIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

import { DAILY_ALLOWANCE_MAX, halfOf } from '../../modelShare/sharer/limits'
import type { ComputerView, PersonView, SharerView, ShareView } from '../../modelShare/sharer/sharerView'
import { shortOsText } from '../../modelShare/thisComputer'
import { UNKNOWN_COUNTRY } from '../../modelShare/wire'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { TIER_AMOUNTS } from './allowance'
import { copyOut, useCopyResult } from './copying'
import { NewInviteDialog, type InviteLinkAnswer } from './InviteLink'
import { RemoveComputerDialog } from './PersonDialogs'
import { RowMenu, type MenuAction } from './RowMenu'
import { AmountSegments, NAMED_TIERS, draftOf, unitsIn, type AmountDraft, type Preset } from './amounts'
import { Hint, NameField } from './fields'
import { ActFailure, DIALOG_CLASS, Fold } from './parts'
import { isHalved, isOver, lastUsedText, overText, usedOf } from './PersonRow'
import { dayAndClock, listed, money, UNITS_PER_DOLLAR, regionName, typedAmount } from './sharingFormat'
import { nameProblem } from './ShareDialog'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

const MORE_TODAY = [1, 3, 5]
/** A line over it, with the form's gap on both of its sides. */
const SECTION = 'border-t pt-3.5'

export function PersonEditDialog({ person, share, sharing, conn, now, onRelinked, onClose }: {
  person: PersonView
  share: ShareView
  sharing: SharerView
  conn: ModelSharingConnection
  now: number
  /** One of their computers was stopped here. */
  onRelinked: () => void
  onClose: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const { act, busy, failed } = useSharingAct(conn)
  const linkAmount = person.user === null ? halfOf(share.dailyAllowance) : share.dailyAllowance
  /** The link's own amount comes first, by its name; the other round ones follow. */
  const presets: Preset[] = [
    { value: 'link', units: linkAmount, label: t('modelSharing.people.allowanceSame', { amount: money(linkAmount, locale) }) },
    ...NAMED_TIERS.filter(tier => TIER_AMOUNTS[tier] !== share.dailyAllowance)
      .map(tier => ({ value: tier, units: TIER_AMOUNTS[tier], label: money(TIER_AMOUNTS[tier], locale) })),
  ]
  /** As they were when the dialog opened: only what is changed here is sent, whatever changed elsewhere meanwhile. */
  const [before] = useState({ name: person.name, ownAllowance: person.ownAllowance, paused: person.paused, relinks: share.link === 'open' })
  const [draftName, setName] = useState(person.name)
  const [allowance, setAllowance] = useState<AmountDraft>(() => person.ownAllowance === null
    ? { pick: 'link', custom: typedAmount(linkAmount) }
    : draftOf(presets.slice(1), person.ownAllowance))
  /** What is added here to what they have for today, or to their budget. */
  const [more, setMore] = useState(0)
  /** What they had when it was first saved, so that saving again after a lost answer adds nothing twice. */
  const [had, setHad] = useState<number | null>(null)
  const [stopped, setStopped] = useState(person.paused)
  const [aboutOpen, setAboutOpen] = useState(false)
  const aboutRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (aboutOpen) aboutRef.current?.scrollIntoView?.({ block: 'start' })
  }, [aboutOpen])

  const name = draftName.trim()
  const others = sharing.roster.flatMap(other => (other.id === person.id ? [] : [other.name]))
  const problem = name === before.name ? null : nameProblem(name, others, t, 'modelSharing.invite.nameTaken')
  const units = unitsIn(presets, allowance)
  const own = allowance.pick === 'link' ? null : units
  /** Once it is over for someone, only their name can change. */
  const usable = person.endedAt === 0
  const { budget } = person
  const added = (had ?? budget?.added ?? person.extraToday) + more
  const ready = name !== '' && !problem && (!usable || units !== null) && !busy

  /** What is asked first about one of several computers. */
  const [asking, setAsking] = useState<{ kind: 'again' | 'remove'; computer: ComputerView; system: string } | null>(null)
  const actOnComputer = async (what: ComputerAct, computer: ComputerView, system: string): Promise<void> => {
    if (what === 'again' || what === 'remove') return setAsking({ kind: what, computer, system })
    if (what === 'copy') {
      const answer = computer.invite && (await act<InviteLinkAnswer>('inviteLink', { id: computer.invite.id }))
      if (answer) await copyOut(conn, answer.link)
      return
    }
    if ((await act('pauseComputer', { id: computer.id, paused: what === 'pause' })) && what === 'pause') onRelinked()
  }

  const save = async (): Promise<void> => {
    if (!ready) return
    const changes = {
      ...(name !== before.name ? { name } : {}),
      ...(usable && own !== before.ownAllowance ? { allowance: own } : {}),
      ...(usable && more > 0 ? (budget ? { added } : { extraToday: added }) : {}),
      ...(usable && stopped !== before.paused ? { paused: stopped } : {}),
    }
    if (more > 0) setHad(added - more)
    if (Object.keys(changes).length === 0 || (await act('changePerson', { id: person.id, ...changes }))) onClose()
  }
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent
        aria-describedby={undefined}
        className={DIALOG_CLASS}
        // The name has the focus with nothing selected, so that a key pressed does not replace it.
        onOpenAutoFocus={event => {
          event.preventDefault()
          const input = event.currentTarget instanceof HTMLElement ? event.currentTarget.querySelector('input') : null
          input?.focus()
          input?.setSelectionRange(input.value.length, input.value.length)
        }}
        data-testid="model-sharing-person-dialog"
      >
        <form
          className="flex flex-col gap-3.5"
          onSubmit={event => {
            event.preventDefault()
            void save()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('modelSharing.people.editTitle', { name: person.name })}</DialogTitle>
          </DialogHeader>
          <NameField
            label={t('modelSharing.invite.nameLabel')}
            hint={[t('modelSharing.people.renameHint'), ...(person.nameTyped ? [t('modelSharing.people.nameTypedHint')] : [])].join(' ')}
            value={draftName}
            onChange={setName}
            problem={problem}
            testId="model-sharing-person-name"
          />
          {usable ? (
            <>
              <div className={SECTION}>
                <AmountSegments
                  label={t(budget ? 'modelSharing.budget.start' : 'modelSharing.people.allowance')}
                  hint={t(isHalved(person) || (person.user === null && allowance.pick === 'link') ? 'modelSharing.people.halfHint' : allowance.pick === 'link' ? 'modelSharing.people.allowanceLinkHint' : 'modelSharing.people.allowanceHint')}
                  customLabel={t(budget ? 'modelSharing.budget.customLabel' : 'modelSharing.limits.customLabel')}
                  presets={presets}
                  draft={allowance}
                  onChange={setAllowance}
                  testId="model-sharing-person-allowance"
                />
              </div>
              <div role="group" aria-labelledby="model-sharing-add-today" className={cn('flex flex-col gap-1.5', SECTION)}>
                <span id="model-sharing-add-today" className="font-semibold text-sm">{t(budget ? 'modelSharing.budget.addTo' : 'modelSharing.people.addToday')}</span>
                <div className="flex flex-wrap items-center gap-2.5">
                  {MORE_TODAY.map(dollars => {
                    const step = dollars * UNITS_PER_DOLLAR
                    return (
                      <Button
                        key={dollars}
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={added + step > DAILY_ALLOWANCE_MAX}
                        onClick={() => setMore(more + step)}
                        data-testid={`model-sharing-person-add-${dollars}`}
                      >
                        {t('modelSharing.people.addAmount', { amount: money(step, locale) })}
                      </Button>
                    )
                  })}
                  <span role="status" className="text-muted-foreground text-xs" data-testid="model-sharing-person-added">
                    {added > 0 ? t(budget ? 'modelSharing.budget.added' : 'modelSharing.people.addedToday', { amount: money(added, locale) }) : null}
                  </span>
                </div>
                {budget ? null : <Hint>{t('modelSharing.people.addTodayHint')}</Hint>}
              </div>
              <div className={cn('flex flex-col items-start gap-1.5', SECTION)}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={stopped ? undefined : 'text-destructive hover:text-destructive'}
                  onClick={() => setStopped(!stopped)}
                  data-testid="model-sharing-person-stop"
                >
                  {t(stopped ? 'modelSharing.people.again' : 'modelSharing.people.stop', { name: person.name })}
                </Button>
                <Hint>{t('modelSharing.people.stopHint')}</Hint>
                <span role="status" className="text-xs empty:-mt-1.5" data-testid="model-sharing-person-pending">
                  {stopped !== before.paused ? t('modelSharing.people.onSave') : null}
                  {stopped && !before.paused && before.relinks ? ` ${t('modelSharing.remove.newLink', { link: share.label, name: before.name })}` : null}
                </span>
              </div>
            </>
          ) : null}
          <div ref={aboutRef} className={SECTION}>
            <Fold title={t('modelSharing.people.moreInfo')} titleId="model-sharing-more-info" testId="model-sharing-person-more" open={aboutOpen} onOpenChange={setAboutOpen}>
              <About person={person} share={share} conn={conn} now={now} onAct={actOnComputer} />
            </Fold>
          </div>
          <ActFailure failed={failed} />
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t('modelSharing.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!ready} data-testid="model-sharing-person-save">
              {t('modelSharing.save')}
            </Button>
          </DialogFooter>
        </form>
        {asking?.kind === 'again' ? <NewInviteDialog person={person} computer={asking.computer} sharing={sharing} conn={conn} now={now} onClose={() => setAsking(null)} /> : null}
        {asking?.kind === 'remove' ? (
          <RemoveComputerDialog id={asking.computer.id} system={asking.system} name={person.name} share={share} conn={conn} onClose={() => setAsking(null)} />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

type ComputerAct = 'copy' | 'again' | 'pause' | 'resume' | 'remove'

/** The two ends of something long; its tooltip and its copy have all of it. */
function Short({ text, conn }: { text: string; conn: ModelSharingConnection }) {
  const t = useT()
  const [result, copy] = useCopyResult()
  const Icon = result === null ? CopyIcon : result.ok ? CheckIcon : CircleAlertIcon
  return (
    <span className="inline-flex items-center gap-1 tabular-nums" title={text}>
      {`${text.slice(0, 6)}…${text.slice(-4)}`}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-5 text-muted-foreground"
        aria-label={t('modelSharing.people.copyWhole')}
        title={t('modelSharing.people.copyWhole')}
        onClick={() => void copy(text, () => copyOut(conn, text))}
      >
        <Icon className="size-3.5" />
      </Button>
      <span role="status" className="sr-only">{result ? t(result.ok ? 'modelSharing.invite.copied' : 'modelSharing.invite.copyFailed') : null}</span>
    </span>
  )
}

const MARK = 'rounded-[6px] px-1.5 py-0.5 font-semibold text-[11px] leading-[15px]'

function About({ person, share, conn, now, onAct }: {
  person: PersonView
  share: ShareView
  conn: ModelSharingConnection
  now: number
  onAct: (what: ComputerAct, computer: ComputerView, system: string) => Promise<void>
}) {
  const t = useT()
  const locale = useLocale()
  const { computers, user } = person
  /**
   * A thing they told, or why it is not there. Nobody joins without what was asked for then, so what is
   * asked for now and missing was not asked of them, but of who is gone nothing was kept.
   */
  const told = ({ info, infoTakenBack, endedAt }: ComputerView, ask: keyof PersonView['info'], value: string | null | undefined): ReactNode =>
    value ?? (
      <span className="text-muted-foreground">
        {t(infoTakenBack ? 'modelSharing.people.infoDeleted' : info[ask] || (endedAt !== 0 && share.asks.includes(ask)) ? 'modelSharing.people.notKnown' : 'modelSharing.people.notAsked')}
      </span>
    )
  type Row = [label: MessageKey, value: ReactNode]
  type Group = { key: string; title: string; mark?: ReactNode; menu?: ReactNode; rows: Row[] }
  const wayRow = ({ way }: ComputerView): Row => ['modelSharing.people.way', way === null ? t('modelSharing.people.wayNone') : (
    <span className="inline-flex items-center gap-1">
      {way === 'direct' ? <ZapIcon aria-hidden className="size-3.5 fill-current text-success" /> : <CloudIcon aria-hidden className="size-3.5 text-muted-foreground" />}
      {t(way === 'direct' ? 'modelSharing.people.wayDirect' : 'modelSharing.people.wayRelay')}
    </span>
  )]
  const toldRows = (computer: ComputerView): Row[] => {
    const { system, country, ip } = computer.info
    return [
      ['modelSharing.people.version', told(computer, 'system', system?.version)],
      ['modelSharing.asks.country', told(computer, 'country', country === UNKNOWN_COUNTRY ? null : country && regionName(country, locale))],
      ['modelSharing.asks.ip', told(computer, 'ip', ip)],
    ]
  }
  const keyRow = ({ fingerprint }: ComputerView): Row[] =>
    fingerprint === null ? [] : [['modelSharing.people.fingerprint', <Short key="key" text={fingerprint} conn={conn} />]]
  const usedRow = (one: Pick<ComputerView, 'using' | 'lastUsedAt'>): Row =>
    ['modelSharing.people.lastUsedLabel', one.lastUsedAt === 0 ? t('modelSharing.people.neverUsed') : lastUsedText(one, now, locale, t)]

  const inOrder = [...computers].sort((a, b) => a.redeemedAt - b.redeemedAt)
  const blockOf = (computer: ComputerView): Group => {
    const { id, info, invite, paused, standing } = computer
    const system = info.system ? shortOsText(info.system) : t('modelSharing.people.computerNumber', { number: inOrder.indexOf(computer) + 1 })
    const item = (what: ComputerAct, label: MessageKey, more: Partial<MenuAction> = {}): MenuAction =>
      ({ id: what, label: t(label), run: () => void onAct(what, computer, system), ...more })
    return {
      key: id,
      title: system,
      mark: isOver(computer) ? <span className={cn(MARK, 'bg-muted text-muted-foreground')}>{overText(computer, share, now, locale, t)}</span>
        : paused ? <span className={cn(MARK, 'bg-[color-mix(in_oklab,var(--destructive)_16%,var(--background))] text-destructive')}>{t('modelSharing.people.statusPaused')}</span>
        : standing === 'active' ? null
          : <span className={cn(MARK, 'bg-muted text-muted-foreground')}>{t(invite ? 'modelSharing.people.statusNotUsed' : 'modelSharing.people.statusNotUsedInTime')}</span>,
      menu: (
        <RowMenu
          label={t('modelSharing.people.computerActions', { system })}
          testId={`model-sharing-computer-menu-${id}`}
          actions={[
            ...(invite ? [item('copy', 'modelSharing.people.copyInvite')] : []),
            item('again', 'modelSharing.people.newInvite', { blocked: share.ended ? t('modelSharing.shares.endedFirst') : null }),
            ...(isOver(computer) || computer.endedAt !== 0 ? [] : [paused ? item('resume', 'modelSharing.people.resume') : item('pause', 'modelSharing.people.pause')]),
            item('remove', 'modelSharing.shares.delete', { danger: true }),
          ]}
        />
      ),
      rows: [
        usedRow(computer),
        wayRow(computer),
        ...toldRows(computer),
        ['modelSharing.people.joinedLabel', dayAndClock(computer.redeemedAt, now, locale)],
        ...keyRow(computer),
      ],
    }
  }
  const only = computers.length === 1 ? computers[0]! : null
  const groups: Group[] = [
    {
      key: 'who',
      title: t('modelSharing.people.colPerson'),
      rows: [
        ['modelSharing.people.userId', user === null
          ? <span className="text-muted-foreground">{t('modelSharing.people.notSignedIn')}</span>
          : <Short text={user} conn={conn} />],
        ['modelSharing.people.ownName', person.ownName ?? person.name],
      ],
    },
    ...(only ? [
      {
        key: 'device',
        title: t('modelSharing.people.groupDevice'),
        rows: [
          ['modelSharing.people.system', told(only, 'system', only.info.system && shortOsText(only.info.system))] satisfies Row,
          ...toldRows(only),
          ...keyRow(only),
        ],
      },
      { key: 'way', title: t('modelSharing.people.groupConnection'), rows: [wayRow(only)] },
      {
        key: 'time',
        title: t('modelSharing.people.colTime'),
        rows: [['modelSharing.people.joinedLabel', dayAndClock(person.joinedAt, now, locale)] satisfies Row, usedRow(person)],
      },
    ] : computers.map(blockOf)),
    {
      key: 'usage',
      title: t('modelSharing.people.colUsage'),
      rows: [
        [person.budget ? 'modelSharing.budget.usedLabel' : 'modelSharing.people.today', `${money(usedOf(person), locale)} / ${money(person.dailyAllowance, locale)}`],
        ...(person.total === null ? [] : [['modelSharing.people.totalLabel', money(person.total, locale)] satisfies Row]),
      ],
    },
  ]
  return (
    <section aria-labelledby="model-sharing-more-info" className="flex flex-col gap-1.5" data-testid="model-sharing-person-about">
      <div className="divide-y rounded-[14px] border">
        {groups.map(({ key, title, mark, menu, rows }) => (
          <div key={key} className="py-2" data-testid={`model-sharing-about-${key}`}>
            {menu ? (
              <div className="flex items-center gap-1.5 ps-3 pe-1.5">
                <h3 className="min-w-0 truncate font-semibold text-sm">{title}</h3>
                {mark}
                <span className="ms-auto">{menu}</span>
              </div>
            ) : <h3 className="px-3 pb-0.5 font-semibold text-muted-foreground text-xs">{title}</h3>}
            <dl>
              {rows.map(([label, value]) => (
                <div key={label} className="flex flex-wrap justify-between gap-x-3 px-3 py-1 text-sm">
                  <dt className="text-muted-foreground">{t(label)}</dt>
                  <dd className="min-w-0 break-words tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
      {person.sameComputer.length > 0 ? <Hint>{t('modelSharing.people.sameComputer', { names: listed(person.sameComputer, t) })}</Hint> : null}
      <Hint>{t('modelSharing.people.infoNote')}</Hint>
    </section>
  )
}
