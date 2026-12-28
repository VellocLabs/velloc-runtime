/**
 * Contract: the models of a share (F-47): choosing them and their highest
 * tiers, and what a consumer sees of each. What a
 * model can do comes from a `ModelSource`, read again for every request.
 *
 * Security: an offer row names the model by an opaque id and its display name.
 * The provider and the model's own id stay here.
 */
import { THINKING_TIER_ORDER } from '../../../config/nexusModelConfig/providers/shared/listing'
import type { ModelShareOfferRow } from '../wire'
import { SHARED_MODELS_MAX, type SharedModel, type ShareRules, type ShareState } from './shareState'
import { DEFAULT_PRICE, type EffectivePrice } from './spending'
import type { ChangeRefusal, ShareContext } from './people'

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
  /** The provider is a router: it sends each request through another provider. */
  router: boolean
  /** The provider runs one reply at a time for this account. */
  oneAtATime: boolean
}

/** The models this person can use themselves; those someone else shares with them are not among them. */
export type ModelSource = {
  /** Waits, once and a bounded time, for prices that are still to be downloaded; `find` never does. */
  list(): Promise<SharableModel[]>
  find(providerId: string, modelId: string): Promise<SharableModel | null>
  /** The providers a shared request to this router may go to. */
  membersOf(routerId: string): Promise<ReadonlySet<string>>
  /** What a model a router sent to is counted at. */
  priceAt(providerId: string, modelId: string): Promise<EffectivePrice>
  /** False only when this person's saved providers are known and this one is not among them. */
  hasProvider(providerId: string): boolean
  /** `listener` runs after the saved providers changed; the result ends that. */
  onProvidersChanged(listener: () => void): () => void
  /** `listener` runs after what the models can do may have changed, possibly many times in a row; the result ends that. */
  onModelsChanged(listener: () => void): () => void
}

/** The price a model's use is counted at. */
export const priceOf = (facts: SharableModel): EffectivePrice => facts.listPrice ?? DEFAULT_PRICE

const rank = (tier: string): number => (THINKING_TIER_ORDER as readonly string[]).indexOf(tier)

