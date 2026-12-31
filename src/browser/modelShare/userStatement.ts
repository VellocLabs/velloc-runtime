/**
 * Contract: the account service's statement of which user id a computer's key
 * has (F-47, F-48): `velloc-user-v1.<payload>.<signature>`. A guest brings it,
 * and the sharer reads it here. It asks nobody: the public halves of the keys
 * that sign it are built in.
 *
 * Security: a statement is not secret, so it says nothing about who sent it.
 * `readUserStatement` therefore takes the key that the connection proved and
 * answers an id only when the statement is about that one. Whatever is wrong
 * with it, the answer is null, as if none had come.
 */
import { accountOriginFrom, ACCOUNT_SERVICE, isLocalOrigin } from '../account/accountOrigin'
import { isAccountId } from '../account/accountProtocol'
import { base64UrlDecode } from './base64url'
import { source, utf8 } from './bytes'

export type UserKey = { kid: string; publicKey: string }

/**
 * The keys of the service in use: the one that signs now and the next one. One
 * that somebody else has seen is taken out, and every id it signs with it.
 */
export const USER_KEYS: readonly UserKey[] = [
  {
    kid: 'i7et2_xMrSwNtir-',
    publicKey: 'BJ5443FW7zz-Wpjs-2cmnah3hGh-vH0VLmaEh7iLzwR7YBxC9x22ZXRjX_8dc3u9Bbj5kjRnnGAYFZpzN65rMsY',
  },
]

/** Signs for the service that runs on a developer's or a test's own machine; its private half is public. */
const LOCAL_USER_KEY: UserKey = {
  kid: 'HRNpMxr6vzvncAzI',
  publicKey: 'BB9HBhIe6qGttXlGdTQi7JSPumXhkd3kQfjdDq9RuUUzZiZ9uPW_Oh4Wh6zkqxy12xgjAoVD9AVenNRrljGocuY',
}

export type UserIssuer = { origin: string; keys: readonly UserKey[] }

/** Security: the key for local services counts only while this app itself signs in to one, never for the real service. */
export function userIssuerFor(accountOverride: unknown): UserIssuer {
  const origin = accountOriginFrom(accountOverride)
  return { origin, keys: isLocalOrigin(origin) ? [LOCAL_USER_KEY] : USER_KEYS }
}
export const REAL_USER_ISSUER: UserIssuer = { origin: ACCOUNT_SERVICE, keys: USER_KEYS }

const LABEL = 'velloc-user-v1'
/** Longest a statement may hold, and how far two clocks may be apart, in seconds. */
const LIFE_SECONDS = 24 * 3600
const LEEWAY_SECONDS = 300
const PUBLIC_KEY_BYTES = 65
const SIGNATURE_BYTES = 64

type Payload = { iss: string; kid: string; iat: number; exp: number; sub: string; key: string }

const isSeconds = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0

function readPayload(body: string): Payload | null {
  const bytes = base64UrlDecode(body)
  if (!bytes) return null
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const { iss, kid, iat, exp, sub, key } = raw as Record<string, unknown>
  if (typeof iss !== 'string' || typeof kid !== 'string' || typeof key !== 'string' || !isAccountId(sub)) return null
  return isSeconds(iat) && isSeconds(exp) ? { iss, kid, iat, exp, sub, key } : null
}

const partsOf = (statement: string): { body: string; signature: string } | null => {
  const [label, body, signature, ...more] = statement.split('.')
  return label === LABEL && body !== undefined && signature !== undefined && more.length === 0 ? { body, signature } : null
}

const isOver = ({ exp }: Payload, now: number): boolean => now > exp + LEEWAY_SECONDS

/** Whether `statement` can still be shown to a sharer at `now`, unix seconds. Not a check of who signed it. */
export function isStatementLive(statement: string, now: number): boolean {
  const parts = partsOf(statement)
  const payload = parts && readPayload(parts.body)
  return payload !== null && now < payload.exp
}

async function isSigned(publicKey: string, signature: string, message: string): Promise<boolean> {
  const point = base64UrlDecode(publicKey)
  const signed = base64UrlDecode(signature)
  if (point?.byteLength !== PUBLIC_KEY_BYTES || signed?.byteLength !== SIGNATURE_BYTES) return false
  try {
    const key = await crypto.subtle.importKey('raw', source(point), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, source(signed), source(utf8(message)))
  } catch {
    return false
  }
}

/** The user id of the computer that proved to have `deviceKey`, base64url, or null. `now`: unix seconds. */
export async function readUserStatement(statement: string, issuer: UserIssuer, deviceKey: string, now: number): Promise<string | null> {
  const parts = partsOf(statement)
  const payload = parts && readPayload(parts.body)
  if (!payload || payload.iss !== issuer.origin || payload.key !== deviceKey) return null
  const { iat, exp } = payload
  if (exp <= iat || exp - iat > LIFE_SECONDS || iat > now + LEEWAY_SECONDS || isOver(payload, now)) return null
  const known = issuer.keys.find(({ kid }) => kid === payload.kid)
  return known && (await isSigned(known.publicKey, parts.signature, `${LABEL}.${parts.body}`)) ? payload.sub : null
}
