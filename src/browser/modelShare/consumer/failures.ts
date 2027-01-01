/**
 * Contract: what each way a shared request can fail means to this runtime
 * (F-47): the error its stream ends with, and what is remembered of the
 * sharer. Only "busy", a lost direct connection and a failing provider of the
 * sharer's are worth another try by the engine; every other error reads as final.
 */
import { SHARED_FAILURE_CODE, sharedFailureMessage, type SharedFailureKind, type SharedProviderFailure } from '../../../utils/sharedProviderFailure'
import { sharedFailureIssue } from '../../../utils/sharedProviderIssue'
import type { DriverStreamEvent } from '../../../models/drivers/driverTypes'
import type { ModelShareOffer, ShareRefusal, ShareStreamFailure } from '../wire'
import type { LinkFailure } from './relayDial'
import type { SharedProviderStatus } from './sharedProviders'

/** `bill_disputed`: the sharer's figures were not accepted here. `direct_lost`: the direct connection broke while a reply came; the relay may still reach the sharer. */
export type SharedFailure = LinkFailure | ShareStreamFailure | 'direct_lost' | 'bill_disputed'

const KIND_OF: Record<Exclude<SharedFailure, 'context_too_long'>, SharedFailureKind> = {
  relay_unreachable: 'relay_unreachable',
  sharer_offline: 'sharer_offline',
  version_mismatch: 'version_mismatch',
  version_differs: 'version_mismatch',
  client_outdated: 'client_outdated',
  key_locked: 'key_unusable',
  key_unreadable: 'key_unusable',
  key_unavailable: 'key_unusable',
  allowance_used: 'allowance_used_up',
  paused: 'paused',
  revoked: 'stopped',
  expired: 'ended',
  model_not_shared: 'model_withdrawn',
  busy: 'busy',
  direct_lost: 'busy',
  bill_disputed: 'bill_disputed',
  request_too_large: 'too_large',
  provider_refused: 'sharer_provider',
  provider_busy: 'busy',
  provider_failed: 'sharer_provider_failed',
  request_rejected: 'sharer_provider',
  // Answers to redeeming; to a request they say no more than that this device has no place.
  no_places_left: 'stopped',
  invite_invalid: 'stopped',
  name_needed: 'version_mismatch',
  info_needed: 'stopped',
}

const RETRIED: readonly SharedFailureKind[] = ['busy', 'sharer_provider_failed']

export type FailureFacts = {
  /** What this person calls the sharer. */
  sharer: string
  model?: string
  offer: ModelShareOffer | null
  retryAfterSeconds?: number
}

type ErrorEvent = Extract<DriverStreamEvent, { type: 'error' }>

export function failureEvent(failure: SharedFailure, facts: FailureFacts): ErrorEvent {
  if (failure === 'context_too_long') {
    // In the words the engine compacts the conversation on.
    return { type: 'error', message: 'context_length_exceeded: prompt is too long for the shared model', httpStatus: 400 }
  }
  const kind = KIND_OF[failure]
  const seconds = kind === 'allowance_used_up' ? facts.offer?.balance.resetsAt : kind === 'ended' ? facts.offer?.sharingEnds : undefined
  const shared: SharedProviderFailure = {
    kind,
    sharer: facts.sharer,
    ...(facts.model !== undefined ? { model: facts.model } : {}),
    ...(seconds ? { at: seconds * 1000 } : {}),
    ...(kind === 'allowance_used_up' && facts.offer?.balance.period === 'none' ? { isBudget: true as const } : {}),
  }
  return {
    type: 'error',
    message: sharedFailureMessage(shared),
    verdict: { kind: sharedFailureIssue(shared).kind, code: SHARED_FAILURE_CODE },
    httpStatus: RETRIED.includes(kind) ? (kind === 'busy' ? 429 : 502) : 400,
    ...(facts.retryAfterSeconds !== undefined && RETRIED.includes(kind) ? { retryAfterSeconds: facts.retryAfterSeconds } : {}),
  }
}

/** What a failure says about the sharer; null when it is about the one request only. */
export function statusOfFailure(failure: SharedFailure): SharedProviderStatus | null {
  switch (failure) {
    case 'relay_unreachable':
    case 'client_outdated':
    case 'key_locked':
    case 'key_unreadable':
      return failure
    case 'sharer_offline':
      return 'offline'
    case 'version_mismatch':
    case 'version_differs':
      return 'version_mismatch'
    case 'allowance_used':
      return 'allowance_used_up'
    case 'paused':
      return 'paused'
    case 'revoked':
      return 'stopped'
    case 'expired':
      return 'ended'
    default:
      return null
  }
}

export function statusOfOffer(offer: ModelShareOffer): SharedProviderStatus {
  if (offer.paused) return 'paused'
  return offer.balance.usedUp ? 'allowance_used_up' : 'online'
}

/** What a refused redeem leaves a waiting invite as. */
export function statusOfRedeemRefusal(refusal: ShareRefusal): SharedProviderStatus {
  switch (refusal) {
    case 'no_places_left':
      return 'invite_used'
    case 'invite_invalid':
      return 'invite_invalid'
    case 'version_differs':
    case 'name_needed':
      return 'version_mismatch'
    default:
      return statusOfFailure(refusal) ?? 'invite_invalid'
  }
}
