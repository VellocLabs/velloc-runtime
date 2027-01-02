/**
 * Contract: what the two sides of model sharing say to each other inside their
 * encrypted channel (F-47). Fields are only ever added.
 *
 * On a redeem connection, which has proven the consumer's key, the consumer sends one `RedeemRequest` as JSON text
 * and gets one `RedeemReply`; the sharer then closes. On a credential
 * connection both sides speak the runtime protocol, with the `modelShare.*`
 * actions and the `modelShare/offer` topic and nothing else. A connection the
 * sharer refuses after the proof is closed with `CLOSE_SHARE_REFUSED` and a
 * `ShareRefusal` as the reason.
 */
import type { ModelSpeed } from '../../models/usage/modelSpeed'
import { base64UrlDecode } from './base64url'
import { isBillId, readAll, readSlip, type BillStatement, type Slip } from './bill/bill'
import type { ModelPrice } from './bill/price'
import { isDisplayText, SHARE_ASKS, type ShareAsk } from './invite/inviteBody'

export const MODEL_SHARE_CAPABILITY = 'modelShare'
export const MODEL_SHARE_OFFER_TOPIC = 'modelShare/offer'
/**
 * What is for one connection alone; only that connection may subscribe to it. The replies to its requests, in parts
 * (`ModelShareReplyPart`), and `{ space }`, a batch of what the sharer says of their space (`space/messages.ts`). The
 * snapshot is such a batch: what the sharer has that this consumer may see.
 */
export const modelShareReplyTopic = (connectionId: string): string => `modelShare/reply/${connectionId}`
export const MODEL_SHARE_LEAVE_ACTION = 'leave'
/** Has the sharer delete what the caller told about themselves when they joined. */
export const MODEL_SHARE_FORGET_INFO_ACTION = 'forgetInfo'
/**
 * Has the sharer put what the caller tells now, `RENEWED_ASKS` as a redeem carries them, in place of what they told
 * before. What the sharer does not have of them already is not taken.
 */
export const MODEL_SHARE_RENEW_INFO_ACTION = 'renewInfo'

/** `{ space }`: a batch of what the consumer says of the space, answered with one as `{ space }`. */
export const MODEL_SHARE_SPACE_ACTION = 'space'

/**
 * Asks for a direct connection between the two computers. `{ offer }` is
 * answered `{ answer, more }`, both session descriptions, or `{ off: true }` when
 * the sharer uses the relay only or cannot hold one. A description names
 * the addresses of its side, so nobody asks unless the offer has `direct`. The channel's handshake
 * then runs on that connection as on one through the relay. `more`: the sharer may still find addresses.
 */
export const MODEL_SHARE_DIRECT_ACTION = 'direct'

/**
 * Addresses found after the description of a direct connection that is not open yet. `{ addresses }` gives those of
 * the one who asked, answered null. `{ addresses: null }` is answered with the sharer's as `{ addresses }` once there
 * are any, or with null in their place when none will come.
 */
export const MODEL_SHARE_DIRECT_ADDRESSES_ACTION = 'directAddresses'

/** Close code of a connection refused for a reason the consumer is told. */
export const CLOSE_SHARE_REFUSED = 4420

