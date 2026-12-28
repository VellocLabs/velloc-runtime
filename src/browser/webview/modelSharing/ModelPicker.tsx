/**
 * Contract: which of this person's models one share holds, and up to which
 * effort (F-47). The list is their own picked models, read when it is shown,
 * and whatever the share holds beside them.
 */
import { useEffect, useId, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

import type { ModelChoice, SharableModel, Unshareable } from '../../modelShare/sharer/sharedModels'
import type { SharePrice } from '../../modelShare/sharer/spending'
import { effortTierName } from '../ComposerEffortPicker'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { ChoiceSelect, Fold } from './parts'
import { priceLine } from './sharingFormat'
import type { ModelSharingConnection } from './useModelSharing'

/** One row of `modelSharing.listModels`; `price` is what its use is counted at. */
export type SharingModel = SharableModel & { price: SharePrice }

const REASONS: Record<Unshareable, MessageKey> = {
  shared_provider: 'modelSharing.models.reason.shared',
  mod_hooks: 'modelSharing.models.reason.plugin',
  not_allowed: 'modelSharing.models.reason.notShareable',
  not_set_up: 'modelSharing.models.reason.notConnected',
}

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
  onOpenModels,
}: {
  conn: ModelSharingConnection
  /** The share that is changed; absent for a new one. */
  share?: string
  chosen: readonly ModelChoice[]
  onChange: (chosen: ModelChoice[]) => void
  effortCapped: boolean
  onOpenModels: () => void
}) {
  const t = useT()
  const titleId = useId()
  const routerNoteId = useId()
  const { models, failed } = useSharingModels(conn, share)
  const { able, unable, gone } = useMemo(() => {
    const providers = byProvider(models ?? [])
    const isAble = (provider: Provider): boolean =>
      provider.models.some(model => model.unshareable === null || chosen.some(choice => isOf(model, choice)))
    // What keeps a model from being shared is always about its whole provider.
    return {
      able: providers.filter(isAble),
      unable: providers.filter(provider => !isAble(provider)),
      gone: models ? chosen.filter(choice => !models.some(model => isOf(model, choice))) : [],
    }
  }, [models, chosen])
  const [query, setQuery] = useState('')
  const wanted = query.trim().toLowerCase()
  // A text that is there can always be taken out again.
  const searchable = query !== '' || able.reduce((count, provider) => count + provider.models.length, 0) >= SEARCH_FROM
  const found = wanted === '' ? able : able.flatMap(provider => {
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
      return model.unshareable === null ? [{ providerId: model.providerId, modelId: model.modelId, highestTier: null }] : []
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
      <div className="mb-0.5 flex items-baseline justify-between gap-3">
        <span id={titleId} className="font-medium text-sm">{t('modelSharing.models.title')}</span>
        {chosen.length > 0 ? (
          <span className="text-muted-foreground text-xs" data-testid="model-sharing-chosen">
            {chosen.length === 1 ? t('modelSharing.models.chosenOne') : t('modelSharing.models.chosen', { count: chosen.length })}
          </span>
        ) : null}
      </div>
      {failed ? <p role="alert" className="text-destructive text-xs">{t('modelSharing.actionFailed')}</p> : null}
      {!models && !failed ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.loading')}</p> : null}
      {models && able.length === 0 ? (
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
          className="h-8"
          data-testid="model-sharing-search"
        />
      ) : null}
      {able.length + gone.length > 0 ? (
        <div className="max-h-64 divide-y divide-border/60 overflow-y-auto rounded-md border md:max-h-[19rem]">
          {found.length === 0 && wanted !== '' ? (
            <p className="px-3 py-2.5 text-muted-foreground text-sm">{t('modelSharing.models.noMatch')}</p>
          ) : null}
          {found.map(provider => (
            <div key={provider.id} className="flex flex-col gap-2 px-3 py-2.5" data-testid={`model-sharing-provider-${provider.id}`}>
              <ProviderHead provider={provider} chosen={chosen} onChange={on => chooseAll(provider, on)} />
              {provider.models.map(model => (
                <ModelRow
                  key={model.modelId}
                  model={model}
                  choice={chosen.find(one => isOf(model, one)) ?? null}
                  effortCapped={effortCapped}
                  priceNoteId={model.router ? `${routerNoteId}-${provider.id}` : undefined}
                  onChange={choice => choose(model, choice)}
                />
              ))}
              {provider.models.some(model => model.router) ? (
                <p id={`${routerNoteId}-${provider.id}`} className="text-muted-foreground text-xs">{t('modelSharing.models.routerPrice')}</p>
              ) : null}
              {holds(provider, 'local') ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.localNotice')}</p> : null}
              {holds(provider, 'oneAtATime') ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.oneAtATime')}</p> : null}
            </div>
          ))}
          {gone.map(choice => (
            <GoneRow key={`${choice.providerId}-${choice.modelId}`} choice={choice} onRemove={() => choose(choice, null)} />
          ))}
        </div>
      ) : null}
      {able.length > 0 ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.description')}</p> : null}
      {unable.length > 0 ? (
        <Fold title={t('modelSharing.models.unavailableTitle', { count: unable.length })} testId="model-sharing-unavailable">
          <div className="flex flex-col gap-2 text-xs">
            {unable.map(provider => (
              <div key={provider.id}>
                <div className="font-medium">{provider.label}</div>
                <div className="text-muted-foreground">{t(REASONS[provider.models[0]!.unshareable!])}</div>
              </div>
            ))}
          </div>
        </Fold>
      ) : null}
    </div>
  )
}

/** The provider's name; with several models it ticks them all, or none. */
function ProviderHead({ provider, chosen, onChange }: { provider: Provider; chosen: readonly ModelChoice[]; onChange: (on: boolean) => void }) {
  const id = useId()
  const tickable = provider.models.filter(model => model.unshareable === null)
  const ticked = tickable.filter(model => chosen.some(choice => isOf(model, choice))).length
  const all = ticked === tickable.length
  if (tickable.length < 2) return <h3 className="font-medium text-muted-foreground text-xs">{provider.label}</h3>
  return (
    <div className="flex items-center gap-2.5">
      <input
        id={id}
        type="checkbox"
        checked={all}
        ref={box => { if (box) box.indeterminate = ticked > 0 && !all }}
        onChange={() => onChange(!all)}
        className="size-4 shrink-0 cursor-pointer accent-primary"
        data-testid={`model-sharing-all-${provider.id}`}
      />
      <h3 className="min-w-0 flex-1 font-medium text-muted-foreground text-xs">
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
    <div className="flex items-start gap-2.5 px-3 py-2.5">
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
  priceNoteId,
  onChange,
}: {
  model: SharingModel
  choice: ModelChoice | null
  effortCapped: boolean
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
    <div className="flex items-start gap-2.5" data-testid={`model-sharing-model-${key}`}>
      <input
        id={id}
        type="checkbox"
        checked={choice !== null}
        // One that cannot be used any more can still be taken out.
        disabled={model.unshareable !== null && !choice}
        onChange={event => onChange(event.target.checked ? { providerId, modelId, highestTier: null } : null)}
        aria-describedby={`${model.unshareable !== null ? `${id}-why ` : ''}${priceNoteId ?? `${id}-about`}`}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary"
        data-testid={`model-sharing-tick-${key}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <label htmlFor={id} className="min-w-0 cursor-pointer break-words text-sm">{model.displayName}</label>
          <span id={`${id}-about`} className="text-muted-foreground text-xs tabular-nums">
            {model.router ? null : priceLine(model.price, model.listPrice === null, locale, t)}
          </span>
        </div>
        {model.unshareable !== null ? <p id={`${id}-why`} className="text-muted-foreground text-xs">{t(REASONS[model.unshareable])}</p> : null}
        {choice && effortCapped && model.unshareable === null && needsHighestEffort(model) ? (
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
