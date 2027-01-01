/**
 * Contract: the body of a model sharing invite (F-47): its fields, the limits
 * each one must meet, and the single byte form a body is written in.
 *
 * Security: every value is checked before use and a name is rejected when it
 * holds a character that could break out of, or reorder, the line it is shown
 * in. Nothing here is trusted beyond what the invite says about itself.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'

/** What a sharer can ask each person for, in the order the format wants. */
export const SHARE_ASKS = ['system', 'device', 'country', 'ip'] as const
export type ShareAsk = (typeof SHARE_ASKS)[number]

/** The asks in `value`, known ones once each and in their order; null when it is anything else. */
export function readAsks(value: unknown): ShareAsk[] | null {
  if (!Array.isArray(value)) return null
  const asks = SHARE_ASKS.filter(ask => value.includes(ask))
  return asks.length === value.length && asks.every((ask, index) => ask === value[index]) ? asks : null
}

export type InviteSnapshot = {
  sharerName: string
  /** Display names of the first shared models, at most 8. */
  modelNames: string[]
  modelCount: number
  /** Per person and day, or in all with `isBudget`; in hundredths of a US cent. */
  dailyAllowance: number
  /** Unix seconds. */
  useBy: number
  /** Unix seconds; 0 means sharing has no end date. */
  sharingEnds: number
  places: number
  asks: readonly ShareAsk[]
  /** The daily allowance is this person's as it is, also when they are not signed in. */
  isFixed?: true
  /** The amount does not begin anew: it lasts until it is used up or added to. */
  isBudget?: true
}

export type Invite = {
  room: Uint8Array
  inviteId: Uint8Array
  knock: Uint8Array
  sharerFingerprint: Uint8Array
  redeemCode: Uint8Array
  snapshot: InviteSnapshot
}

const MAX_TIME = 2 ** 40
const TOP_KEYS = ['r', 'i', 'k', 'f', 'c', 's'] as const
const SNAPSHOT_KEYS = ['n', 'm', 'mc', 'a', 'u', 'e', 'p', 'ap'] as const
/** Only in an invite that asks for something. */
const ASKS_KEY = 'w'
/** True, and only in an invite whose amount is a budget. */
const BUDGET_KEY = 'b'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function isForbiddenCodePoint(point: number): boolean {
  return (
    point <= 0x1f ||
    (point >= 0x7f && point <= 0x9f) ||
    (point >= 0xd800 && point <= 0xdfff) ||
    point === 0x061c ||
    point === 0x2028 ||
    point === 0x2029 ||
    point === 0x200e ||
    point === 0x200f ||
    (point >= 0x202a && point <= 0x202e) ||
    (point >= 0x2066 && point <= 0x2069)
  )
}

const VISIBLE = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]/u

/**
 * Lengths count Unicode code points; an unpaired surrogate iterates as itself and is refused.
 * Security: a name of characters nobody can see would look like no name, so one must be visible.
 */
export function isDisplayText(value: unknown, maxLength: number): value is string {
  if (typeof value !== 'string') return false
  let length = 0
  for (const char of value) {
    length += 1
    if (length > maxLength) return false
    if (isForbiddenCodePoint(char.codePointAt(0)!)) return false
  }
  return VISIBLE.test(value)
}

function bytesOf(value: unknown, byteLength: number): Uint8Array | null {
  if (typeof value !== 'string') return null
  const bytes = base64UrlDecode(value)
  return bytes && bytes.byteLength === byteLength ? bytes : null
}

