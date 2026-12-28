/**
 * Contract: which of this person's models one share holds, and up to which
 * effort (F-47). The list is their own picked models, read when it is shown,
 * and whatever the share holds beside them.
 */
import { useEffect, useId, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'

import type { ModelChoice, SharableModel } from '../../modelShare/sharer/sharedModels'
import type { SharePrice } from '../../modelShare/sharer/spending'
import { effortTierName } from '../ComposerEffortPicker'
import { useLocale, useT } from '../i18n'
import { ChoiceSelect } from './parts'
import { priceLine } from './sharingFormat'
import type { ModelSharingConnection } from './useModelSharing'

/** One row of `modelSharing.listModels`; `price` is what its use is counted at. */
export type SharingModel = SharableModel & { price: SharePrice }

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
  const { providers, gone } = useMemo(() => ({
    providers: byProvider(models ?? []),
    gone: models ? chosen.filter(choice => !models.some(model => isOf(model, choice))) : [],
  }), [models, chosen])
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
      {models && providers.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border px-3 py-2.5 text-muted-foreground text-sm">
          <span className="min-w-0 flex-1">{t('modelSharing.models.empty')}</span>
          <Button type="button" variant="outline" size="sm" onClick={onOpenModels}>
            {t('modelSharing.openModels')}
          </Button>
        </div>
      ) : null}
      {providers.length + gone.length > 0 ? (
        <div className="max-h-56 divide-y divide-border/60 overflow-y-auto rounded-md border">
          {providers.map(provider => (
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
      {providers.length > 0 ? <p className="text-muted-foreground text-xs">{t('modelSharing.models.description')}</p> : null}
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
        onChange={event => onChange(event.target.checked ? { providerId, modelId, highestTier: null } : null)}
        aria-describedby={`${id}-about`}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary"
        data-testid={`model-sharing-tick-${key}`}
      />
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block cursor-pointer break-words text-sm">{model.displayName}</label>
        <div id={`${id}-about`} className="text-muted-foreground text-xs">
          <div>
            {model.router
              ? t('modelSharing.models.routerPrice')
              : `${priceLine(model.price, locale, t)} · ${t(model.listPrice ? 'modelSharing.models.listPrice' : 'modelSharing.models.defaultPrice')}`}
          </div>
        </div>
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
