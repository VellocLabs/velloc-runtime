/** Contract: who used this person's models, when and how much, from the usage log (F-47). */
import { XIcon } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { USAGE_DAYS, type SharedUsageRow } from '../../modelShare/sharer/usageRows'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { ChoiceSelect, Fold } from './parts'
import { columnMoney, compact, countedAt, day, money } from './sharingFormat'
import type { ModelSharingConnection } from './useModelSharing'

type Days = (typeof USAGE_DAYS)[number]
const PERIODS: Record<Days, MessageKey> = {
  1: 'modelSharing.usage.periodToday',
  7: 'modelSharing.usage.period7',
  30: 'modelSharing.usage.period30',
}

type Tokens = SharedUsageRow['tokens']
type Sum = { requests: number; tokens: Tokens; cost: number }
export type PersonUsage = Sum & { key: string; name: string | null; lastMs: number; rows: SharedUsageRow[] }

const NOTHING: Sum = { requests: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: 0 }

const plus = (sum: Sum, row: Sum): Sum => ({
  requests: sum.requests + row.requests,
  tokens: {
    input: sum.tokens.input + row.tokens.input,
    output: sum.tokens.output + row.tokens.output,
    cacheRead: sum.tokens.cacheRead + row.tokens.cacheRead,
    cacheWrite: sum.tokens.cacheWrite + row.tokens.cacheWrite,
  },
  cost: sum.cost + row.cost,
})

/** The rows by person, the one who cost most first; each one's days newest first, with a model's prices together. */
export function usageByPerson(rows: readonly SharedUsageRow[]): PersonUsage[] {
  const people = new Map<string, PersonUsage>()
  for (const row of rows) {
    const key = row.person ?? ''
    const person = people.get(key) ?? { ...NOTHING, key, name: row.name, lastMs: 0, rows: [] }
    people.set(key, { ...person, ...plus(person, row), lastMs: Math.max(person.lastMs, row.lastMs), rows: [...person.rows, row] })
  }
  return [...people.values()]
    .map(person => {
      const modelOf = (row: SharedUsageRow): string => JSON.stringify([row.day, row.modelName])
      const costs = new Map<string, number>()
      for (const row of person.rows) costs.set(modelOf(row), (costs.get(modelOf(row)) ?? 0) + row.cost)
      const rows = person.rows.sort((a, b) =>
        b.day - a.day || costs.get(modelOf(b))! - costs.get(modelOf(a))! || a.modelName.localeCompare(b.modelName) ||
        (a.rate?.above ?? 0) - (b.rate?.above ?? 0) || b.cost - a.cost)
      return { ...person, rows }
    })
    .sort((a, b) => b.cost - a.cost || b.lastMs - a.lastMs)
}

/** After a failure, and once after figures were read: a request is told of before the log has it. */
const READ_AGAIN_MS = 30_000

/** Null until read. `about` is any value whose change means the figures may be out of date. */
function useUsage(conn: ModelSharingConnection, days: Days, now: number, about: unknown): { rows: readonly SharedUsageRow[] | null; failed: boolean } {
  const [read, setRead] = useState<{ days: Days; rows: readonly SharedUsageRow[] } | null>(null)
  const [failed, setFailed] = useState(false)
  // The days are counted back from today: `now` alone says nothing new before that ends.
  const today = new Date(now * 1000).setHours(0, 0, 0, 0)
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (isAgain: boolean): void => {
      conn.request<{ rows: SharedUsageRow[] }>('modelSharing.usage', { days }).then(
        ({ rows }) => {
          if (!live) return
          setRead({ days, rows })
          setFailed(false)
          if (!isAgain) timer = setTimeout(load, READ_AGAIN_MS, true)
        },
        () => {
          if (!live) return
          setFailed(true)
          timer = setTimeout(load, READ_AGAIN_MS, isAgain)
        },
      )
    }
    load(false)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [conn, days, today, about])
  return { rows: read?.days === days ? read.rows : null, failed }
}

