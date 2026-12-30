/**
 * Contract: which of this person's models one share holds, and up to which
 * effort (F-47). The list is their own picked models, read when it is shown,
 * and whatever the share holds beside them.
 */
import { CheckIcon, SearchIcon } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

import type { ModelChoice, SharableModel } from '../../modelShare/sharer/sharedModels'
import type { ModelPrice } from '../../modelShare/bill/price'
import { effortTierName } from '../ComposerEffortPicker'
import { useLocale, useT } from '../i18n'
import { ProviderIcon } from '../ProviderIcon'
import { ChoiceSelect } from './parts'
import { priceLine, priceNotes } from './sharingFormat'
import type { ModelSharingConnection } from './useModelSharing'

/** One row of `modelSharing.listModels`; `price` is what its use is counted at. */
export type SharingModel = SharableModel & { price: ModelPrice }

type ModelKey = Pick<ModelChoice, 'providerId' | 'modelId'>

/** Null until read. */
function useSharingModels(conn: ModelSharingConnection, share: string | undefined): { models: readonly SharingModel[] | null; failed: boolean } {
  const [read, setRead] = useState<{ models: readonly SharingModel[] | null; failed: boolean }>({ models: null, failed: false })
  useEffect(() => {
    let live = true
    conn.request<{ models: SharingModel[] }>('modelSharing.listModels', share === undefined ? {} : { share }).then(
      ({ models }) => live && setRead({ models, failed: false }),
      () => live && setRead({ models: null, failed: true }),
    )
    return () => {
      live = false
    }
  }, [conn, share])
  return read
}

const rowKey = ({ providerId, modelId }: ModelKey): string => `${providerId}-${modelId}`
const isOf = (model: ModelKey, choice: ModelChoice): boolean =>
  model.providerId === choice.providerId && model.modelId === choice.modelId

/** Several efforts and none of them recommended: the row says how high it may go. */
const needsHighestEffort = (model: SharingModel): boolean =>
  model.defaultThinkingTier === null && model.thinkingTiers.length > 1

/** So many models or more can be searched. */
const SEARCH_FROM = 9

type Provider = { id: string; label: string; iconSvg?: string; models: SharingModel[] }
/** The providers as the top bar's model picker lists them. */
export type ListedProviders = readonly { id: string; label: string; iconSvg?: string }[]

const NONE_LISTED: ListedProviders = []

/** In the picker's order, with its names; one it does not list comes last. */
function byProvider(models: readonly SharingModel[], listed: ListedProviders): Provider[] {
  const providers = new Map<string, Provider>()
  for (const model of models) {
    const named = listed.find(({ id }) => id === model.providerId)
    const provider = providers.get(model.providerId) ?? { id: model.providerId, label: model.providerLabel, ...(named ? { label: named.label, iconSvg: named.iconSvg } : {}), models: [] }
    provider.models.push(model)
    providers.set(model.providerId, provider)
  }
  const place = ({ id }: Provider): number => {
    const at = listed.findIndex(one => one.id === id)
    return at < 0 ? listed.length : at
  }
  return [...providers.values()].sort((one, other) => place(one) - place(other))
}

