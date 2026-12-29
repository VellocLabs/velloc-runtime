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
import { isBillId, isCreated, readSignedBill, type BillStatement, type SignedBill } from './bill/bill'
import type { EffectivePrice } from './bill/price'
import { isDisplayText, SHARE_ASKS, type ShareAsk } from './invite/inviteBody'

export const MODEL_SHARE_CAPABILITY = 'modelShare'
export const MODEL_SHARE_OFFER_TOPIC = 'modelShare/offer'
export const MODEL_SHARE_LEAVE_ACTION = 'leave'
/** Has the sharer delete what the caller told about themselves when they joined. */
export const MODEL_SHARE_FORGET_INFO_ACTION = 'forgetInfo'

/**
 * Asks for a direct connection between the two computers. `{ offer }` is
 * answered `{ answer }`, both session descriptions, or `{ off: true }` when
 * the sharer uses the relay only or cannot hold one. A description names
 * the addresses of its side, so nobody asks unless the offer has `direct`. The channel's handshake
 * then runs on that connection as on one through the relay.
 */
export const MODEL_SHARE_DIRECT_ACTION = 'direct'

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
  'info_needed',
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

/** Longest OS name or processor type a consumer reports, in code points. */
const SHARE_SYSTEM_TEXT_MAX = 80

/** The system of the computer a place is used on. The sharer only shows it: it is what the other side says, unproved. */
export type ShareSystem = { os: string; arch?: string }

/** The system in `value`, or null when there is none that can be shown. */
export function readShareSystem(value: unknown): ShareSystem | null {
  if (typeof value !== 'object' || value === null) return null
  const { os, arch } = value as Record<string, unknown>
  if (!isDisplayText(os, SHARE_SYSTEM_TEXT_MAX)) return null
  return { os, ...(isDisplayText(arch, SHARE_SYSTEM_TEXT_MAX) ? { arch } : {}) }
}

export const DEVICE_CODE_SOURCES = ['tpm', 'uefi', 'install'] as const

/**
 * The computer as this one sharer sees it.
 * A changed client can send anything, so it is a hint and proves nothing.
 * `install`: a new installation of the operating system changes it.
 */
export type ShareDevice = { code: string; source: (typeof DEVICE_CODE_SOURCES)[number] }

/** The device code in `value`, or null when there is none. */
export function readShareDevice(value: unknown): ShareDevice | null {
  if (typeof value !== 'object' || value === null) return null
  const { code, source: said } = value as Record<string, unknown>
  const source = DEVICE_CODE_SOURCES.find(known => known === said)
  return isFixedBytes(code, 32) && source ? { code, source } : null
}

/** Two letters that name a country or region; those that stand for an unknown one are none. */
const readCountry = (value: unknown): string | null =>
  typeof value === 'string' && /^[A-Z]{2}$/.test(value) && value !== 'XX' ? value : null
const readIp = (value: unknown): string | null =>
  typeof value === 'string' && /^(?=.*[.:])[0-9a-fA-F.:]{2,45}$/.test(value) ? value : null

/**
 * What a sharer can ask a person for, sent in the redeem and only when that
 * sharer asked and the person agreed. `country` and `ip` are where they
 * connected from. All of it is what the other side says, unproved.
 */
export type ShareInfo = {
  system: ShareSystem | null
  device: ShareDevice | null
  country: string | null
  ip: string | null
}
export const NO_SHARE_INFO: ShareInfo = { system: null, device: null, country: null, ip: null }

const INFO_READERS: { [Ask in ShareAsk]: (value: unknown) => ShareInfo[Ask] } = {
  system: readShareSystem, device: readShareDevice, country: readCountry, ip: readIp,
}

/** Of what `raw` holds, only what is in `asks`; null for what is not there or cannot be read. */
export function readShareInfo(raw: Record<string, unknown>, asks: readonly ShareAsk[]): ShareInfo {
  return { ...NO_SHARE_INFO, ...Object.fromEntries(asks.map(ask => [ask, INFO_READERS[ask](raw[ask])])) }
}

export const isComplete = (info: ShareInfo, asks: readonly ShareAsk[]): boolean => asks.every(ask => info[ask] !== null)

