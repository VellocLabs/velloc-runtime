/**
 * Contract: which of this person's models one share holds, and up to which
 * effort (F-47). The list is their own picked models, read when it is shown,
 * and whatever the share holds beside them.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

import type { ModelChoice, SharableModel } from '../../modelShare/sharer/sharedModels'
import type { ModelPrice } from '../../modelShare/bill/price'
import { effortTierName } from '../ComposerEffortPicker'
import { useLocale, useT } from '../i18n'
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

const isOf = (model: ModelKey, choice: ModelChoice): boolean =>
  model.providerId === choice.providerId && model.modelId === choice.modelId

/** Several efforts and none of them recommended: the row says how high it may go. */
const needsHighestEffort = (model: SharingModel): boolean =>
  model.defaultThinkingTier === null && model.thinkingTiers.length > 1

/** So many models or more can be searched. */
const SEARCH_FROM = 9

type Provider = { id: string; label: string; models: SharingModel[] }

function byProvider(models: readonly SharingModel[]): Provider[] {
  const providers = new Map<string, Provider>()
  for (const model of models) {
    const provider = providers.get(model.providerId) ?? { id: model.providerId, label: model.providerLabel, models: [] }
    provider.models.push(model)
    providers.set(model.providerId, provider)
  }
  return [...providers.values()]
}

