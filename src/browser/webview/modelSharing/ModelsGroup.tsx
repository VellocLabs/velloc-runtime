/**
 * Contract: which of this person's models are shared, at what price and up to
 * which effort (F-47). The list is their own picked models, read again when
 * something about them changed.
 */
import { useCallback, useEffect, useId, useMemo, useState, type RefObject } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { SharableModel, Unshareable } from '../../modelShare/sharer/sharedModels'
import type { SharerView } from '../../modelShare/sharer/sharerView'
import type { SharePrice } from '../../modelShare/sharer/spending'
import { effortTierName } from '../ComposerEffortPicker'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { SettingsCard, SettingsSection } from '../settings/SettingsSubpageLayout'
import { ActFailure, AmountField, ChoiceSelect, Fold } from './parts'
import { priceLine, pricePer } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

/** One row of `modelSharing.listModels`. */
export type SharingModel = SharableModel & {
  shared: boolean
  ownPrice: SharePrice | null
  /** The stand-in price noted when it was ticked. */
  defaultPrice: SharePrice | null
  highestTier: string | null
}
export type SharingModels = { models: SharingModel[]; medianPrice: SharePrice | null }

const REASONS: Record<Unshareable, MessageKey> = {
  router: 'modelSharing.models.reason.router',
  shared_provider: 'modelSharing.models.reason.shared',
  mod_hooks: 'modelSharing.models.reason.plugin',
  not_allowed: 'modelSharing.models.reason.notShareable',
  not_set_up: 'modelSharing.models.reason.notConnected',
}