type ToldInfo = { [Ask in ShareAsk]?: NonNullable<ShareInfo[Ask]> }
/** What of `info` is there, as a redeem carries it. */
export const toldOf = (info: ShareInfo): ToldInfo =>
  Object.fromEntries(Object.entries(info).filter(([, value]) => value !== null)) as ToldInfo

export type RedeemRequest = {
  /** The raw P-256 public key of the device, base64url. */
  deviceKey: string
  /** What the person calls themselves; needed when the invite has several places. */
  name?: string
} & ToldInfo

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
  if (value.name !== undefined && !isDisplayText(value.name, SHARE_NAME_MAX)) return null
  return {
    deviceKey: value.deviceKey,
    ...(value.name !== undefined ? { name: value.name } : {}),
    ...toldOf(readShareInfo(value, SHARE_ASKS)),
  }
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
  /** What a reply is billed at; null for a router's, which is billed at the price of the model it went to. */
  billed: EffectivePrice | null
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
  /** The sharer lets this person's computer connect to theirs directly. */
  direct: boolean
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

export const MODEL_SHARE_STREAM_START_ACTION = 'streamStart'
export const MODEL_SHARE_STREAM_READ_ACTION = 'streamRead'
export const MODEL_SHARE_STREAM_CANCEL_ACTION = 'streamCancel'

/**
 * What a `streamStart` carries: a request, a change of one or a piece, under
 * the id the consumer gave the request, by which it is billed. `signed`: the
 * latest bill the consumer signed, when the sharer may not have it yet. It is
 * taken once the request is complete, before anything is served.
 */
export type ModelShareStreamStartRequest = { id: string; request: unknown; signed?: SignedBill }

const hasOnly = (value: object, keys: readonly string[]): boolean => Object.keys(value).every(key => keys.includes(key))

export function readStreamStart(value: unknown): ModelShareStreamStartRequest | null {
  if (typeof value !== 'object' || value === null || !hasOnly(value, ['id', 'request', 'signed'])) return null
  const { id, request, signed } = value as Record<string, unknown>
  if (!isBillId(id) || request === undefined) return null
  // One that cannot be read counts as not signed.
  const bill = readSignedBill(signed)
  return { id, request, ...(bill ? { signed: bill } : {}) }
}

/**
 * Settles the bill without a request: hands over the latest signature, or says
 * that line `seq` was not accepted. Answered with what the sharer states now.
 */
export const MODEL_SHARE_BILL_ACTION = 'bill'
export type ModelShareBillRequest = { signed?: SignedBill; refused?: { created: number; seq: number } }
export type ModelShareBillReply = { bill: BillStatement | null }

export function readBillRequest(value: unknown): ModelShareBillRequest | null {
  if (typeof value !== 'object' || value === null || !hasOnly(value, ['signed', 'refused'])) return null
  const { signed, refused } = value as Record<string, unknown>
  const bill = signed === undefined ? undefined : readSignedBill(signed)
  if (bill === null) return null
  if (refused === undefined) return bill ? { signed: bill } : {}
  const { created, seq } = (refused ?? {}) as Record<string, unknown>
  if (!isCreated(created) || !Number.isSafeInteger(seq)) return null
  return { ...(bill ? { signed: bill } : {}), refused: { created, seq: seq as number } }
}

/**
 * A `streamStart` that says only what changed since a request the sharer kept
 * for this person. `base` and `hash` are the SHA-256, base64url, of the JSON
 * of that request and of this one as a whole.
 */
export type ModelShareStreamStartDelta = { base: string; hash: string; diff: unknown }

/** Whether `value` has the shape of one; `diff` is not looked at. */
export function isStreamStartDelta(value: unknown): value is ModelShareStreamStartDelta {
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 3) return false
  const { base, hash, diff } = value as Record<string, unknown>
  return isFixedBytes(base, 32) && isFixedBytes(hash, 32) && diff !== undefined
}

/** Most pieces one request may come in. */
export const MODEL_SHARE_PIECES_MAX = 8