const PARTS: readonly (readonly [keyof Tokens, MessageKey])[] = [
  ['input', 'modelSharing.usage.colInput'],
  ['output', 'modelSharing.usage.colOutput'],
  ['cacheRead', 'modelSharing.usage.colCacheRead'],
  ['cacheWrite', 'modelSharing.usage.colCacheWrite'],
]

/** One person's days and models: what each kind of token came to, and the cost. `person` is null for those no longer known. */
export function UsageDetails({ conn, person, name, now, about, onClose }: {
  conn: ModelSharingConnection
  person: string | null
  name: string
  now: number
  about: unknown
  /** Also puts the focus back on what opened them. */
  onClose: () => void
}) {
  const t = useT()
  const [days, setDays] = useState<Days>(7)
  const { rows, failed } = useUsage(conn, days, now, about)
  const mine = rows && usageByPerson(rows.filter(row => row.person === person))[0]
  const title = t('modelSharing.usage.detailsOf', { name })
  return (
    <div className="border-border/60 border-t bg-muted/40 px-3.5 pt-2.5 pb-3 ps-7" data-testid={`model-sharing-usage-${person ?? ''}`}>
      <div className="mb-1 flex items-center justify-between gap-3">
        <h4 title={title} className="min-w-0 truncate font-semibold text-sm">{title}</h4>
        <div className="flex shrink-0 items-center gap-1">
          <ChoiceSelect
            value={String(days)}
            label={t('modelSharing.usage.periodAria')}
            choices={USAGE_DAYS.map(count => ({ value: String(count), label: t(PERIODS[count]) }))}
            onChange={picked => setDays(Number(picked) as Days)}
            testId={`model-sharing-usage-days-${person ?? ''}`}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={t('settings.models.shared.linkClose')}
            title={t('settings.models.shared.linkClose')}
            data-testid={`model-sharing-usage-close-${person ?? ''}`}
          >
            <XIcon className="size-4" />
          </Button>
        </div>
      </div>
      {failed ? <p role="alert" className="text-destructive text-xs">{t('modelSharing.actionFailed')}</p> : null}
      {mine ? <DaysTable usage={mine} now={now} /> : rows ? <p className="py-2 text-muted-foreground text-sm">{t('modelSharing.usage.empty')}</p> : null}
    </div>
  )
}