export function ModelPicker({
  conn,
  share,
  chosen,
  onChange,
  effortCapped,
  suggested = null,
  missing = false,
  listed = NONE_LISTED,
  onOpenModels,
}: {
  conn: ModelSharingConnection
  /** The share that is changed, which shows what each model is counted at; absent for a new one. */
  share?: string
  /** Ticked from the start in a new share, when it can be shared. */
  suggested?: ModelKey | null
  /** None is ticked, and one has to be. */
  missing?: boolean
  listed?: ListedProviders
  chosen: readonly ModelChoice[]
  onChange: (chosen: ModelChoice[]) => void
  effortCapped: boolean
  onOpenModels: () => void
}) {
  const t = useT()
  const titleId = useId()
  const routerNoteId = useId()
  const { models, failed } = useSharingModels(conn, share)
  const { providers, gone } = useMemo(() => ({
    providers: byProvider(models ?? [], listed),
    gone: models ? chosen.filter(choice => !models.some(model => isOf(model, choice))) : [],
  }), [models, chosen, listed])
  // The list comes once; what is ticked by then or later is the person's own choice.
  const offered = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!models || offered.current) return
    offered.current = true
    const start = suggested && share === undefined && chosen.length === 0
      ? models.find(model => model.providerId === suggested.providerId && model.modelId === suggested.modelId)
      : undefined
    if (start) onChange([{ providerId: start.providerId, modelId: start.modelId, highestTier: null }])
    if (listRef.current) showFirst(listRef.current, new Set((start ? [start] : chosen).map(rowKey)))
  }, [models, suggested, share, chosen, onChange])
  const [query, setQuery] = useState('')
  const wanted = query.trim().toLowerCase()
  const searchable = providers.reduce((count, provider) => count + provider.models.length, 0) >= SEARCH_FROM
  const found = wanted === '' ? providers : providers.flatMap(provider => {
    if (provider.label.toLowerCase().includes(wanted)) return [provider]
    const matching = provider.models.filter(model => `${model.displayName}\n${model.modelId}`.toLowerCase().includes(wanted))
    return matching.length > 0 ? [{ ...provider, models: matching }] : []
  })
  const goneFound = gone.filter(({ modelId }) => modelId.toLowerCase().includes(wanted))
  const chooseAll = (provider: Provider, on: boolean): void => {
    const rest = chosen.filter(choice => !provider.models.some(model => isOf(model, choice)))
    const kept = provider.models.flatMap(model => {
      const choice = chosen.find(one => isOf(model, one))
      if (!on) return []
      if (choice) return [choice]
      return [{ providerId: model.providerId, modelId: model.modelId, highestTier: null }]
    })
    onChange([...rest, ...kept])
  }
  const choose = (model: ModelKey, choice: ModelChoice | null): void => {
    const at = chosen.findIndex(one => isOf(model, one))
    if (at < 0) onChange(choice ? [...chosen, choice] : [...chosen])
    else onChange(choice ? chosen.with(at, choice) : chosen.toSpliced(at, 1))
  }
  const holds = (provider: Provider, what: 'local' | 'oneAtATime'): boolean =>
    provider.models.some(model => model[what] && chosen.some(choice => isOf(model, choice)))
  const rowOf = (model: SharingModel): ReactNode => (
    <ModelRow
      key={model.modelId}
      model={model}
      choice={chosen.find(one => isOf(model, one)) ?? null}
      effortCapped={effortCapped}
      priced={share !== undefined}
      priceNoteId={share !== undefined && model.router ? `${routerNoteId}-${model.providerId}` : undefined}
      onChange={choice => choose(model, choice)}
    />
  )
  return (
    <div role="group" aria-labelledby={titleId} className="flex min-w-0 flex-col gap-1.5" data-testid="model-sharing-models">
      <div className="flex items-baseline gap-2">
        <span id={titleId} className="font-semibold text-sm">{t('modelSharing.models.title')}</span>
        {chosen.length > 0 ? (
          <span className="text-muted-foreground text-xs tabular-nums" data-testid="model-sharing-chosen">
            {t('modelSharing.models.chosen', { count: chosen.length })}
          </span>
        ) : null}
      </div>
      {failed ? <p role="alert" className="text-destructive text-xs">{t('modelSharing.actionFailed')}</p> : null}
      {!models && !failed ? (
        <p className={cn('flex items-center justify-center rounded-lg border text-muted-foreground text-sm', LIST_HEIGHT)}>
          {t('modelSharing.models.loading')}
        </p>
      ) : null}
      {models && providers.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5 text-muted-foreground text-sm">
          <span className="min-w-0 flex-1">{t('modelSharing.models.empty')}</span>
          <Button type="button" variant="outline" size="sm" onClick={onOpenModels}>
            {t('modelSharing.openModels')}
          </Button>
        </div>
      ) : null}
      {providers.length + gone.length > 0 ? (
        <div className={cn('flex flex-col overflow-hidden rounded-lg border', missing && 'border-destructive', searchable ? LIST_HEIGHT : LIST_MOST)}>
          {searchable ? (
            <div className="relative shrink-0 border-b">
              <SearchIcon aria-hidden className="pointer-events-none absolute start-3 top-2.5 size-3.5 text-muted-foreground" />
              <Input
                type="search"
                value={query}
                onChange={event => setQuery(event.target.value)}
                // Enter would make the invite.
                onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}
                placeholder={t('modelSharing.models.search')}
                aria-label={t('modelSharing.models.search')}
                className="h-[34px] rounded-b-none border-0 ps-[34px] text-sm shadow-none dark:bg-transparent"
                data-testid="model-sharing-search"
              />
            </div>
          ) : null}
          <div ref={listRef} className="relative min-h-0 flex-1 scroll-pt-7 overflow-y-auto px-1 pb-1" data-testid="model-sharing-list">
            {found.length + goneFound.length === 0 && wanted !== '' ? (
              <p role="status" className="px-2 py-6 text-center text-muted-foreground text-sm">{t('modelSharing.models.noMatch')}</p>
            ) : null}
            {found.map(provider => (
              <section key={provider.id} className="not-first:mt-1.5" data-testid={`model-sharing-provider-${provider.id}`}>
                <ProviderHead provider={provider} chosen={chosen} onChange={on => chooseAll(provider, on)} />
                <div data-testid={`model-sharing-under-${provider.id}`}>
                  {provider.models.map(rowOf)}
                  {share !== undefined && provider.models.some(model => model.router) ? (
                    <Note id={`${routerNoteId}-${provider.id}`}>{t('modelSharing.models.routerPrice')}</Note>
                  ) : null}
                  {holds(provider, 'local') ? <Note>{t('modelSharing.models.localNotice')}</Note> : null}
                  {holds(provider, 'oneAtATime') ? <Note>{t('modelSharing.models.oneAtATime')}</Note> : null}
                </div>
              </section>
            ))}
            {goneFound.length > 0 ? (
              <div className="pt-1">
                {goneFound.map(choice => (
                  <GoneRow key={`${choice.providerId}-${choice.modelId}`} choice={choice} onRemove={() => choose(choice, null)} />
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {providers.length > 0 && share !== undefined ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.description')}</p> : null}
      {missing ? <p role="alert" className="text-destructive text-xs" data-testid="model-sharing-needs-model">{t('modelSharing.invite.needsModel')}</p> : null}
    </div>
  )
}

/** Less in a low window, so that the rest of the dialog stays near. */
const LIST_HEIGHT = 'h-[min(18rem,45vh)]'
const LIST_MOST = 'max-h-[min(18rem,45vh)]'

/** Scrolls the list, and nothing around it, to the first of these rows: its provider's name on top if both fit. */
function showFirst(list: HTMLElement, keys: ReadonlySet<string>): void {
  const row = [...list.querySelectorAll<HTMLElement>('[data-row]')].find(one => keys.has(one.dataset.row!))
  const group = row?.closest('section')
  if (!row || !group) return
  // Offsets, which the opening dialog's scale does not change.
  const end = row.offsetTop + row.offsetHeight
  if (end <= list.clientHeight) return
  list.scrollTop = end - group.offsetTop <= list.clientHeight ? group.offsetTop : end - list.clientHeight / 2
}

const Note = ({ id, children }: { id?: string; children: ReactNode }) => (
  <p id={id} className="px-2 py-1 text-muted-foreground text-xs">{children}</p>
)

/** The small box of a row; the row around it is its label. */
function Tick({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  return (
    <span className="relative inline-flex size-3.5 shrink-0">
      <input
        type="checkbox"
        className={cn(
          'peer size-full cursor-pointer appearance-none rounded-[4px] border border-muted-foreground/60 bg-background outline-none transition-colors checked:border-primary checked:bg-primary focus-visible:focus-ring',
          className,
        )}
        {...props}
      />
      <CheckIcon aria-hidden strokeWidth={3} className="pointer-events-none absolute inset-0 m-auto size-2.5 text-primary-foreground opacity-0 peer-checked:opacity-100" />
    </span>
  )
}

const ROW = 'flex min-h-[30px] cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-sm transition-colors hover:bg-highlight-60'
/** Under the name of a row. */
const BELOW = 'ps-8 pe-2 pb-1 text-xs'

/** The provider as the model picker names it; with several models, all of them are ticked or cleared here. */
function ProviderHead({ provider, chosen, onChange }: { provider: Provider; chosen: readonly ModelChoice[]; onChange: (on: boolean) => void }) {
  const t = useT()
  const id = useId()
  const { models } = provider
  const all = models.every(model => chosen.some(choice => isOf(model, choice)))
  return (
    <div className="sticky top-0 z-10 flex h-7 items-center gap-1.5 bg-background px-2 text-muted-foreground text-xs">
      <ProviderIcon svg={provider.iconSvg} />
      <h3 id={id} className="min-w-0 flex-1 truncate font-medium" title={provider.label}>{provider.label}</h3>
      {models.length > 1 ? (
        <button
          type="button"
          aria-describedby={id}
          onClick={() => onChange(!all)}
          className="shrink-0 cursor-pointer rounded-sm px-1 outline-none transition-colors hover:text-foreground focus-visible:focus-ring"
          data-testid={`model-sharing-all-${provider.id}`}
        >
          {t(all ? 'modelSharing.models.clearAll' : 'modelSharing.models.selectAll')}
        </button>
      ) : null}
    </div>
  )
}

/** A model the share holds that cannot be read any more: it can only be taken out. */
function GoneRow({ choice: { providerId, modelId }, onRemove }: { choice: ModelChoice; onRemove: () => void }) {
  const t = useT()
  const id = useId()
  return (
    <div>
      <label className={ROW}>
        <Tick checked onChange={onRemove} aria-describedby={id} data-testid={`model-sharing-tick-${providerId}-${modelId}`} />
        <span className="min-w-0 flex-1 truncate" title={modelId}>{modelId}</span>
      </label>
      <div id={id} className={cn(BELOW, 'text-muted-foreground')}>{t('modelSharing.models.gone')}</div>
    </div>
  )
}

function ModelRow({
  model,
  choice,
  effortCapped,
  priced,
  priceNoteId,
  onChange,
}: {
  model: SharingModel
  choice: ModelChoice | null
  effortCapped: boolean
  /** Shows what its use is counted at. */
  priced: boolean
  /** What says how its use is counted, where the row shows no price. */
  priceNoteId?: string
  onChange: (choice: ModelChoice | null) => void
}) {
  const t = useT()
  const locale = useLocale()
  const id = useId()
  const { providerId, modelId } = model
  const key = rowKey(model)
  const notes = model.router || !priced ? [] : priceNotes(model.price, locale, t)
  return (
    <div data-row={key} data-testid={`model-sharing-model-${key}`}>
      <label className={ROW}>
        <Tick
          checked={choice !== null}
          onChange={event => onChange(event.target.checked ? { providerId, modelId, highestTier: null } : null)}
          aria-labelledby={`${id}-name`}
          aria-describedby={priced ? priceNoteId ?? (notes.length > 0 ? `${id}-about ${id}-notes` : `${id}-about`) : undefined}
          data-testid={`model-sharing-tick-${key}`}
        />
        <span id={`${id}-name`} className="min-w-0 flex-1 truncate" title={model.displayName}>{model.displayName}</span>
        {priced ? (
          <span id={`${id}-about`} className="max-w-3/5 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
            {model.router ? null : priceLine(model.price, locale, t)}
          </span>
        ) : null}
      </label>
      {notes.length > 0 ? (
        <div id={`${id}-notes`} className={cn(BELOW, 'text-muted-foreground tabular-nums')}>
          {notes.map(note => <div key={note}>{note}</div>)}
        </div>
      ) : null}
      {choice && effortCapped && needsHighestEffort(model) ? (
        <div className={cn('flex flex-wrap items-center gap-2', BELOW)}>
          <span>{t('modelSharing.models.maxEffort')}</span>
          <ChoiceSelect
            value={choice.highestTier ?? 'any'}
            label={t('modelSharing.models.maxEffort')}
            choices={[
              { value: 'any', label: t('modelSharing.models.maxEffortNone') },
              ...model.thinkingTiers.map(tier => ({ value: tier, label: effortTierName(t, tier) })),
            ]}
            onChange={tier => onChange({ ...choice, highestTier: tier === 'any' ? null : tier })}
            testId={`model-sharing-effort-${key}`}
          />
        </div>
      ) : null}
    </div>
  )
}
