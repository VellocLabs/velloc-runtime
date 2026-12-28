/**
 * Contract: the models a sharer shares (F-47): ticking them, their prices and
 * highest tiers as pure changes, and what a consumer sees of each. What a
 * model can do comes from a `ModelSource`, read again for every request.
 *
 * Security: an offer row names the model by an opaque id and its display name.
 * The provider, the model's own id and any price the sharer set stay here.
 */
import { THINKING_TIER_ORDER } from '../../../config/nexusModelConfig/providers/shared/listing'
import type { ModelShareOfferRow } from '../wire'
import { SHARED_MODELS_MAX, readPrice, type SharedModel, type ShareState } from './shareState'
import type { EffectivePrice, SharePrice } from './spending'
import type { Change, ShareContext } from './people'

/** Why a model cannot be shared. */
export type Unshareable = 'router' | 'shared_provider' | 'mod_hooks' | 'not_allowed' | 'not_set_up'

/** One model of a provider this person has set up. */
export type SharableModel = {
  providerId: string
  providerLabel: string
  modelId: string
  displayName: string
  contextLength: number
  maxOutputTokens: number
  defaultOutputTokens: number
  /** Lowest first. */
  thinkingTiers: readonly string[]
  defaultThinkingTier: string | null
  tools: boolean
  images: boolean
  pdfs: boolean
  listPrice: EffectivePrice | null
  /** Requests go to a server on this computer or its own network. */
  local: boolean
  /** The provider runs one reply at a time for this account. */
  oneAtATime: boolean
  unshareable: Unshareable | null
}

export type ModelSource = {
  /** This and `medianPrice` wait, once and a bounded time, for prices that are still to be downloaded; `find` never does. */
  list(): Promise<SharableModel[]>
  find(providerId: string, modelId: string): Promise<SharableModel | null>
  /** The median list price of the built-in models; null when none is known. */
  medianPrice(): Promise<SharePrice | null>
  /** False only when this person's saved providers are known and this one is not among them. */
  hasProvider(providerId: string): boolean
  /** `listener` runs after the saved providers changed; the result ends that. */
  onProvidersChanged(listener: () => void): () => void
}

/** The price a request pays, or null when the model has none at all. */
export function priceOf(model: SharedModel, facts: SharableModel): EffectivePrice | null {
  if (!model.ownPrice) return facts.listPrice ?? model.defaultPrice
  const { cacheWrite } = facts.listPrice ?? {}
  // A cache write follows the input price the sharer chose, by the list's own ratio.
  return cacheWrite !== undefined && facts.listPrice!.input > 0
    ? { ...model.ownPrice, cacheWrite: (model.ownPrice.input * cacheWrite) / facts.listPrice!.input }
    : model.ownPrice
}

const rank = (tier: string): number => (THINKING_TIER_ORDER as readonly string[]).indexOf(tier)

/** The tiers a consumer may use, lowest first. A cap below every tier of the model leaves the lowest. */
export function allowedTiers(state: Pick<ShareState, 'effortCapped'>, model: SharedModel, facts: SharableModel): readonly string[] {
  const highest = model.highestTier ?? (state.effortCapped ? facts.defaultThinkingTier : null)
  if (highest === null) return facts.thinkingTiers
  const within = facts.thinkingTiers.filter(tier => rank(tier) <= rank(highest))
  return within.length > 0 ? within : facts.thinkingTiers.slice(0, 1)
}

/**
 * The tier sent for the one asked: a higher one is lowered. Without a cap, none
 * asked or one the model does not have leaves the provider's own default; with
 * one, that default could be above it, so a tier is always named.
 */
export function tierFor(allowed: readonly string[], facts: SharableModel, asked: string | undefined): string | undefined {
  const capped = allowed.length < facts.thinkingTiers.length
  const wanted = asked !== undefined && facts.thinkingTiers.includes(asked) ? asked : capped ? facts.defaultThinkingTier : null
  if (wanted !== null && allowed.includes(wanted)) return wanted
  return wanted !== null || capped ? allowed[allowed.length - 1] : undefined
}

export function offerRow(state: ShareState, model: SharedModel, facts: SharableModel): ModelShareOfferRow {
  const tiers = allowedTiers(state, model, facts)
  const { listPrice } = facts
  return {
    row: model.row,
    displayName: facts.displayName,
    contextLength: facts.contextLength,
    maxOutputTokens: facts.maxOutputTokens,
    defaultOutputTokens: facts.defaultOutputTokens,
    thinkingTiers: tiers,
    defaultThinkingTier: tierFor(tiers, facts, facts.defaultThinkingTier ?? undefined) ?? null,
    tools: facts.tools,
    images: facts.images,
    pdfs: facts.pdfs,
    providerTools: false,
    effortCapped: tiers.length < facts.thinkingTiers.length,
    ...(model.ownPrice === null && listPrice
      ? { price: { input: listPrice.input, output: listPrice.output, cacheRead: listPrice.cacheRead } }
      : {}),
  }
}