/**
 * A part of a `streamStart` too large for one message. `message` is the
 * SHA-256, base64url, of the whole payload's JSON, and `text` this part of it;
 * `piece` counts from 1. The whole is a request or a change.
 */
export type ModelShareStreamStartPiece = { message: string; piece: number; pieces: number; text: string }

export function isStreamStartPiece(value: unknown): value is ModelShareStreamStartPiece {
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 4) return false
  const { message, piece, pieces, text } = value as Record<string, unknown>
  return isFixedBytes(message, 32) && typeof text === 'string' && Number.isInteger(piece) && Number.isInteger(pieces) &&
    (piece as number) >= 1 && (piece as number) <= (pieces as number) && (pieces as number) >= 2 && (pieces as number) <= MODEL_SHARE_PIECES_MAX
}

/**
 * The answer to a `streamStart` that was read. A request not in the closed
 * format is answered with the protocol error `bad_payload` instead. `kept`:
 * the sharer has this request now, and the next may be a change of it.
 */
export type ModelShareStreamStartReply = (
  | { ok: true; stream: string }
  | { ok: false; refusal: ShareRefusal; retryAfterSeconds?: number }
) & { kept?: true }
/** Only to a change: the request was not taken and is wanted whole. */
export type ModelShareNeedFull = { ok: false; needFull: true }
/**
 * To a piece that is not the last: it is here, nothing else was done. The next
 * one is wanted `waitSeconds` from now; sooner it may be refused as too fast.
 */
export type ModelShareMorePieces = { ok: true; more: true; waitSeconds?: number }
/** To a piece whose earlier ones are gone, or that made another whole than meant: wanted again from the first. */
export type ModelShareNeedPieces = { ok: false; needPieces: true }
/** Too much is not signed yet: nothing was served. The consumer signs `bill` and asks again. `kept` as in a reply. */
export type ModelShareSignFirst = { ok: false; signFirst: true; bill: BillStatement; kept?: true }
export type ModelShareStreamStartAnswer =
  | ModelShareStreamStartReply
  | ModelShareNeedFull
  | ModelShareMorePieces
  | ModelShareNeedPieces
  | ModelShareSignFirst

/** `streamRead`. `waitMs` is how long the answer may wait for a first chunk; the sharer caps it. */
export type ModelShareStreamReadRequest = { stream: string; waitMs?: number }
export type ModelShareStreamCancelRequest = { stream: string }

/**
 * Why a stream that had started ended early. `provider_refused`: the sharer's
 * account is refused or used up. `provider_busy`: later may work.
 * `request_rejected`: the provider would not take this request.
 */
export const SHARE_STREAM_FAILURES = [
  'provider_refused',
  'provider_busy',
  'provider_failed',
  'request_rejected',
  'context_too_long',
] as const
export type ShareStreamFailure = (typeof SHARE_STREAM_FAILURES)[number]

export type ModelShareUsage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

/** What a stream carries: a closed set, with nothing of the sharer's provider in it. */
export type ModelShareChunk =
  | { type: 'message_start'; message: { model: string; usage?: ModelShareUsage } }
  | {
      type: 'content_block_start'
      index: number
      content_block:
        | { type: 'text'; text: string }
        | { type: 'thinking'; thinking: string }
        | { type: 'tool-call'; toolCallId: string; toolName: string; args: unknown }
    }
  | {
      type: 'content_block_delta'
      index: number
      delta:
        | { type: 'text_delta'; text: string }
        | { type: 'thinking_delta'; thinking: string }
        | { type: 'signature_delta'; signature: string }
    }
  | { type: 'content_block_stop'; index: number }
  | { type: 'message_delta'; delta: { stop_reason?: string }; usage: ModelShareUsage }
  | { type: 'message_stop' }
  | {
      type: 'error'
      error: { code: ShareStreamFailure; statusClass?: 4 | 5; retryAfterSeconds?: number }
    }

/** `done`: nothing follows, and the stream is forgotten. `bill` comes with it, and is what a `streamCancel` is answered with. */
export type ModelShareStreamReadReply = { chunks: ModelShareChunk[]; done: boolean; bill?: BillStatement }
