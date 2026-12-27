/**
 * Contract: what the sharer's side keeps (F-47): this sharer's own identity,
 * the invites, the credentials and the two counts. Dates are Unix seconds.
 * `readShareState` turns what was read from disk into a state.
 *
 * Security: nothing on disk is trusted. A row that breaks any rule is dropped,
 * which takes access away and never gives it.
 */
import { isDisplayText } from '../invite/inviteBody'
import { SHARE_NAME_MAX, isDeviceKeyText, isFixedBytes, type ShareTier } from '../wire'

export const PEOPLE_LIMIT_MAX = 8
export const PEOPLE_LIMIT_DEFAULT = 5
export const DAILY_ALLOWANCE_MAX = 100_000_000
const TIME_MAX = 2 ** 40

export type ShareKeyJwk = { kty: 'EC'; crv: 'P-256'; x: string; y: string; d: string }

/** `awaiting`: redeemed, not yet approved. The last three have ended and never come back by themselves. */
export type CredentialStatus = 'awaiting' | 'active' | 'revoked' | 'declined' | 'left'

export type ShareCredential = {
  id: string
  /** How this person came; the only kind today. */
  kind: 'invite'
  /** The invite it was last redeemed from. */
  inviteId: string
  name: string
  tier: ShareTier
  /** Per day, in hundredths of a US cent. */
  dailyAllowance: number
  status: CredentialStatus
  paused: boolean
  /** 0 means no end date. */
  sharingEnds: number
  joinedAt: number
  /** When `status` became one of the ended ones, else 0. */
  endedAt: number
  /** Null from the moment a new invite was made for this person until it is redeemed. */
  deviceKey: string | null
  knock: string | null
}

export type ShareInvite = {
  id: string
  knock: string
  redeemCode: string
  /** The person's name for one place, else the sharer's label for the invite. */
  label: string
  places: number
  /** Places redeemed. A place is never given back. */
  used: number
  needsApproval: boolean
  tier: ShareTier
  dailyAllowance: number
  createdAt: number
  useBy: number
  sharingEnds: number
  cancelled: boolean
  /** The existing person this invite is for, when it replaces their computer. */
  forCredential: string | null
}

export type ShareState = {
  /** 32 random bytes; their hash names this sharer's room at the relay. */
  hostToken: string
  longTermKey: ShareKeyJwk
  sharerName: string
  peopleLimit: number
  /** People who may use the models at the same time; never above `peopleLimit`. */
  spotCount: number
  invites: readonly ShareInvite[]
  credentials: readonly ShareCredential[]
}

export type ShareIdentity = Pick<ShareState, 'hostToken' | 'longTermKey'>

export function emptyShareState(identity: ShareIdentity): ShareState {
  return {
    ...identity,
    sharerName: '',
    peopleLimit: PEOPLE_LIMIT_DEFAULT,
    spotCount: PEOPLE_LIMIT_DEFAULT,
    invites: [],
    credentials: [],
  }
}

/** The key limits, counters and usage rows are recorded under: a source and a number within it. */
export function identityOf(credential: Pick<ShareCredential, 'id' | 'kind'>): string {
  return `${credential.kind}:${credential.id}`
}

// ---- reading back ------------------------------------------------------------

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
const isTime = (value: unknown): value is number => isInt(value, 0, TIME_MAX)
const isId = (value: unknown): value is string => isFixedBytes(value, 16)
const isTier = (value: unknown): value is ShareTier =>
  value === 'light' || value === 'regular' || value === 'generous' || value === 'custom'
const STATUSES: readonly unknown[] = ['awaiting', 'active', 'revoked', 'declined', 'left']

function readKey(raw: unknown): ShareKeyJwk | null {
  if (!isDict(raw) || raw.kty !== 'EC' || raw.crv !== 'P-256') return null
  const { x, y, d } = raw
  if (!isFixedBytes(x, 32) || !isFixedBytes(y, 32) || !isFixedBytes(d, 32)) return null
  return { kty: 'EC', crv: 'P-256', x, y, d }
}

