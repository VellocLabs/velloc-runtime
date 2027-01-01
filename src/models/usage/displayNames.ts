/**
 * Contract: what the provider and model ids of the usage log are called
 * (F-27). For a provider the settings hold, the name in use now, as they and
 * the model lists show it; else the last one the log's file kept, so a
 * provider that was removed, or a share that ended, keeps its name; else what
 * its type is called. An id is never replaced: a name is added beside it, and
 * is absent when none is known or when it only repeats the id.
 *
 * Security: an answer is given names for the ids it already holds and for no
 * other, so a name tells a caller of no provider or model it may not read.
 */
import { hostProviderName } from '../../config/hostProviderIcons'
import { findConfiguredModel } from '../../config/nexusModelConfig/findConfiguredModel'
import { deriveCanonicalModelId } from '../../config/nexusModelConfig/patterns'
import { providerModelName } from '../../config/nexusModelConfig/providerModelPool'
import { listedModelInfo, runtimeProviderConfigs, runtimeProviderLabel } from '../drivers/runtimeProviders'
import type { RequestLogQueryResult } from './requestLogStore'

/** One kept name; `model` is empty for the provider's own. */
export type KeptName = { provider: string; model: string; name: string }

/** A longer one is no name to show and is taken as none. */
export const DISPLAY_NAME_MAX = 200

const PROVIDER_ITSELF = ''

function usable(name: string | undefined, id: string): string | undefined {
  const text = name?.trim()
  return text && text !== id && text.length <= DISPLAY_NAME_MAX ? text : undefined
}

/** The curated table's name of exactly this model: a family row names each version, a fixed row only the id it is written for. */
function curatedName(provider: string, model: string): string | undefined {
  const row = findConfiguredModel(provider, model)
  return row && (row.family || deriveCanonicalModelId(row.model) === model) ? row.name : undefined
}

/** The name in use now of a provider, or of its model `model`. */
function currentName(provider: string, model: string): string | undefined {
  const config = runtimeProviderConfigs()[provider]
  if (model === PROVIDER_ITSELF) {
    return usable(config?.name ?? config?.displayName, provider) ?? usable(hostProviderName(provider), provider) ?? usable(runtimeProviderLabel(provider), provider)
  }
  // By the exact id alone: a pattern of the catalog could name a neighbouring version.
  return (
    usable(listedModelInfo(provider, model)?.name, model) ??
    usable(config?.customModels?.find(custom => custom.modelId === model)?.displayName, model) ??
    usable(providerModelName(provider, model), model) ??
    usable(curatedName(provider, model), model)
  )
}

/** Whether the settings hold `provider`: without its entry a name is only its type's, and replaces none that was kept. */
const inSettings = (provider: string): boolean => runtimeProviderConfigs()[provider] !== undefined

/** The names in use now of `provider` and its `model`, as the file keeps them; none for a provider the settings do not hold. */
export function currentNames(provider: string, model: string): KeptName[] {
  if (!inSettings(provider)) return []
  return [PROVIDER_ITSELF, model].flatMap(each => {
    const name = currentName(provider, each)
    return name === undefined ? [] : [{ provider, model: each, name }]
  })
}

/** Whether the answers of grouping `by` carry providers and models for an app. */
export const carriesModels = (by: RequestLogQueryResult['by']): boolean => by === 'hour' || by === 'day' || by === 'switch' || by === 'request'

/**
 * `answer` with `providerName` and `modelName` beside each provider and model
 * it holds, a switch's `from` too. `learned`: the names to keep that `kept`
 * does not have yet.
 */
export function withDisplayNames(answer: RequestLogQueryResult, kept: readonly KeptName[]): { answer: RequestLogQueryResult; learned: KeptName[] } {
  const keyOf = (provider: string, model: string): string => JSON.stringify([provider, model])
  const keptNames = new Map(kept.map(row => [keyOf(row.provider, row.model), row.name]))
  const found = new Map<string, string | undefined>()
  const learned: KeptName[] = []
  const nameOf = (provider: string, model: string): string | undefined => {
    const key = keyOf(provider, model)
    if (found.has(key)) return found.get(key)
    const current = currentName(provider, model)
    const last = keptNames.get(key)
    const name = inSettings(provider) ? (current ?? last) : (last ?? current)
    if (name !== undefined && name !== last) learned.push({ provider, model, name })
    found.set(key, name)
    return name
  }
  const named = <T extends { provider: string; model: string }>(row: T): T => {
    const providerName = nameOf(row.provider, PROVIDER_ITSELF)
    const modelName = nameOf(row.provider, row.model)
    return { ...row, ...(providerName !== undefined ? { providerName } : {}), ...(modelName !== undefined ? { modelName } : {}) }
  }
  switch (answer.by) {
    case 'hour':
    case 'day':
      return { answer: { ...answer, buckets: answer.buckets.map(named) }, learned }
    case 'switch':
      return { answer: { ...answer, switches: answer.switches.map(row => ({ ...named(row), from: named(row.from) })) }, learned }
    case 'request':
      return { answer: { ...answer, requests: answer.requests.map(named) }, learned }
    default:
      return { answer, learned }
  }
}