export function ModelPicker({
  conn,
  share,
  chosen,
  onChange,
  effortCapped,
  suggested = null,
  missing = false,
  onOpenModels,
}: {
  conn: ModelSharingConnection
  /** The share that is changed, which shows what each model is counted at; absent for a new one. */
  share?: string
  /** Ticked from the start in a new share, when it can be shared. */
  suggested?: ModelKey | null
  /** None is ticked, and one has to be. */
  missing?: boolean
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
    providers: byProvider(models ?? []),
    gone: models ? chosen.filter(choice => !models.some(model => isOf(model, choice))) : [],
  }), [models, chosen])
  // The list comes once; what is ticked by then or later is the person's own choice.
  const offered = useRef(false)
  useEffect(() => {
    if (!models || offered.current) return
    offered.current = true
    const start = suggested && share === undefined && chosen.length === 0
      ? models.find(model => model.providerId === suggested.providerId && model.modelId === suggested.modelId)
      : undefined
    if (start) onChange([{ providerId: start.providerId, modelId: start.modelId, highestTier: null }])
  }, [models, suggested, share, chosen, onChange])
  const [query, setQuery] = useState('')
  const wanted = query.trim().toLowerCase()
  const searchable = providers.reduce((count, provider) => count + provider.models.length, 0) >= SEARCH_FROM
  const found = wanted === '' ? providers : providers.flatMap(provider => {
    if (provider.label.toLowerCase().includes(wanted)) return [provider]
    const matching = provider.models.filter(model => `${model.displayName}\n${model.modelId}`.toLowerCase().includes(wanted))
    return matching.length > 0 ? [{ ...provider, models: matching }] : []
  })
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
  return (
    <div role="group" aria-labelledby={titleId} className="flex min-w-0 flex-col gap-1.5" data-testid="model-sharing-models">
      <div className="flex items-baseline justify-between gap-3">
        <span id={titleId} className="font-semibold text-sm">{t('modelSharing.models.title')}</span>
        {chosen.length > 1 ? (
          <span className="text-muted-foreground text-xs" data-testid="model-sharing-chosen">
            {t('modelSharing.models.chosen', { count: chosen.length })}
          </span>
        ) : null}
      </div>
      {failed ? <p role="alert" className="text-destructive text-xs">{t('modelSharing.actionFailed')}</p> : null}
      {!models && !failed ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.loading')}</p> : null}
      {models && providers.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border px-3 py-2.5 text-muted-foreground text-sm">
          <span className="min-w-0 flex-1">{t('modelSharing.models.empty')}</span>
          <Button type="button" variant="outline" size="sm" onClick={onOpenModels}>
            {t('modelSharing.openModels')}
          </Button>
        </div>
      ) : null}
      {searchable ? (
        <Input
          type="search"
          value={query}
          onChange={event => setQuery(event.target.value)}
          // Enter would make the invite.
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}
          placeholder={t('modelSharing.models.search')}
          aria-label={t('modelSharing.models.search')}
          className="h-8 shrink-0"
          data-testid="model-sharing-search"
        />
      ) : null}
      {providers.length + gone.length > 0 ? (
        <div
          className="max-h-72 overflow-y-auto rounded-[14px] border px-3 py-1"
          data-testid="model-sharing-list"
        >
          {found.length === 0 && wanted !== '' ? (
            <p className="py-2 text-muted-foreground text-sm">{t('modelSharing.models.noMatch')}</p>
          ) : null}
          {found.map(provider => (
            <div key={provider.id} className="flex flex-col" data-testid={`model-sharing-provider-${provider.id}`}>
              <ProviderHead provider={provider} chosen={chosen} onChange={on => chooseAll(provider, on)} />
              <div className="flex flex-col" data-testid={`model-sharing-under-${provider.id}`}>
                {provider.models.map(model => (
                  <ModelRow
                    key={model.modelId}
                    model={model}
                    choice={chosen.find(one => isOf(model, one)) ?? null}
                    effortCapped={effortCapped}
                    priced={share !== undefined}
                    priceNoteId={share !== undefined && model.router ? `${routerNoteId}-${provider.id}` : undefined}
                    onChange={choice => choose(model, choice)}
                  />
                ))}
                {share !== undefined && provider.models.some(model => model.router) ? (
                  <p id={`${routerNoteId}-${provider.id}`} className="text-muted-foreground text-xs">{t('modelSharing.models.routerPrice')}</p>
                ) : null}
                {holds(provider, 'local') ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.localNotice')}</p> : null}
                {holds(provider, 'oneAtATime') ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.oneAtATime')}</p> : null}
              </div>
            </div>
          ))}
          {gone.map(choice => (
            <GoneRow key={`${choice.providerId}-${choice.modelId}`} choice={choice} onRemove={() => choose(choice, null)} />
          ))}
        </div>
      ) : null}
      {providers.length > 0 && share !== undefined ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.description')}</p> : null}
      {missing ? <p role="alert" className="text-destructive text-xs" data-testid="model-sharing-needs-model">{t('modelSharing.invite.needsModel')}</p> : null}
    </div>
  )
}

/** From how many models of one provider a box ticks them all. */
const TICK_ALL_FROM = 4

/** The provider's name; with many models it ticks them all, or none. */
function ProviderHead({ provider, chosen, onChange }: { provider: Provider; chosen: readonly ModelChoice[]; onChange: (on: boolean) => void }) {
  const id = useId()
  const { models } = provider
  const ticked = models.filter(model => chosen.some(choice => isOf(model, choice))).length
  const all = ticked === models.length
  if (models.length < TICK_ALL_FROM) return <h3 className="break-words pt-1.5 text-muted-foreground text-xs">{provider.label}</h3>
  return (
    <div className="flex items-center justify-between gap-2 pt-1.5">
      <input
        id={id}
        type="checkbox"
        checked={all}
        ref={box => { if (box) box.indeterminate = ticked > 0 && !all }}
        onChange={() => onChange(!all)}
        className="order-last size-3.5 shrink-0 cursor-pointer accent-primary"
        data-testid={`model-sharing-all-${provider.id}`}
      />
      <h3 className="min-w-0 flex-1 text-muted-foreground text-xs">
        <label htmlFor={id} className="block cursor-pointer truncate">{provider.label}</label>
      </h3>
    </div>
  )
}

/** A model the share holds that cannot be read any more: it can only be taken out. */
function GoneRow({ choice: { providerId, modelId }, onRemove }: { choice: ModelChoice; onRemove: () => void }) {
  const t = useT()
  const id = useId()
  return (
    <div className="flex items-start gap-2 py-[5px]">
      <input
        id={id}
        type="checkbox"
        checked
        onChange={onRemove}
        aria-describedby={`${id}-about`}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary"
        data-testid={`model-sharing-tick-${providerId}-${modelId}`}
      />
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block cursor-pointer break-words text-sm">{modelId}</label>
        <div id={`${id}-about`} className="text-muted-foreground text-xs">{t('modelSharing.models.gone')}</div>
      </div>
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
  const key = `${providerId}-${modelId}`
  return (
    <div className="flex items-start gap-2 py-[5px]" data-testid={`model-sharing-model-${key}`}>
      <input
        id={id}
        type="checkbox"
        checked={choice !== null}
        onChange={event => onChange(event.target.checked ? { providerId, modelId, highestTier: null } : null)}
        aria-describedby={priced ? priceNoteId ?? `${id}-about ${id}-notes` : undefined}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary"
        data-testid={`model-sharing-tick-${key}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-x-3">
          <label htmlFor={id} className="min-w-0 cursor-pointer break-words text-sm">{model.displayName}</label>
          {priced ? (
            <span id={`${id}-about`} className="max-w-3/5 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
              {model.router ? null : priceLine(model.price, locale, t)}
            </span>
          ) : null}
        </div>
        {model.router || !priced ? null : (
          <div id={`${id}-notes`} className="text-muted-foreground text-xs tabular-nums">
            {priceNotes(model.price, locale, t).map(note => <div key={note}>{note}</div>)}
          </div>
        )}
        {choice && effortCapped && needsHighestEffort(model) ? (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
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
    </div>
  )
}
