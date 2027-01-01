/**
 * Marks why a request to a shared model failed (F-47), so the classifier and
 * the API-error card name the cause in the reader's own language. The marker
 * carries the names the card shows. Dependency-free: worker and webview.
 */
export const SHARED_FAILURE_KINDS = [
  'sharer_offline',
  'version_mismatch',
  /** This client keeps no key that says which computer this is. */
  'client_outdated',
  /** That key cannot be opened now, or here any more. */
  'key_unusable',
  'allowance_used_up',
  'paused',
  'stopped',
  'ended',
  'model_withdrawn',
  'busy',
  /** The sharer's provider refused the sharer's account. */
  'sharer_provider',
  /** The sharer's provider failed; another try may work. */
  'sharer_provider_failed',
  'too_large',
  'relay_unreachable',
  /** The sharer's figures for a reply were not accepted on this side. */
  'bill_disputed',
] as const
export type SharedFailureKind = (typeof SHARED_FAILURE_KINDS)[number]

export type SharedProviderFailure = {
  kind: SharedFailureKind
  /** What the consumer calls the sharer. */
  sharer: string
  /** The model's display name. */
  model?: string
  /** Epoch ms: when the allowance starts again, or when sharing ended. */
  at?: number
  /** What is used up does not start again: the sharer can add to it. */
  isBudget?: true
}

/**
 * The verdict's code of such a failure, beside its message.
 *
 * Security: any provider can write the marker into its error text. Who reads
 * a failure takes the marker only with this code, or a title of its own.
 */
export const SHARED_FAILURE_CODE = 'shared_model_failed'
const MARKER = SHARED_FAILURE_CODE

/** `_` is escaped too: no name may read as another error's code. */
const escapeAll = (text: string): string => encodeURIComponent(text).replace(/_/g, '%5F')

/** The error message carried on the stream: `shared_model_failed: <kind> <facts>`. */
export function sharedFailureMessage({ kind, ...facts }: SharedProviderFailure): string {
  return `${MARKER}: ${kind} ${escapeAll(JSON.stringify(facts))}`
}

export function sharedFailureOf(text: string): SharedProviderFailure | undefined {
  const found = new RegExp(`${MARKER}: ([a-z_]+) (\\S+)`).exec(text)
  const kind = SHARED_FAILURE_KINDS.find(known => known === found?.[1])
  if (!found || !kind) return undefined
  try {
    const facts = JSON.parse(decodeURIComponent(found[2]!)) as Record<string, unknown> | null
    if (typeof facts?.sharer !== 'string') return undefined
    return {
      kind,
      sharer: facts.sharer,
      ...(typeof facts.model === 'string' ? { model: facts.model } : {}),
      ...(typeof facts.at === 'number' && Number.isFinite(facts.at) ? { at: facts.at } : {}),
      ...(facts.isBudget === true ? { isBudget: true as const } : {}),
    }
  } catch {
    return undefined
  }
}