export function readCredential(raw: unknown): ShareCredential | null {
  if (!isDict(raw) || raw.kind !== 'invite') return null
  const { id, inviteId, name, tier, dailyAllowance, status, paused, sharingEnds, joinedAt, endedAt, deviceKey, knock } = raw
  if (!isId(id) || !isId(inviteId) || !isDisplayText(name, SHARE_NAME_MAX) || !isTier(tier)) return null
  if (!isInt(dailyAllowance, 0, DAILY_ALLOWANCE_MAX) || !STATUSES.includes(status) || typeof paused !== 'boolean') return null
  if (!isTime(sharingEnds) || !isTime(joinedAt) || !isTime(endedAt)) return null
  if ((deviceKey === null) !== (knock === null)) return null
  if (deviceKey !== null && !isDeviceKeyText(deviceKey)) return null
  if (knock !== null && !isId(knock)) return null
  const known = status as CredentialStatus
  const ended = known !== 'active' && known !== 'awaiting'
  if (ended !== endedAt > 0) return null
  return {
    id, kind: 'invite', inviteId, name, tier, dailyAllowance, status: known, paused, sharingEnds, joinedAt, endedAt,
    deviceKey: deviceKey as string | null,
    knock,
  }
}

export function readInviteRow(raw: unknown): ShareInvite | null {
  if (!isDict(raw)) return null
  const { id, knock, redeemCode, label, places, used, needsApproval, tier, dailyAllowance, createdAt, useBy, sharingEnds, cancelled, forCredential } = raw
  if (!isId(id) || !isId(knock) || !isId(redeemCode) || !isDisplayText(label, SHARE_NAME_MAX)) return null
  if (!isInt(places, 1, PEOPLE_LIMIT_MAX) || !isInt(used, 0, places)) return null
  if (typeof needsApproval !== 'boolean' || typeof cancelled !== 'boolean') return null
  if (!isTier(tier) || !isInt(dailyAllowance, 0, DAILY_ALLOWANCE_MAX)) return null
  if (!isTime(createdAt) || !isInt(useBy, 1, TIME_MAX) || !isTime(sharingEnds)) return null
  if (sharingEnds !== 0 && sharingEnds < useBy) return null
  if (forCredential !== null && !(isId(forCredential) && places === 1)) return null
  return {
    id, knock, redeemCode, label, places, used, needsApproval, tier, dailyAllowance, createdAt, useBy, sharingEnds, cancelled,
    forCredential,
  }
}

function readRows<T extends { id: string }>(raw: unknown, readOne: (row: unknown) => T | null): T[] {
  const rows = new Map<string, T>()
  const repeated = new Set<string>()
  for (const item of Array.isArray(raw) ? raw : []) {
    const row = readOne(item)
    if (!row) continue
    if (rows.has(row.id)) repeated.add(row.id)
    rows.set(row.id, row)
  }
  // Two rows with one id leave no way to tell which is meant.
  for (const id of repeated) rows.delete(id)
  return [...rows.values()]
}

/** The state in `raw`, or null when this sharer's own identity cannot be read from it. */
export function readShareState(raw: unknown): ShareState | null {
  if (!isDict(raw)) return null
  const longTermKey = readKey(raw.longTermKey)
  const { hostToken } = raw
  if (!longTermKey || !isFixedBytes(hostToken, 32)) return null
  const empty = emptyShareState({ hostToken, longTermKey })
  const peopleLimit = isInt(raw.peopleLimit, 1, PEOPLE_LIMIT_MAX) ? raw.peopleLimit : empty.peopleLimit
  return {
    ...empty,
    sharerName: isDisplayText(raw.sharerName, SHARE_NAME_MAX) ? raw.sharerName : '',
    peopleLimit,
    spotCount: isInt(raw.spotCount, 1, peopleLimit) ? raw.spotCount : peopleLimit,
    invites: readRows(raw.invites, readInviteRow),
    credentials: readRows(raw.credentials, readCredential),
  }
}