export type SharedModelEdit = {
  providerId: string
  modelId: string
  shared?: boolean
  /** Null goes back to the default price. */
  ownPrice?: SharePrice | null
  highestTier?: string | null
}

/**
 * Ticks, unticks or changes one model. The first time it is ticked its list
 * price, or without one `medianPrice`, is recorded for when no list price can
 * be read.
 */
export function editSharedModel(
  state: ShareState,
  ctx: ShareContext,
  edit: SharedModelEdit,
  facts: SharableModel | null,
  medianPrice: SharePrice | null,
): Change<SharedModel> {
  const current = state.models.find(model => model.providerId === edit.providerId && model.modelId === edit.modelId)
  if (!facts && !current) return { ok: false, reason: 'not_found' }
  if (edit.shared && (!facts || facts.unshareable)) return { ok: false, reason: 'wrong_state' }
  if (edit.ownPrice && !readPrice(edit.ownPrice)) return { ok: false, reason: 'bad_value' }
  if (edit.highestTier && !facts?.thinkingTiers.includes(edit.highestTier)) return { ok: false, reason: 'bad_value' }
  if (!current && state.models.length >= SHARED_MODELS_MAX) return { ok: false, reason: 'bad_value' }
  const before: SharedModel = current ?? {
    row: ctx.random(16),
    providerId: edit.providerId,
    modelId: edit.modelId,
    shared: false,
    ownPrice: null,
    defaultPrice: null,
    highestTier: null,
  }
  const { listPrice } = facts ?? {}
  const standIn = listPrice ? { input: listPrice.input, output: listPrice.output, cacheRead: listPrice.cacheRead } : medianPrice
  const next: SharedModel = {
    ...before,
    shared: edit.shared ?? before.shared,
    ownPrice: edit.ownPrice === undefined ? before.ownPrice : edit.ownPrice && readPrice(edit.ownPrice),
    highestTier: edit.highestTier === undefined ? before.highestTier : edit.highestTier,
    defaultPrice: before.defaultPrice ?? (edit.shared ? standIn : null),
  }
  if (next.shared && facts && !priceOf(next, facts)) return { ok: false, reason: 'price_needed' }
  const models = current ? state.models.map(model => (model === current ? next : model)) : [...state.models, next]
  return { ok: true, state: { ...state, models }, value: next }
}

/**
 * Security: without the models of providers this person removed. A provider set
 * up later under the same id may be another account, which nobody chose to share.
 */
export function withoutRemovedProviders(state: ShareState, source: Pick<ModelSource, 'hasProvider'>): ShareState {
  const models = state.models.filter(model => source.hasProvider(model.providerId))
  return models.length === state.models.length ? state : { ...state, models }
}

/** A model a consumer may use now, with its facts and price. */
export type LiveModel = { model: SharedModel; facts: SharableModel; price: EffectivePrice }

export function liveModel(model: SharedModel, facts: SharableModel | null): LiveModel | null {
  if (!model.shared || !facts || facts.unshareable) return null
  const price = priceOf(model, facts)
  return price ? { model, facts, price } : null
}

/** The facts last read of every ticked model, for views that cannot wait. */
export type SharedModelView = {
  offer(): ModelShareOfferRow[]
  /** Reads the facts again; resolves true when a consumer sees something else than before. */
  refresh(): Promise<boolean>
}

export function createSharedModelView(state: () => ShareState, source: ModelSource): SharedModelView {
  let facts = new Map<string, SharableModel>()
  const offer = (): ModelShareOfferRow[] =>
    state().models.flatMap(model => {
      const live = liveModel(model, facts.get(model.row) ?? null)
      return live ? [offerRow(state(), model, live.facts)] : []
    })
  return {
    offer,
    async refresh() {
      const before = JSON.stringify(offer())
      const read = await Promise.all(
        state().models.filter(model => model.shared)
          .map(async model => [model.row, await source.find(model.providerId, model.modelId)] as const),
      )
      facts = new Map(read.flatMap(([row, found]) => (found ? [[row, found] as const] : [])))
      return JSON.stringify(offer()) !== before
    },
  }
}