/** Narrow, it scrolls sideways. */
function DaysTable({ usage, now }: { usage: PersonUsage; now: number }) {
  const t = useT()
  const locale = useLocale()
  const count = (value: number): string => new Intl.NumberFormat(locale).format(value)
  // Most providers report no cache writes; the column is there only for one that does.
  const parts = PARTS.filter(([part]) => part !== 'cacheWrite' || usage.tokens.cacheWrite > 0)
  const figures = (sum: Sum) => (
    <>
      <Cell>{count(sum.requests)}</Cell>
      {parts.map(([part]) => <Cell key={part}>{count(sum.tokens[part])}</Cell>)}
      <Cell>{columnMoney(sum.cost, locale)}</Cell>
    </>
  )
  return (
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-sm tabular-nums">
        <thead className="text-muted-foreground text-xs">
          <tr>
            <Head start>{t('modelSharing.usage.colDay')}</Head>
            <Head start>{t('modelSharing.usage.colModel')}</Head>
            <Head>{t('modelSharing.usage.colRequests')}</Head>
            {parts.map(([part, label]) => <Head key={part}>{t(label)}</Head>)}
            <Head>{t('modelSharing.usage.colTotalCost')}</Head>
          </tr>
        </thead>
        <tbody>
          {usage.rows.map((row, index) => (
            <tr key={index}>
              <Cell start>{day(Math.floor(row.day / 1000), now, locale)}</Cell>
              <Cell start>
                {row.modelName}
                {row.rate?.above ? (
                  <span className="text-muted-foreground">
                    {' · '}{t('modelSharing.usage.longPrompts', { tokens: compact(row.rate.above, locale) })}
                  </span>
                ) : null}
                {row.rate ? (
                  <div className="text-muted-foreground text-xs" data-testid="model-sharing-usage-price">{countedAt(row, locale, t)}</div>
                ) : null}
              </Cell>
              {figures(row)}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-border/60 border-t font-semibold">
            <th scope="row" colSpan={2} className="px-3 py-[7px] text-start font-semibold">{t('modelSharing.usage.total')}</th>
            {figures(usage)}
          </tr>
        </tfoot>
      </table>
      {usage.rows.some(row => row.rate) ? (
        <p className="px-3 pt-1 text-muted-foreground text-xs" data-testid="model-sharing-usage-prices">{t('modelSharing.usage.pricesNote')}</p>
      ) : null}
    </div>
  )
}

/** What people used who are not on any list now, over the last 30 days; nothing while there is none. */
export function RemovedUsage({ conn, now, about }: { conn: ModelSharingConnection; now: number; about: unknown }) {
  const t = useT()
  const locale = useLocale()
  const { rows } = useUsage(conn, 30, now, about)
  const [open, setOpen] = useState<string | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const people = useMemo(() => usageByPerson((rows ?? []).filter(row => row.removed)), [rows])
  if (people.length === 0) return null
  return (
    <Fold title={t('modelSharing.usage.removedTitle')} testId="model-sharing-removed">
      <div className="overflow-x-auto rounded-[14px] border">
        <table className="w-full text-sm tabular-nums" data-testid="model-sharing-removed-table">
          <caption className="sr-only">{t('modelSharing.usage.period30')}</caption>
          <thead className="text-muted-foreground text-xs">
            <tr>
              <Head start>{t('modelSharing.usage.colPerson')}</Head>
              <Head>{t('modelSharing.usage.colRequests')}</Head>
              <Head>{t('modelSharing.usage.colCost')}</Head>
              <Head>{t('modelSharing.usage.colLastUsed')}</Head>
            </tr>
          </thead>
          <tbody>
            {people.map(person => {
              const name = person.name === null ? t('modelSharing.usage.unknownPerson') : t('modelSharing.usage.removedName', { name: person.name })
              const shown = open === person.key
              return (
                <Fragment key={person.key}>
                  <tr className="border-border/60 border-t">
                    <th scope="row" className="break-words px-3 py-[7px] text-start font-normal">{name}</th>
                    <Cell>{new Intl.NumberFormat(locale).format(person.requests)}</Cell>
                    <Cell>
                      <button
                        ref={shown ? opener : undefined}
                        type="button"
                        aria-expanded={shown}
                        aria-label={t('modelSharing.usage.showDetails', { name })}
                        onClick={() => setOpen(shown ? null : person.key)}
                        className="rounded-sm underline underline-offset-3 outline-none focus-visible:focus-ring"
                        data-testid={`model-sharing-total-${person.key}`}
                      >
                        {money(person.cost, locale)}
                      </button>
                    </Cell>
                    <Cell>{day(Math.floor(person.lastMs / 1000), now, locale)}</Cell>
                  </tr>
                  {shown ? (
                    <tr>
                      <td colSpan={4} className="max-w-0 p-0">
                        <UsageDetails
                          conn={conn}
                          person={person.key === '' ? null : person.key}
                          name={name}
                          now={now}
                          about={about}
                          onClose={() => {
                            opener.current?.focus()
                            setOpen(null)
                          }}
                        />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </Fold>
  )
}

function Head({ children, start = false }: { children: string; start?: boolean }) {
  return <th scope="col" className={cn('px-3 py-[7px] font-medium', start ? 'text-start' : 'text-end')}>{children}</th>
}

function Cell({ children, start = false }: { children: ReactNode; start?: boolean }) {
  return <td className={cn('px-3 py-[7px]', start ? 'text-start' : 'text-end')}>{children}</td>
}
