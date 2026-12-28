/**
 * Contract: which of this person's models one share holds, and up to which
 * effort (F-47). The list is their own picked models, read when it is shown,
 * and whatever the share holds beside them.
 */
import { useEffect, useId, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'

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
  const choose = (model: ModelKey, choice: ModelChoice | null): void => {
    const at = chosen.findIndex(one => isOf(model, one))
    if (at < 0) onChange(choice ? [...chosen, choice] : [...chosen])
    else onChange(choice ? chosen.with(at, choice) : chosen.toSpliced(at, 1))
  }
  const holds = (provider: Provider, what: 'local' | 'oneAtATime'): boolean =>
    provider.models.some(model => model[what] && chosen.some(choice => isOf(model, choice)))
  return (
    <div role="group" aria-labelledby={titleId} className="flex flex-col gap-1.5" data-testid="model-sharing-models">
      <div className="flex items-baseline justify-between gap-3">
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
      {able.length + gone.length > 0 ? (
        <div className="max-h-56 divide-y divide-border/60 overflow-y-auto rounded-md border">
          {able.map(provider => (
            <div key={provider.id} className="flex flex-col gap-2 px-3 py-2.5" data-testid={`model-sharing-provider-${provider.id}`}>
              <h3 className="text-muted-foreground text-xs">{provider.label}</h3>
              {provider.models.map(model => (
                <ModelRow
                  key={model.modelId}
                  model={model}
                  choice={chosen.find(one => isOf(model, one)) ?? null}
                  effortCapped={effortCapped}
                  onChange={choice => choose(model, choice)}
                />
              ))}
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
  onChange,
}: {
  model: SharingModel
  choice: ModelChoice | null
  effortCapped: boolean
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
        aria-describedby={`${id}-about`}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary"
        data-testid={`model-sharing-tick-${key}`}
      />
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block cursor-pointer break-words text-sm">{model.displayName}</label>
        <div id={`${id}-about`} className="text-muted-foreground text-xs">
          {model.unshareable !== null ? <div>{t(REASONS[model.unshareable])}</div> : null}
          <div>
            {model.router
              ? t('modelSharing.models.routerPrice')
              : `${priceLine(model.price, locale, t)} · ${t(model.listPrice ? 'modelSharing.models.listPrice' : 'modelSharing.models.defaultPrice')}`}
          </div>
        </div>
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
