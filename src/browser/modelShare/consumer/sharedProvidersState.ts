/**
 * Contract: what the `sharedProviders` capability answers and publishes
 * (F-47). It holds everything a screen shows about the models other people
 * share with this person, and none of the secrets it takes to reach them.
 */
import type { ShareAsk } from '../invite/inviteBody'
import type { InviteFailure } from '../invite/inviteCode'
import type { ShareSystem, ShareTier } from '../wire'
import type { TokenCounts } from '../bill/price'
import type { DisputeReason } from './billBook'
import type { SharedProviderRecord, SharedProviderStatus } from './sharedProviders'
import type { LinkWay } from './sharerConnection'

/**
 * Why this computer has nothing to prove itself with now; `key_locked` also
 * stands for a key nothing is known of.
 */
export const KEY_FAILURES = ['client_outdated', 'key_locked', 'key_unreadable'] as const
export type KeyFailure = (typeof KEY_FAILURES)[number]
export const isKeyFailure = (value: unknown): value is KeyFailure => KEY_FAILURES.some(known => known === value)

export const SHARED_PROVIDERS_CAPABILITY = 'sharedProviders'
export const SHARED_PROVIDERS_TOPIC = 'sharedProviders/state'
export const SHARED_PROVIDERS_EVENT = 'state'

/** An invite link was opened, or was on the clipboard at the start: `waiting` names it for `takeInvite`, which gives it to the first who asks. */
export const SHARED_PROVIDERS_INVITE_TOPIC = 'sharedProviders/invite'
export type WaitingInviteState = { waiting: string | null }
/** `fromClipboard`: nobody opened it, so one that cannot be added is not worth a word. */
export type TakenInvite = { code: string; fromClipboard: boolean }

export type SharedProviderView = {
  id: string
  sharerName: string
  status: SharedProviderStatus
  checking: boolean
  /** Epoch ms; null: not yet. */
  checkedAt: number | null
  onlineAt: number | null
  /** Set while the invite is still to be redeemed; unix seconds. */
  redeemBy: number | null
  /** The invite still to be redeemed has several places. */
  severalPlaces: boolean
  autoRunAccepted: boolean
  /** The two computers may connect directly; `way` is how they are connected now, null: not. */
  direct: boolean
  way: LinkWay | null
  /** What the sharer has, or will get, about this person; `forgetting`: it is still to be deleted there. */
  told: readonly ShareAsk[]
  forgetting: boolean
  /** The reply whose bill was not accepted: what the sharer stated, in tokens and hundredths of a US cent, and the most this side takes it for. */
  billDispute: {
    reason: DisputeReason
    modelName: string | null
    stated: { input: number; output: number; cost: number }
    most: { input: number; output: number } | null
  } | null
  /** `isBudget`: `perDay` is all there is, until the sharer adds to it, and `resetsAt` is 0. */
  allowance: { tier: ShareTier; isBudget: boolean; perDay: number; usedPercent: number; resetsAt: number; sharingEnds: number } | null
  models: { row: string; displayName: string; contextLength: number; effortCapped: boolean }[]
}
export type SharedProvidersState = { providers: SharedProviderView[] }

function disputeOf({ bills, offer }: SharedProviderRecord): SharedProviderView['billDispute'] {
  if (!bills.dispute) return null
  const { reason, line, most } = bills.dispute
  // Loaded at start, for everyone: takes nothing of the bill's own code.
  const sum = (count: (tokens: TokenCounts) => number): number => line.parts.reduce((total, { tokens }) => total + count(tokens), 0)
  return {
    reason,
    modelName: offer?.models.find(({ row }) => row === line.row)?.displayName ?? null,
    stated: {
      input: sum(({ input, cacheRead, cacheWrite }) => input + cacheRead + cacheWrite),
      output: sum(({ output }) => output),
      cost: line.micros / 100,
    },
    most,
  }
}

export function viewOf(record: SharedProviderRecord, checking: boolean, way: LinkWay | null): SharedProviderView {
  const { offer } = record
  return {
    id: record.id,
    sharerName: record.sharerName,
    status: record.status,
    checking,
    checkedAt: record.checkedAt,
    onlineAt: record.onlineAt,
    redeemBy: record.waiting?.useBy ?? null,
    severalPlaces: record.waiting?.several === true,
    autoRunAccepted: record.autoRunAccepted,
    direct: record.direct,
    way,
    told: record.told,
    forgetting: record.tellToForget,
    billDispute: disputeOf(record),
    allowance: offer && {
      tier: offer.tier,
      isBudget: offer.balance.period === 'none',
      perDay: offer.balance.start + offer.balance.added,
      usedPercent: offer.balance.usedPercent,
      resetsAt: offer.balance.resetsAt,
      sharingEnds: offer.sharingEnds,
    },
    models: (offer?.models ?? []).map(({ row, displayName, contextLength, effortCapped }) => ({ row, displayName, contextLength, effortCapped })),
  }
}

/** One of which only the settings entry can be read, because `problem` keeps this computer's key from being told. */
export const viewWithoutKey = (id: string, sharerName: string, problem: KeyFailure, checkedAt: number): SharedProviderView => ({
  id,
  sharerName,
  status: problem,
  checking: false,
  checkedAt,
  onlineAt: null,
  redeemBy: null,
  severalPlaces: false,
  autoRunAccepted: false,
  direct: true,
  way: null,
  told: [],
  forgetting: false,
  billDispute: null,
  allowance: null,
  models: [],
})

/** Whether the person has to agree before this is told: all but the system names the computer or the place. */
export const needsAgreement = (asks: readonly ShareAsk[]): boolean => asks.some(ask => ask !== 'system')

/** Why an invite cannot be used here, as far as this device can tell by itself. */
export type InviteProblem = InviteFailure | 'own_invite' | 'already_added' | 'past_deadline' | KeyFailure

export type InvitePreview =
  | { ok: false; problem: InviteProblem; providerId?: string; sharerName?: string; useBy?: number }
  | {
      ok: true
      sharerName: string
      modelNames: string[]
      modelCount: number
      perDay: number
      /** It is not halved for who is not signed in. */
      isFixed: boolean
      /** `perDay` is not for a day: it lasts until it is used up. */
      isBudget: boolean
      useBy: number
      sharingEnds: number
      /** The person has to say what they call themselves. */
      nameNeeded: boolean
      /** What the sharer asks for; it is sent when the invite is redeemed, all of it or nobody joins. */
      asks: ShareAsk[]
      /** What of it this computer cannot tell. */
      cannotTell: ShareAsk[]
      /** The system as it is going to be sent; null: not asked for, or not known. */
      system: ShareSystem | null
      /** Providers already added from the same sharer: this invite can replace theirs. */
      sameSharer: string[]
    }

/** `waiting`: the sharer was not reached; the invite is redeemed at a later check. */
export type InviteRefusal =
  | InviteProblem
  | 'name_needed'
  | 'info_needed'
  | 'info_not_agreed'
  | 'other_sharer'
  | 'no_places_left'
  | 'invite_invalid'
  | 'version_mismatch'
  | 'relay_unreachable'
  | 'sharer_offline'
  | 'paused'
  | 'stopped'

export type AddOutcome =
  | { ok: true; id: string; status: SharedProviderStatus }
  | { ok: false; refusal: InviteRefusal; providerId?: string }

export type CheckOutcome = { status: SharedProviderStatus }