/** The tiers a consumer may use, lowest first. A cap below every tier of the model leaves the lowest. */
export function allowedTiers(share: Pick<ShareRules, 'effortCapped'>, model: SharedModel, facts: SharableModel): readonly string[] {
  const highest = model.highestTier ?? (share.effortCapped ? facts.defaultThinkingTier : null)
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

/** Contract: the consumer's app keeps its conversations below this; a longer request is not refused, only counted. */
export const windowFor = ({ windowLimit }: Pick<ShareRules, 'windowLimit'>, { contextLength }: Pick<SharableModel, 'contextLength'>): number =>
  windowLimit === 0 ? contextLength : Math.min(windowLimit, contextLength)

export function offerRow(share: ShareRules, model: SharedModel, facts: SharableModel): ModelShareOfferRow {
  const tiers = allowedTiers(share, model, facts)
  const { listPrice } = facts
  return {
    row: model.row,
    displayName: facts.displayName,
    contextLength: windowFor(share, facts),
    maxOutputTokens: facts.maxOutputTokens,
    defaultOutputTokens: facts.defaultOutputTokens,
    thinkingTiers: tiers,
    defaultThinkingTier: tierFor(tiers, facts, facts.defaultThinkingTier ?? undefined) ?? null,
    tools: facts.tools,
    images: facts.images,
    pdfs: facts.pdfs,
    providerTools: false,
    effortCapped: tiers.length < facts.thinkingTiers.length,
    billed: facts.router ? null : priceOf(facts),
    ...(listPrice
      ? { price: { input: listPrice.input, output: listPrice.output, cacheRead: listPrice.cacheRead } }
      : {}),
  }
}

export type ModelChoice = Pick<SharedModel, 'providerId' | 'modelId' | 'highestTier'>

const same = (a: ModelChoice, b: ModelChoice): boolean => a.providerId === b.providerId && a.modelId === b.modelId

/** Why `chosen` cannot be what a share holds, or null. One it holds already may stay when it cannot be used now. */
export async function choiceProblem(
  source: Pick<ModelSource, 'find'>,
  chosen: readonly ModelChoice[],
  current: readonly SharedModel[],
): Promise<ChangeRefusal | null> {
  if (chosen.length === 0 || chosen.length > SHARED_MODELS_MAX) return 'bad_value'
  if (chosen.some((choice, index) => chosen.findIndex(other => same(other, choice)) !== index)) return 'bad_value'
  for (const choice of chosen) {
    const held = current.find(model => same(model, choice))
    if (held && held.highestTier === choice.highestTier) continue
    const facts = await source.find(choice.providerId, choice.modelId)
    if (!held && !facts) return 'wrong_state'
    if (choice.highestTier !== null && !facts?.thinkingTiers.includes(choice.highestTier)) return 'bad_value'
  }
  return null
}

/** `chosen` as the models of a share. One it holds already keeps its row, so nobody has to pick it again. */
export const modelsFrom = (ctx: ShareContext, chosen: readonly ModelChoice[], current: readonly SharedModel[]): SharedModel[] =>
  chosen.map(({ providerId, modelId, highestTier }) => ({
    row: current.find(model => same(model, { providerId, modelId, highestTier }))?.row ?? ctx.random(16),
    providerId,
    modelId,
    highestTier,
  }))

/**
 * Security: without the models of providers this person removed. A provider set
 * up later under the same id may be another account, which nobody chose to share.
 */
export function withoutRemovedProviders(state: ShareState, source: Pick<ModelSource, 'hasProvider'>): ShareState {
  const kept = (model: SharedModel): boolean => source.hasProvider(model.providerId)
  if (state.invites.every(invite => !invite.rules || invite.rules.models.every(kept))) return state
  return {
    ...state,
    invites: state.invites.map(invite =>
      invite.rules ? { ...invite, rules: { ...invite.rules, models: invite.rules.models.filter(kept) } } : invite),
  }
}

/** A model a consumer may use now, with its facts and price. */
export type LiveModel = { model: SharedModel; facts: SharableModel; price: EffectivePrice }

export function liveModel(model: SharedModel, facts: SharableModel | null): LiveModel | null {
  if (!facts) return null
  return { model, facts, price: priceOf(facts) }
}

/** The facts last read of every model of every share, for views that cannot wait. */
export type SharedModelView = {
  offer(share: ShareRules): ModelShareOfferRow[]
  /** Reads the facts again; resolves true when a consumer sees something else than before. */
  refresh(): Promise<boolean>
}

export function createSharedModelView(state: () => ShareState, source: ModelSource): SharedModelView {
  const facts = new Map<string, SharableModel>()
  let started = 0
  let kept = 0
  const keyOf = (model: SharedModel): string => JSON.stringify([model.providerId, model.modelId])
  const shares = (): ShareRules[] => state().invites.flatMap(({ rules, cancelled }) => (rules && !cancelled ? [rules] : []))
  const offer = (share: ShareRules): ModelShareOfferRow[] =>
    share.models.flatMap(model => {
      const live = liveModel(model, facts.get(keyOf(model)) ?? null)
      return live ? [offerRow(share, model, live.facts)] : []
    })
  const seen = (): string => JSON.stringify(shares().map(offer))
  return {
    offer,
    async refresh() {
      const turn = ++started
      const wanted = new Map(shares().flatMap(({ models }) => models.map(model => [keyOf(model), model] as const)))
      const read = await Promise.all(
        [...wanted].map(async ([key, model]) => [key, await source.find(model.providerId, model.modelId)] as const),
      )
      // A read that began later has already answered with newer facts.
      if (turn < kept) return false
      kept = turn
      const before = seen()
      // Only what this read asked for: another may have read a newer share's models meanwhile.
      for (const [key, found] of read) {
        if (found) facts.set(key, found)
        else facts.delete(key)
      }
      return seen() !== before
    },
  }
}