/** The list, null until read. `about` is any value whose change means it may be out of date; null while the runtime cannot answer. */
export function useSharingModels(conn: ModelSharingConnection, about: string | null): { list: SharingModels | null; reload: () => void; failed: boolean } {
  const [list, setList] = useState<SharingModels | null>(null)
  const [failed, setFailed] = useState(false)
  const [asked, setAsked] = useState(0)
  const reload = useCallback(() => setAsked(count => count + 1), [])
  useEffect(() => {
    if (about === null) return
    let live = true
    conn.request<SharingModels>('modelSharing.listModels', {}).then(
      read => {
        if (!live) return
        setList(read)
        setFailed(false)
      },
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [conn, about, asked])
  return { list, reload, failed }
}

/** Shared, with several efforts and none of them recommended: the row says how high it may go. */
export const needsHighestEffort = (model: SharingModel): boolean =>
  model.shared && model.unshareable === null && model.defaultThinkingTier === null && model.thinkingTiers.length > 1

/** What the model costs now, and what it would cost without a price of the person's own. */
function pricesOf(model: SharingModel, median: SharePrice | null): { now: SharePrice | null; default: SharePrice | null; kind: MessageKey } {
  const fallback = model.listPrice ?? median
  return {
    now: model.ownPrice ?? model.listPrice ?? (model.shared ? model.defaultPrice : null) ?? median,
    default: fallback,
    kind: model.ownPrice
      ? 'modelSharing.models.yourPrice'
      : model.listPrice ? 'modelSharing.models.listPrice' : 'modelSharing.models.defaultPrice',
  }
}

const samePrice = (a: SharePrice | null, b: SharePrice | null): boolean =>
  a === b || (!!a && !!b && a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead)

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

export function ModelsGroup({
  sharing,
  conn,
  list,
  reload,
  failed: unread,
  firstRef,
  onOpenModels,
}: {
  sharing: SharerView
  conn: ModelSharingConnection
  list: SharingModels | null
  reload: () => void
  failed: boolean
  /** The first checkbox, where "Choose models" leads. */
  firstRef: RefObject<HTMLInputElement | null>
  onOpenModels: () => void
}) {
  const t = useT()
  const { act, failed } = useSharingAct(conn, true)
  const [pricing, setPricing] = useState<SharingModel | null>(null)
  const { able, unable } = useMemo(() => {
    const providers = byProvider(list?.models ?? [])
    // What keeps a model from being shared is always about its whole provider.
    return {
      able: providers.filter(provider => provider.models.some(model => model.unshareable === null)),
      unable: providers.filter(provider => provider.models.every(model => model.unshareable !== null)),
    }
  }, [list])
  const refusing = new Set(sharing.attention.flatMap(item => (item.kind === 'provider' ? [item.id] : [])))
  const change = async (model: SharingModel, edit: object): Promise<void> => {
    await act('setModel', { providerId: model.providerId, modelId: model.modelId, ...edit })
    reload()
  }
  let first = true
  return (
    <SettingsSection
      title={t('modelSharing.models.title')}
      description={t('modelSharing.models.description')}
      actions={
        sharing.models > 0 ? (
          <span className="text-muted-foreground text-xs" data-testid="model-sharing-chosen">
            {sharing.models === 1 ? t('modelSharing.models.chosenOne') : t('modelSharing.models.chosen', { count: sharing.models })}
          </span>
        ) : null
      }
      className="mt-0"
      testId="model-sharing-models"
    >
      <ActFailure failed={failed ?? (unread ? 'unreachable' : null)} sharing={sharing} />
      {list && able.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border/70 bg-card px-4 py-3.5 text-muted-foreground text-sm">
          <span className="min-w-0 flex-1">{t('modelSharing.models.empty')}</span>
          <Button variant="outline" size="sm" onClick={onOpenModels}>
            {t('modelSharing.openModels')}
          </Button>
        </div>
      ) : null}
      {able.length > 0 ? (
        <SettingsCard>
          {able.map(provider => (
            <div key={provider.id} className="flex flex-col gap-2 px-4 py-3" data-testid={`model-sharing-provider-${provider.id}`}>
              <h3 className="font-medium text-sm">{provider.label}</h3>
              {provider.models.map(model => {
                const ref = first ? firstRef : undefined
                first = false
                return (
                  <ModelRow
                    key={model.modelId}
                    model={model}
                    median={list!.medianPrice}
                    effortCapped={sharing.rules.effortCapped}
                    inputRef={ref}
                    onChange={edit => void change(model, edit)}
                    onPrice={() => setPricing(model)}
                  />
                )
              })}
              {refusing.has(provider.id) ? (
                <p className="text-warning text-xs">{t('modelSharing.upstreamProblem', { name: provider.label })}</p>
              ) : null}
              {provider.models.some(model => model.shared && model.local) ? (
                <p className="text-muted-foreground text-xs">{t('modelSharing.models.localNotice')}</p>
              ) : null}
              {provider.models.some(model => model.shared && model.oneAtATime) ? (
                <p className="text-muted-foreground text-xs">{t('modelSharing.models.oneAtATime')}</p>
              ) : null}
            </div>
          ))}
        </SettingsCard>
      ) : null}
      {unable.length > 0 ? (
        <Fold title={t('modelSharing.models.unavailableTitle', { count: unable.length })} testId="model-sharing-unavailable">
          <SettingsCard>
            {unable.map(provider => (
              <div key={provider.id} className="flex flex-col gap-0.5 px-4 py-3 text-sm">
                <span className="font-medium">{provider.label}</span>
                <span className="text-muted-foreground">{t(REASONS[provider.models[0]!.unshareable!])}</span>
              </div>
            ))}
          </SettingsCard>
        </Fold>
      ) : null}
      {pricing ? (
        <PriceDialog
          model={pricing}
          median={list?.medianPrice ?? null}
          onClose={() => setPricing(null)}
          onSave={ownPrice => {
            setPricing(null)
            void change(pricing, { ownPrice })
          }}
        />
      ) : null}
    </SettingsSection>
  )
}

function ModelRow({
  model,
  median,
  effortCapped,
  inputRef,
  onChange,
  onPrice,
}: {
  model: SharingModel
  median: SharePrice | null
  effortCapped: boolean
  inputRef?: RefObject<HTMLInputElement | null>
  onChange: (edit: object) => void
  onPrice: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const id = useId()
  const price = pricesOf(model, median)
  const key = `${model.providerId}-${model.modelId}`
  return (
    <div className="flex items-start gap-2.5" data-testid={`model-sharing-model-${key}`}>
      <input
        ref={inputRef}
        type="checkbox"
        checked={model.shared}
        disabled={model.unshareable !== null}
        onChange={event => onChange({ shared: event.target.checked })}
        aria-label={t('modelSharing.models.shareAria', { model: model.displayName })}
        aria-describedby={id}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary"
        data-testid={`model-sharing-tick-${key}`}
      />
      <div className="min-w-0 flex-1">
        <div className="break-words text-sm">{model.displayName}</div>
        <div id={id} className="text-muted-foreground text-xs">
          {model.unshareable !== null ? <div>{t(REASONS[model.unshareable])}</div> : null}
          {price.now ? <div>{priceLine(price.now, locale, t)}</div> : null}
          <div>{t(price.kind)}</div>
        </div>
        {effortCapped && needsHighestEffort(model) ? (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <span>{t('modelSharing.models.maxEffort')}</span>
            <ChoiceSelect
              value={model.highestTier ?? 'any'}
              label={t('modelSharing.models.maxEffort')}
              choices={[
                { value: 'any', label: t('modelSharing.models.maxEffortNone') },
                ...model.thinkingTiers.map(tier => ({ value: tier, label: effortTierName(t, tier) })),
              ]}
              onChange={tier => onChange({ highestTier: tier === 'any' ? null : tier })}
              testId={`model-sharing-effort-${key}`}
            />
          </div>
        ) : null}
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0"
        onClick={onPrice}
        aria-label={t('modelSharing.models.editPriceAria', { model: model.displayName })}
        data-testid={`model-sharing-price-${key}`}
      >
        {t('modelSharing.models.editPrice')}
      </Button>
    </div>
  )
}

const FIELDS = [
  ['input', 'modelSharing.models.priceInput'],
  ['output', 'modelSharing.models.priceOutput'],
  ['cacheRead', 'modelSharing.models.priceCacheRead'],
] as const satisfies ReadonlyArray<readonly [keyof SharePrice, MessageKey]>

const PRICE_MAX = 100_000
const priceIn = (text: string): number | null => {
  const value = Number(text.trim().replace(',', '.'))
  return text.trim() !== '' && Number.isFinite(value) && value >= 0 && value <= PRICE_MAX ? value : null
}

function PriceDialog({
  model,
  median,
  onClose,
  onSave,
}: {
  model: SharingModel
  median: SharePrice | null
  onClose: () => void
  /** Null goes back to the default price. */
  onSave: (price: SharePrice | null) => void
}) {
  const t = useT()
  const locale = useLocale()
  const prices = pricesOf(model, median)
  const [draft, setDraft] = useState(() => {
    const text = (field: keyof SharePrice): string => (prices.now ? String(prices.now[field]) : '')
    return { input: text('input'), output: text('output'), cacheRead: text('cacheRead') }
  })
  const read = { input: priceIn(draft.input), output: priceIn(draft.output), cacheRead: priceIn(draft.cacheRead) }
  const complete = read.input !== null && read.output !== null && read.cacheRead !== null ? (read as SharePrice) : null
  const { listPrice } = model
  const below = !!complete && !!listPrice && FIELDS.some(([field]) => complete[field] < listPrice[field])
  const free = !!complete && FIELDS.every(([field]) => complete[field] === 0)
  const noted = model.ownPrice ?? (model.shared && !listPrice ? model.defaultPrice : null)
  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent data-testid="model-sharing-price-dialog">
        <form
          className="flex flex-col gap-4"
          onSubmit={event => {
            event.preventDefault()
            if (complete) onSave(complete)
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('modelSharing.models.priceTitle', { model: model.displayName })}</DialogTitle>
            <DialogDescription>{t('modelSharing.models.priceBody')}</DialogDescription>
          </DialogHeader>
          {FIELDS.map(([field, label]) => (
            <AmountField
              key={field}
              label={t(label)}
              value={draft[field]}
              onChange={text => setDraft(current => ({ ...current, [field]: text }))}
              invalid={read[field] === null ? t('modelSharing.models.priceInvalid') : null}
              testId={`model-sharing-price-${field}`}
            />
          ))}
          {listPrice ? (
            <p className="text-muted-foreground text-xs">
              {t('modelSharing.models.priceListReference', {
                input: pricePer(listPrice.input, locale),
                output: pricePer(listPrice.output, locale),
                cacheRead: pricePer(listPrice.cacheRead, locale),
              })}
            </p>
          ) : null}
          {free ? (
            <p className="text-warning text-xs">{t('modelSharing.models.priceZeroNote')}</p>
          ) : below ? (
            <p className="text-warning text-xs">{t('modelSharing.models.priceBelowListNote')}</p>
          ) : null}
          <DialogFooter>
            {noted && !samePrice(noted, prices.default) ? (
              <Button type="button" variant="ghost" size="sm" className="sm:me-auto" onClick={() => onSave(null)} data-testid="model-sharing-price-reset">
                {t('modelSharing.models.priceReset')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t('modelSharing.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!complete} data-testid="model-sharing-price-save">
              {t('modelSharing.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