/** The invite a parsed body describes, or null when any rule of the format is broken. */
export function inviteFromWire(wire: unknown): Invite | null {
  if (!isPlainObject(wire) || !hasExactly(wire, TOP_KEYS)) return null
  const room = bytesOf(wire.r, 32)
  const inviteId = bytesOf(wire.i, 16)
  const knock = bytesOf(wire.k, 16)
  const sharerFingerprint = bytesOf(wire.f, 32)
  const redeemCode = bytesOf(wire.c, 16)
  if (!room || !inviteId || !knock || !sharerFingerprint || !redeemCode) return null

  const s = wire.s
  if (!isPlainObject(s)) return null
  const asking = ASKS_KEY in s
  const isBudget = BUDGET_KEY in s
  if (!hasExactly(s, [...SNAPSHOT_KEYS, ...(asking ? [ASKS_KEY] : []), ...(isBudget ? [BUDGET_KEY] : [])])) return null
  if (isBudget && s[BUDGET_KEY] !== true) return null
  const asks = asking ? readAsks(s[ASKS_KEY]) : []
  if (!asks || (asking && asks.length === 0)) return null
  if (!isDisplayText(s.n, 40)) return null
  if (!Array.isArray(s.m) || s.m.length > 8) return null
  const modelNames: string[] = []
  for (const name of s.m as unknown[]) {
    if (!isDisplayText(name, 80)) return null
    modelNames.push(name)
  }
  if (!isIntegerIn(s.mc, modelNames.length, 1000)) return null
  if (!isIntegerIn(s.a, 0, 100_000_000)) return null
  if (!isIntegerIn(s.u, 1, MAX_TIME)) return null
  if (s.e !== 0 && !isIntegerIn(s.e, s.u, MAX_TIME)) return null
  if (!isIntegerIn(s.p, 1, 8)) return null
  if (typeof s.ap !== 'boolean') return null

  return {
    room,
    inviteId,
    knock,
    sharerFingerprint,
    redeemCode,
    snapshot: {
      sharerName: s.n,
      modelNames,
      modelCount: s.mc,
      dailyAllowance: s.a,
      useBy: s.u,
      sharingEnds: s.e as number,
      places: s.p,
      asks,
      ...(s.ap ? { isFixed: true as const } : {}),
      ...(isBudget ? { isBudget: true as const } : {}),
    },
  }
}

/** Whether the binary fields, the snapshot and its model list are there; their values are not checked. */
export function hasInviteShape(value: unknown): value is Invite {
  if (!isPlainObject(value) || !isPlainObject(value.snapshot)) return false
  const { room, inviteId, knock, sharerFingerprint, redeemCode, snapshot } = value
  return (
    [room, inviteId, knock, sharerFingerprint, redeemCode].every(field => ArrayBuffer.isView(field)) &&
    Array.isArray(snapshot.modelNames) &&
    Array.isArray(snapshot.asks)
  )
}

/** The body as it appears in a code, keys in the format's order. */
export function inviteToWire(invite: Invite): Record<string, unknown> {
  const s = invite.snapshot
  return {
    r: base64UrlEncode(invite.room),
    i: base64UrlEncode(invite.inviteId),
    k: base64UrlEncode(invite.knock),
    f: base64UrlEncode(invite.sharerFingerprint),
    c: base64UrlEncode(invite.redeemCode),
    s: {
      n: s.sharerName, m: [...s.modelNames], mc: s.modelCount, a: s.dailyAllowance, u: s.useBy, e: s.sharingEnds, p: s.places, ap: s.isFixed === true,
      ...(s.asks.length > 0 ? { [ASKS_KEY]: [...s.asks] } : {}),
      ...(s.isBudget ? { [BUDGET_KEY]: true } : {}),
    },
  }
}

/**
 * The one byte form of an invite's body. A reader compares it with the bytes
 * it was given, so a body with reordered or repeated keys, extra whitespace or
 * another spelling of a number never reads as valid.
 */
export function inviteBodyBytes(invite: Invite): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(inviteToWire(invite)))
}

/** Whether the invite can no longer be used at `now` (Unix seconds). */
export function isInviteExpired(invite: Invite, now: number): boolean {
  const { useBy, sharingEnds } = invite.snapshot
  return now > useBy || (sharingEnds !== 0 && now > sharingEnds)
}
