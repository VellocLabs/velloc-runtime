/**
 * A connection that is being checked before it is stored: a key, its address and
 * what was entered with them. The host holds it under an entry of its own
 * (`entryId`), so nothing the provider's stored entry serves can meet it.
 *
 * Security: `entryId` names a place in the host, not a provider. Only the raw
 * transport is given it; it goes into no message, log line, list or event.
 */
export type ProviderCandidate = {
  providerId: string
  /** The host entry that holds the key and the named secrets of the candidate. */
  entryId: string
  /** It has a key, whatever the stored entry has. */
  hasKey: boolean
  /** The address in effect for the candidate; absent: the provider has none. */
  baseUrl?: string
  /** The plugin options entered with the key, over the stored ones. A value of undefined is a cleared one. */
  options?: Readonly<Record<string, unknown>>
  /** Keeps named secrets a check sets with the candidate; `''` removes one. */
  holdSecrets(record: Readonly<Record<string, string>>): Promise<void>
  /** Puts off what would change the connection in use until the candidate is stored; dropped when it is not. */
  whenStored(apply: () => void): void
  /** The check has ended: the entry may already hold another candidate. */
  isOver(): boolean
  /** It became the provider's stored connection. */
  isStored(): boolean
}

/** What a dispatch carries while a hook checks a candidate. */
export type CandidateScope = {
  provider: string
  candidate?: ProviderCandidate
  /** Kept for as long as the module runs: a call of the check may come at any time. */
  isKept?: true
}

/**
 * The candidate a `$` call is about, if its hook checks one of `providerId`.
 * Throws once the check has ended, so that a detached call of it is never done to
 * the connection the candidate did not replace; one that was stored is that connection.
 */
export function candidateOf(
  call: { scope: unknown; settledScope?: unknown },
  providerId: string,
): ProviderCandidate | undefined {
  const candidate = ((call.scope ?? call.settledScope) as Partial<CandidateScope> | undefined)?.candidate
  if (candidate?.providerId !== providerId) return undefined
  if (candidate.isStored()) return undefined
  assertChecking(candidate)
  return candidate
}

/** Throws once the check has ended. Security: the entry may hold the key of another by then. */
export function assertChecking(candidate: ProviderCandidate): void {
  if (!candidate.isOver()) return
  const error = new Error(`the check of ${candidate.providerId} has ended`)
  error.name = 'AbortError'
  throw error
}

/** Stored plugin options with the candidate's over them. */
export function optionsWithCandidate(
  stored: Readonly<Record<string, unknown>> | undefined,
  candidate: ProviderCandidate | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (!candidate?.options) return stored
  const merged: Record<string, unknown> = { ...stored, ...candidate.options }
  for (const [name, value] of Object.entries(merged)) if (value === undefined) delete merged[name]
  return merged
}
