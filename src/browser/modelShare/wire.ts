/**
 * Contract: what the two sides of model sharing say to each other inside their
 * encrypted channel (F-47). Fields are only ever added.
 *
 * On a redeem connection the consumer sends one `RedeemRequest` as JSON text
 * and gets one `RedeemReply`; the sharer then closes. On a credential
 * connection both sides speak the runtime protocol, with the `modelShare.*`
 * actions and the `modelShare/offer` topic and nothing else. A connection the
 * sharer refuses after the proof is closed with `CLOSE_SHARE_REFUSED` and a
 * `ShareRefusal` as the reason.
 */
import { base64UrlDecode } from './base64url'
import { isDisplayText } from './invite/inviteBody'

export const MODEL_SHARE_CAPABILITY = 'modelShare'
export const MODEL_SHARE_OFFER_TOPIC = 'modelShare/offer'
export const MODEL_SHARE_LEAVE_ACTION = 'leave'

/** Close code of a connection refused for a reason the consumer is told. */
export const CLOSE_SHARE_REFUSED = 4420

export const SHARE_REFUSALS = [
  'allowance_used',
  'paused',
  'awaiting_approval',
  'revoked',
  'expired',
  'model_not_shared',
  'busy',
  'request_too_large',
  'provider_refused',
  'version_differs',
  'no_places_left',
  'invite_invalid',
  'name_needed',
] as const
export type ShareRefusal = (typeof SHARE_REFUSALS)[number]

export function isShareRefusal(value: unknown): value is ShareRefusal {
  return typeof value === 'string' && (SHARE_REFUSALS as readonly string[]).includes(value)
}

/** Longest name a person gives themselves or is given, in code points. */
export const SHARE_NAME_MAX = 40
/** Longest `RedeemRequest` or `RedeemReply`, in characters. */
export const REDEEM_MESSAGE_MAX = 4096
const DEVICE_KEY_BYTES = 65

export type RedeemRequest = {
  /** The raw P-256 public key of the device, base64url. */
  deviceKey: string
  /** What the person calls themselves; needed when the invite has several places. */
  name?: string
}

export type RedeemReply =
  | { ok: true; credentialId: string; knock: string; awaitingApproval: boolean }
  | { ok: false; refusal: ShareRefusal }

function parseObject(text: unknown): Record<string, unknown> | null {
  if (typeof text !== 'string' || text.length > REDEEM_MESSAGE_MAX) return null
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function isFixedBytes(value: unknown, byteLength: number): value is string {
  return typeof value === 'string' && base64UrlDecode(value)?.byteLength === byteLength
}

export function isDeviceKeyText(value: unknown): value is string {
  return isFixedBytes(value, DEVICE_KEY_BYTES)
}

/** The request in `text`, or null when it is not one. A key this version does not know is ignored. */
export function readRedeemRequest(text: unknown): RedeemRequest | null {
  const value = parseObject(text)
  if (!value || !isDeviceKeyText(value.deviceKey)) return null
  if (value.name === undefined) return { deviceKey: value.deviceKey }
  if (!isDisplayText(value.name, SHARE_NAME_MAX)) return null
  return { deviceKey: value.deviceKey, name: value.name }
}

/** The reply in `text`, or null when it is not one. */
export function readRedeemReply(text: unknown): RedeemReply | null {
  const value = parseObject(text)
  if (!value) return null
  if (value.ok === false) return isShareRefusal(value.refusal) ? { ok: false, refusal: value.refusal } : null
  if (value.ok !== true || typeof value.awaitingApproval !== 'boolean') return null
  if (!isFixedBytes(value.credentialId, 16) || !isFixedBytes(value.knock, 16)) return null
  return {
    ok: true,
    credentialId: value.credentialId,
    knock: value.knock,
    awaitingApproval: value.awaitingApproval,
  }
}

export type ShareTier = 'light' | 'regular' | 'generous' | 'custom'

/** One shared model as a consumer sees it. It names no provider, model id or address. */
export type ModelShareOfferRow = {
  /** Opaque and stable for one sharer; the only thing a consumer names. */
  row: string
  displayName: string
  contextLength: number
  maxOutputTokens: number
  defaultOutputTokens: number
  thinkingTiers: readonly string[]
  defaultThinkingTier: string | null
  tools: boolean
  images: boolean
  pdfs: boolean
  providerTools: boolean
  effortCapped: boolean
  /** US dollars per million tokens; only when the price in effect is the list price. */
  price?: { input: number; output: number; cacheRead: number }
}

/** `modelShare/offer`: the subscribing credential's own view. */
export type ModelShareOffer = {
  sharerName: string
  tier: ShareTier
  /** Per day, in hundredths of a US cent. */
  dailyAllowance: number
  /** Share of today's allowance used, 0 to 100. */
  usedPercent: number
  /** Unix seconds. */
  resetsAt: number
  /** Unix seconds; 0 means sharing has no end date. */
  sharingEnds: number
  paused: boolean
  awaitingApproval: boolean
  models: readonly ModelShareOfferRow[]
}

/**
 * The closed set of fields a `modelShare.streamStart` may carry. A key outside
 * it refuses the whole request.
 */
export const MODEL_SHARE_STREAM_START_KEYS = [
  'row',
  'messages',
  'system',
  'tools',
  'maxOutputTokens',
  'thinkingTier',
] as const