export const SHARE_REFUSALS = [
  'allowance_used',
  'paused',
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
export const SHARE_SYSTEM_TEXT_MAX = 80

/** The system of the computer a place is used on. The sharer only shows it: it is what the other side says, unproved. */
export type ShareSystem = { os: string; arch?: string; /** Of the app. */ version?: string }

/** The system in `value`, or null when there is none that can be shown. */
export function readShareSystem(value: unknown): ShareSystem | null {
  if (typeof value !== 'object' || value === null) return null
  const { os, arch, version } = value as Record<string, unknown>
  if (!isDisplayText(os, SHARE_SYSTEM_TEXT_MAX)) return null
  return {
    os,
    ...(isDisplayText(arch, SHARE_SYSTEM_TEXT_MAX) ? { arch } : {}),
    ...(typeof version === 'string' && /^[\w.+-]{1,40}$/.test(version) ? { version } : {}),
  }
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

/** Stands for a country or region that the relay could not tell, which keeps nobody from joining. */
export const UNKNOWN_COUNTRY = 'XX'
/** Two letters that name a country or region, or `UNKNOWN_COUNTRY`. */
const readCountry = (value: unknown): string | null =>
  typeof value === 'string' && /^[A-Z]{2}$/.test(value) ? value : null
/** What the relay said of where someone connects from, for a redeem. */
export const whereFrom = ({ country, ip }: Record<string, unknown>): Record<string, unknown> =>
  ({ country: readCountry(country) ?? UNKNOWN_COUNTRY, ip })
const readIp = (value: unknown): string | null =>
  typeof value === 'string' && /^(?=.*[.:])[0-9a-fA-F.:]{2,45}$/.test(value) ? value : null

/**
 * What a sharer can ask a person for, sent in the redeem, some of it again later, and only when that
 * sharer asked and the person agreed. `country` and `ip` are where they
 * connected from. All of it is what the other side says, unproved.
 */
export type ShareInfo = {
  system: ShareSystem | null
  device: ShareDevice | null
  country: string | null
  ip: string | null
}
/** What changes while somebody has a place; the device code stays what it is. */
export const RENEWED_ASKS = ['system', 'country', 'ip'] as const satisfies readonly ShareAsk[]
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

/** Longest statement of a user id, in characters. */
const USER_STATEMENT_MAX = 1024
const readUser = (value: unknown): { user?: string } =>
  typeof value === 'string' && value.length <= USER_STATEMENT_MAX ? { user: value } : {}

/** Whose place it becomes is not in it: that is the key the connection proved. */
export type RedeemRequest = {
  /** What the person calls themselves; needed when the invite has several places. */
  name?: string
  /** The account service's statement of which user id that key has; absent while they are not signed in. */
  user?: string
} & ToldInfo

export type RedeemReply =
  | { ok: true; credentialId: string; knock: string }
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
  if (!value) return null
  if (value.name !== undefined && !isDisplayText(value.name, SHARE_NAME_MAX)) return null
  return {
    ...(value.name !== undefined ? { name: value.name } : {}),
    ...readUser(value.user),
    ...toldOf(readShareInfo(value, SHARE_ASKS)),
  }
}

/** The reply in `text`, or null when it is not one. */
export function readRedeemReply(text: unknown): RedeemReply | null {
  const value = parseObject(text)
  if (!value) return null
  if (value.ok === false) return isShareRefusal(value.refusal) ? { ok: false, refusal: value.refusal } : null
  if (value.ok !== true) return null
  if (!isFixedBytes(value.credentialId, 16) || !isFixedBytes(value.knock, 16)) return null
  return {
    ok: true,
    credentialId: value.credentialId,
    knock: value.knock,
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
  billed: ModelPrice | null
  /** US dollars per million tokens; only when the price in effect is the list price. */
  price?: { input: number; output: number; cacheRead: number }
  /** How fast it has answered on the sharer's computer. */
  speed?: ModelSpeed
}

/** A person's own balance in the sharer's space, as its items say; amounts in hundredths of a US cent. */
export type OfferBalance = {
  /** `day`: it begins anew at `resetsAt`. `none`: it never does. */
  period: 'day' | 'none'
  /** What the period began with for this person, and what was added for them since. */
  start: number
  added: number
  /** They are served down to it, 0 at most; null: there is none. */
  floor: number | null
  /** Share of `start` and `added` that is used, 0 to 100. */
  usedPercent: number
  /** What of it is used, in whole units; absent where only the percentage is known. */
  used?: number
  /** Nothing is left above the floor. */
  usedUp: boolean
  /** Unix seconds; 0 when the period never ends. */
  resetsAt: number
}

/** What a consumer has of a sharer: what `modelShare/offer` said last, and the balance that the items of the space say. */
export type ModelShareOffer = ModelShareOfferSaid & { balance: OfferBalance }

/** `modelShare/offer`: the subscribing credential's own view. What they may use is not in it: that is in the space. */
export type ModelShareOfferSaid = {
  sharerName: string
  tier: ShareTier
  /** Unix seconds; 0 means sharing has no end date. */
  sharingEnds: number
  paused: boolean
  /** The sharer lets this person's computer connect to theirs directly. */
  direct: boolean
  /** The sharer knows which user id this computer has. False: a request may bring the statement of it. */
  userKnown: boolean
  /** Seconds the sharer keeps a reply whose connection ended, for a `streamResume`; absent: it keeps none. */
  resumeSeconds?: number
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
export const MODEL_SHARE_STREAM_CANCEL_ACTION = 'streamCancel'
/**
 * Has the reply to a request go on over the connection that asks, after the one it came over ended.
 * `{ id, seq }`: the request, and the first part that did not arrive. Answered `{ ok: true }`, and the parts
 * from `seq` on follow, or `{ ok: false }` when the sharer does not have them: the reply is over then.
 * Only for a request whose `streamStart` said `resumes`, and only for the computer that sent it.
 */
export const MODEL_SHARE_STREAM_RESUME_ACTION = 'streamResume'
/** `{ signed }`: slips of the consumer, by themselves. The next request carries those the sharer has not taken, too. */
export const MODEL_SHARE_SIGN_ACTION = 'sign'

/**
 * What a `streamStart` carries: a request, a change of one or a piece, under
 * the id the consumer gave the request, by which it is billed. `signed`: the
 * slips for lines of the bill that the sharer has not said it took. They are
 * taken once the request is complete, before anything is served. `user`: the statement of a redeem, from somebody
 * who signed in after it; only to a sharer whose offer says it is not known. `resumes`: when the connection ends
 * the consumer asks for the rest of the reply with a `streamResume`; only to a sharer whose offer has `resumeSeconds`.
 */
export type ModelShareStreamStartRequest = { id: string; request: unknown; signed?: readonly Slip[]; user?: string; resumes?: true }

/** Slips one message can carry. */
export const SLIPS_MAX = 100
/** Slips that cannot be read count for nothing. */
export const readSlips = (value: unknown): Slip[] | null => {
  const slips = readAll(value, SLIPS_MAX, readSlip)
  return slips && slips.length > 0 ? slips : null
}

const hasOnly = (value: object, keys: readonly string[]): boolean => Object.keys(value).every(key => keys.includes(key))

export function readStreamStart(value: unknown): ModelShareStreamStartRequest | null {
  if (typeof value !== 'object' || value === null || !hasOnly(value, ['id', 'request', 'signed', 'user', 'resumes'])) return null
  const { id, request, signed, user, resumes } = value as Record<string, unknown>
  if (!isBillId(id) || request === undefined || (resumes !== undefined && resumes !== true)) return null
  const slips = readSlips(signed)
  return { id, request, ...(slips ? { signed: slips } : {}), ...readUser(user), ...(resumes ? { resumes } : {}) }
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
 * format is answered with the protocol error `bad_payload` instead. After an
 * `ok` the reply follows by itself, in parts, to its end. `kept`:
 * the sharer has this request now, and the next may be a change of it.
 */
export type ModelShareStreamStartReply = (
  | { ok: true }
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

/** `streamCancel` of the request with this `id`. One that is over or unknown is no error. */
export type ModelShareStreamCancelRequest = { id: string }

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

/** What a `streamCancel` is answered with. */
export type ModelShareStreamCancelReply = { bill: BillStatement | null }

export type ModelShareStreamResumeRequest = { id: string; seq: number }
export type ModelShareStreamResumeReply = { ok: boolean }

/** More parts than any reply has. */
const SEQ_MAX = 1_000_000_000

export function readStreamResume(value: unknown): ModelShareStreamResumeRequest | null {
  if (typeof value !== 'object' || value === null || !hasOnly(value, ['id', 'seq']) || Object.keys(value).length !== 2) return null
  const { id, seq } = value as Record<string, unknown>
  return isBillId(id) && Number.isSafeInteger(seq) && (seq as number) >= 0 && (seq as number) <= SEQ_MAX ? { id, seq: seq as number } : null
}

/**
 * Part `seq`, counted from 0, of the reply to the request `id`. `done`: it is
 * the last one, and `bill` comes with it. After a `streamResume` a part may come a second time, with the same content.
 */
export type ModelShareReplyPart = { id: string; seq: number; chunks: ModelShareChunk[]; done: boolean; bill?: BillStatement }
