/** Contract: who used this person's models, when and how much, from the usage log (F-47). */
import { ChevronRightIcon } from 'lucide-react'
import { Fragment, useEffect, useState } from 'react'

import { cn } from '@/lib/utils'

import { USAGE_DAYS, type SharedUsageRow } from '../../modelShare/sharer/usageRows'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { SettingsSection } from '../settings/SettingsSubpageLayout'
import { ChoiceSelect } from './parts'
import { ago, compact, day, exactMoney, money, pricePer } from './sharingFormat'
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

/** `about` is any value whose change means the figures may be out of date. */
export function UsageGroup({ conn, now, about }: { conn: ModelSharingConnection; now: number; about: string }) {
  const t = useT()
  const locale = useLocale()
  const [days, setDays] = useState<Days>(7)
  const [people, setPeople] = useState<PersonUsage[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    let live = true
    conn.request<{ rows: SharedUsageRow[] }>('modelSharing.usage', { days }).then(
      ({ rows }) => {
        if (!live) return
        setPeople(usageByPerson(rows))
        setFailed(false)
      },
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [conn, days, now, about])

  const toggle = (key: string): void =>
    setOpen(current => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const total = (people ?? []).reduce<Sum>(plus, NOTHING)
  return (
    <SettingsSection
      title={t('modelSharing.usage.title')}
      description={t('modelSharing.usage.description')}
      actions={
        <ChoiceSelect
          value={String(days)}
          label={t('modelSharing.usage.periodAria')}
          choices={USAGE_DAYS.map(count => ({ value: String(count), label: t(PERIODS[count]) }))}
          onChange={picked => setDays(Number(picked) as Days)}
          testId="model-sharing-usage-days"
        />
      }
      className="mt-0"
      testId="model-sharing-usage"
    >
      {failed ? (
        <p role="alert" className="text-destructive text-xs">
          {t('modelSharing.actionFailed')}
        </p>
      ) : null}
      {people?.length === 0 ? (
        <p className="rounded-xl border border-border/70 bg-card px-4 py-3.5 text-muted-foreground text-sm">{t('modelSharing.usage.empty')}</p>
      ) : null}
      {people && people.length > 0 ? (
        <div className="@container overflow-hidden rounded-xl border border-border/70 bg-card">
          <table className="w-full text-sm tabular-nums" data-testid="model-sharing-usage-table">
            <thead className="text-muted-foreground text-xs">
              <tr className="border-border/60 border-b">
                <Head start>{t('modelSharing.usage.colPerson')}</Head>
                <Head className={REQUESTS}>{t('modelSharing.usage.colRequests')}</Head>
                <Head className={TOKENS}>{t('modelSharing.usage.colTokens')}</Head>
                <Head>{t('modelSharing.usage.colCost')}</Head>
                <Head className={LAST}>{t('modelSharing.usage.colLastUsed')}</Head>
              </tr>
            </thead>
            <tbody>
              {people.map(person => {
                const shown = open.has(person.key)
                const name = person.name ?? t('modelSharing.usage.unknownPerson')
                return (
                  <Fragment key={person.key}>
                    <tr className="border-border/60 border-b" data-testid={`model-sharing-usage-${person.key}`}>
                      <th scope="row" className="px-4 py-2 text-start font-normal">
                        <button
                          type="button"
                          aria-expanded={shown}
                          aria-label={t('modelSharing.usage.showDetails', { name })}
                          onClick={() => toggle(person.key)}
                          className="flex items-center gap-1.5 rounded-sm outline-none focus-visible:focus-ring"
                          data-testid={`model-sharing-usage-open-${person.key}`}
                        >
                          <ChevronRightIcon aria-hidden className={cn('size-4 shrink-0 transition-transform rtl:-scale-x-100', shown && 'rotate-90')} />
                          <span className="break-words text-start">{name}</span>
                        </button>
                      </th>
                      <Figures sum={person} />
                      <Cell className={LAST}>{ago(Math.floor(person.lastMs / 1000), now, locale)}</Cell>
                    </tr>
                    {shown ? (
                      <tr className="border-border/60 border-b bg-muted/30">
                        <td colSpan={5} className="max-w-0 px-4 py-2">
                          <Details person={person} now={now} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="font-medium">
                <th scope="row" className="px-4 py-2 text-start font-medium">
                  {t('modelSharing.usage.everyone')}
                </th>
                <Figures sum={total} />
                <Cell className={LAST}>{null}</Cell>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : null}
      <p className="text-muted-foreground text-xs">
        {t('modelSharing.usage.ownNotCounted')} {t('modelSharing.limits.estimateNote')}
      </p>
    </SettingsSection>
  )
}

const PARTS: readonly (readonly [keyof Tokens, MessageKey])[] = [
  ['input', 'modelSharing.usage.colInput'],
  ['output', 'modelSharing.usage.colOutput'],
  ['cacheRead', 'modelSharing.usage.colCacheRead'],
  ['cacheWrite', 'modelSharing.usage.colCacheWrite'],
]

/** One person's days, models and prices: what each kind of token came to, its price, and the cost. Narrow, it scrolls sideways. */
function Details({ person, now }: { person: PersonUsage; now: number }) {
  const t = useT()
  const locale = useLocale()
  // Most providers report no cache writes; the column is there only for one that does.
  const parts = PARTS.filter(([part]) => part !== 'cacheWrite' || person.tokens.cacheWrite > 0)
  const figures = (sum: Sum, rate: SharedUsageRow['rate'] = null) => (
    <>
      <Cell>{new Intl.NumberFormat(locale).format(sum.requests)}</Cell>
      {parts.map(([part]) => (
        <Cell key={part}>
          {new Intl.NumberFormat(locale).format(sum.tokens[part])}
          {rate ? <Note>{`× ${pricePer(rate[part], locale)}`}</Note> : null}
        </Cell>
      ))}
      <Cell>{exactMoney(sum.cost, locale)}</Cell>
    </>
  )
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-xs [&_td]:px-2.5 [&_th]:px-2.5">
          <thead className="text-muted-foreground">
            <tr>
              <Head start>{t('modelSharing.usage.colDay')}</Head>
              <Head start>{t('modelSharing.usage.colModel')}</Head>
              <Head>{t('modelSharing.usage.colRequests')}</Head>
              {parts.map(([part, label]) => (
                <Head key={part}>{t(label)}</Head>
              ))}
              <Head>{t('modelSharing.usage.colTotalCost')}</Head>
            </tr>
          </thead>
          <tbody>
            {person.rows.map((row, index) => (
              <tr key={index} className="align-top">
                <Cell start>{day(Math.floor(row.day / 1000), now, locale)}</Cell>
                <Cell start>
                  {row.modelName}
                  {row.rate?.above ? <Note>{t('modelSharing.usage.longPrompts', { tokens: compact(row.rate.above, locale) })}</Note> : null}
                </Cell>
                {figures(row, row.rate)}
              </tr>
            ))}
          </tbody>
          {person.rows.length > 1 ? (
            <tfoot>
              <tr className="border-border/60 border-t font-medium">
                <th scope="row" colSpan={2} className="px-4 py-2 text-start font-medium">
                  {t('modelSharing.usage.total')}
                </th>
                {figures(person)}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {person.rows.some(row => row.rate) ? <p className="px-2.5 py-2 text-muted-foreground text-xs">{t('modelSharing.usage.pricesNote')}</p> : null}
    </>
  )
}

const Note = ({ children }: { children: string }) => <span className="block text-muted-foreground">{children}</span>

/** Narrow, the table keeps the names and the cost. */
const TOKENS = 'hidden @[22rem]:table-cell'
const LAST = 'hidden @[30rem]:table-cell'
const REQUESTS = 'hidden @[36rem]:table-cell'

function Head({ children, start = false, className }: { children: string; start?: boolean; className?: string }) {
  return (
    <th scope="col" className={cn('px-4 py-2 font-normal', start ? 'text-start' : 'text-end', className)}>
      {children}
    </th>
  )
}

function Cell({ children, start = false, className, title }: { children: React.ReactNode; start?: boolean; className?: string; title?: string }) {
  return (
    <td className={cn('px-4 py-2', start ? 'text-start' : 'text-end', className)} title={title}>
      {children}
    </td>
  )
}

function Figures({ sum }: { sum: Sum }) {
  const t = useT()
  const locale = useLocale()
  const { input, output, cacheRead, cacheWrite } = sum.tokens
  const parts = t('taskStats.totalTitle', {
    input: compact(input, locale),
    output: compact(output, locale),
    read: compact(cacheRead, locale),
    write: compact(cacheWrite, locale),
  })
  return (
    <>
      <Cell className={REQUESTS}>{new Intl.NumberFormat(locale).format(sum.requests)}</Cell>
      <Cell className={TOKENS} title={parts}>
        {compact(input + output + cacheRead + cacheWrite, locale)}
        <span className="sr-only"> {parts}</span>
      </Cell>
      <Cell>{money(sum.cost, locale)}</Cell>
    </>
  )
}
