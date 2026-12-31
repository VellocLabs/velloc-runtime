/**
 * Contract: the account service's protocol, version 1, as this client reads
 * and writes it (F-48). No I/O.
 *
 * Security: every answer crosses a trust boundary. A reader returns null for
 * anything that is not in the protocol's form, and keeps only the fields it
 * knows.
 */
import { BLANK_SLOT } from '../deviceKey/deviceKey'
import { base64UrlEncode } from '../modelShare/base64url'
import { source, utf8 } from '../modelShare/bytes'
import { isDisplayText } from '../modelShare/invite/inviteBody'
import { ACCOUNT_NAME_MAX, isAccountProvider, type Account, type AccountDevice, type AccountIdentity } from './accountState'

export const sha256Text = async (bytes: Uint8Array): Promise<string> =>
  base64UrlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', source(bytes))))

const randomText = (length: number): string => base64UrlEncode(crypto.getRandomValues(new Uint8Array(length)))

/** What proves, with the code from the browser, that this computer began the sign-in. */
export async function newVerifier(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomText(32)
  return { verifier, challenge: await sha256Text(utf8(verifier)) }
}

export type ProofParts = {
  origin: string
  method: string
  path: string
  /** Unix seconds by the service's clock. */
  time: number
  nonce: string
  /** SHA-256 of the token that goes with it, base64url. */
  tokenHash: string | null
  body: Uint8Array
}

export const newNonce = (): string => randomText(16)

/** What the computer's key signs for `account-request-v1`; the host puts the purpose before it. */
export async function proofMessage({ origin, method, path, time, nonce, tokenHash, body }: ProofParts): Promise<Uint8Array> {
  return utf8([origin, method, path, String(time), nonce, tokenHash ?? '-', await sha256Text(body)].join('\n'))
}

/** `Velloc-Proof` over the parts that were signed. */
export const proofHeader = (deviceId: string | null, { time, nonce }: Pick<ProofParts, 'time' | 'nonce'>, signature: Uint8Array): string =>
  `v1.${deviceId ?? '-'}.${time}.${nonce}.${base64UrlEncode(signature)}`

/** Whether `typed` can be the code of the sign-in page: the service ignores case, spaces and dashes. */
export const isTypedCode = (typed: string): boolean => /^[0-9a-z]{8}$/i.test(typed.replace(/[\s-]/g, ''))

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,64}$/.test(value)
/** An account's id is also the name of its key's slot. */
export const isAccountId = (value: unknown): value is string => isId(value) && value !== BLANK_SLOT
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{43}$/.test(value)
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0
const isToken = (value: unknown): value is string => typeof value === 'string' && /^[\w.~+/=-]{8,1024}$/.test(value)
/** Shown to the person as it is; dropped when it could not be. */
const textOr = (value: unknown, max: number): string | null => (isDisplayText(value, max) ? value : null)

function readIdentity(raw: unknown): AccountIdentity | null {
  if (!isFields(raw) || !isAccountProvider(raw.provider)) return null
  return { provider: raw.provider, email: textOr(raw.email, 320), login: textOr(raw.login, 64) }
}

export function readAccount(raw: unknown): Account | null {
  if (!isFields(raw) || !isAccountId(raw.id) || !isDisplayText(raw.name, ACCOUNT_NAME_MAX) || !Array.isArray(raw.identities)) return null
  const { picture } = raw
  const identities = raw.identities.map(readIdentity).filter(one => one !== null)
  if (identities.length === 0) return null
  return {
    id: raw.id,
    name: raw.name,
    picture: isFields(picture) && isId(picture.id) && isHash(picture.sha256) ? { id: picture.id, sha256: picture.sha256 } : null,
    identities,
  }
}

export type Tokens = { accessToken: string; refreshToken: string }

function readTokens(raw: Fields): Tokens | null {
  const { accessToken, refreshToken } = raw
  return isToken(accessToken) && isToken(refreshToken) ? { accessToken, refreshToken } : null
}

