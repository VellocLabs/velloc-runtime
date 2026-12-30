/** Host entries that hold a connection while it is checked. No provider has such an id. */
export const CANDIDATE_ENTRY_PREFIX = 'provider-check-'

export const isCandidateEntryId = (id: string): boolean => id.startsWith(CANDIDATE_ENTRY_PREFIX)

const lastAsked = new Map<string, symbol>()
const removals = new Map<string, number>()

/** How often the provider was removed in this run. */
export const removalsOf = (providerId: string): number => removals.get(providerId) ?? 0

/**
 * Begins a check of the provider; answers whether it is still the last one asked for.
 * One removed since `removalsBefore` was read is not checked for any more.
 */
export function beginCheck(providerId: string, removalsBefore = removalsOf(providerId)): () => boolean {
  const asked = Symbol(providerId)
  lastAsked.set(providerId, asked)
  return () => lastAsked.get(providerId) === asked && removalsOf(providerId) === removalsBefore
}

/** The provider was removed: what a running check finds is not wanted any more. */
export function endChecks(providerId: string): void {
  lastAsked.delete(providerId)
  removals.set(providerId, removalsOf(providerId) + 1)
}