/** Which account a code is for. `isNew`: a sign-in with it makes the account. */
export function readWho(raw: unknown): { account: string; isNew: boolean } | null {
  return isFields(raw) && isAccountId(raw.account) && typeof raw.isNew === 'boolean' ? { account: raw.account, isNew: raw.isNew } : null
}

const STATEMENT = /^[\w.-]{1,1024}$/
/** What the service signed about this computer's key and the user id, for others to check; null when it gave none. */
export const readStatement = (value: unknown): string | null => (typeof value === 'string' && STATEMENT.test(value) ? value : null)

export type SessionAnswer = { tokens: Tokens; account: Account; userStatement: string | null; deviceId: string; outcome: 'signed_in' | 'created' | 'joined' }

export function readSession(raw: unknown): SessionAnswer | null {
  if (!isFields(raw) || !isId(raw.deviceId)) return null
  const tokens = readTokens(raw)
  const account = readAccount(raw.account)
  const { outcome } = raw
  if (!tokens || !account || (outcome !== 'signed_in' && outcome !== 'created' && outcome !== 'joined')) return null
  return { tokens, account, userStatement: readStatement(raw.userStatement), deviceId: raw.deviceId, outcome }
}

export function readRenewal(raw: unknown): { tokens: Tokens; account: Account; userStatement: string | null } | null {
  if (!isFields(raw)) return null
  const tokens = readTokens(raw)
  const account = readAccount(raw.account)
  return tokens && account ? { tokens, account, userStatement: readStatement(raw.userStatement) } : null
}

export function readDevices(raw: unknown): AccountDevice[] | null {
  if (!isFields(raw) || !Array.isArray(raw.devices)) return null
  const devices: AccountDevice[] = []
  for (const one of raw.devices as unknown[]) {
    if (!isFields(one) || !isId(one.id) || !isHash(one.fingerprint) || !isTime(one.lastUsedAt)) return null
    devices.push({
      id: one.id,
      name: textOr(one.name, 64) ?? '',
      os: textOr(one.os, 64) ?? '',
      fingerprint: one.fingerprint,
      lastUsedAt: one.lastUsedAt * 1000,
      signedIn: one.signedIn === true,
      current: one.current === true,
    })
  }
  return devices
}

/** The page to open in the browser: only one of the service itself. */
export function readServicePage(raw: unknown, origin: string): string | null {
  if (!isFields(raw) || typeof raw.url !== 'string') return null
  try {
    const url = new URL(raw.url)
    return url.origin === origin ? url.href : null
  } catch {
    return null
  }
}

/** The error of an answer that is not good, with the service's clock when it told it. */
export function readRefusal(raw: unknown): { code: string; time?: number } {
  if (!isFields(raw) || typeof raw.error !== 'string') return { code: '' }
  return { code: raw.error, ...(isTime(raw.time) ? { time: raw.time } : {}) }
}

/** Whether the answer about a key says that it is revoked. */
export function isRevokedKey(body: Uint8Array): boolean {
  try {
    const raw = JSON.parse(new TextDecoder().decode(body)) as unknown
    return isFields(raw) && isTime(raw.revokedAt)
  } catch {
    return false
  }
}

/** `image/jpeg` or `image/png` by the first bytes, else null. */
export function pictureType(bytes: Uint8Array): 'image/jpeg' | 'image/png' | null {
  const starts = (...head: number[]): boolean => head.every((byte, at) => bytes[at] === byte)
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ? 'image/png' : null
}

/** A Full name as an account can have it, cut to fit; empty when it cannot. */
export function accountName(fullName: string): string {
  const cut = Array.from(fullName.trim()).slice(0, ACCOUNT_NAME_MAX).join('').trim()
  return isDisplayText(cut, ACCOUNT_NAME_MAX) ? cut : ''
}
