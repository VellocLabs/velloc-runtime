/**
 * Contract: reading and writing model sharing invites (F-47). `readInvite`
 * takes any text a person might paste or a link might deliver and returns
 * exactly one result; it never throws, and anything but a string reads as
 * `notAnInvite`. `writeInvite` produces the code and both links for an invite
 * and throws a RangeError when a field is missing or breaks the format.
 * Neither does any I/O.
 *
 * Security: an invite read here is only what the text claims. Reading one
 * makes no key and opens no connection.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { sameBytes, source } from '../bytes'
import { hasInviteShape, inviteBodyBytes, inviteFromWire, inviteToWire, isInviteExpired, type Invite } from './inviteBody'

export type { Invite, InviteSnapshot } from './inviteBody'

export const INVITE_LINK_BASE = 'https://share.velloc.app/s'
export const INVITE_APP_LINK_BASE = 'velloc://share/'

const PREFIX = /vshare([0-9]+)\./g
const CODE_CHARS = /^[A-Za-z0-9_-]*/
const MAX_RUN_LENGTH = 4096
const CHECK_BYTES = 4

export type InviteFailure = 'notAnInvite' | 'newerVersion' | 'incomplete' | 'invalid'

export type InviteReadResult =
  | {
      result: 'ok'
      invite: Invite
      /** Whether the invite can no longer be used at the reading time. */
      expired: boolean
      /** The code as read, without what stood around it: what a link to this invite carries. */
      code: string
    }
  | { result: InviteFailure }

export type InviteLinks = { code: string; link: string; appLink: string }

async function checkOf(body: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', source(body))
  return new Uint8Array(digest, 0, CHECK_BYTES)
}

async function readRun(found: string, now: number): Promise<InviteReadResult> {
  if (found.length > MAX_RUN_LENGTH) return { result: 'invalid' }
  let run = found
  if (!run.endsWith('0')) run = run.replace(/[-_]+$/, '')
  if (!run.endsWith('0')) return { result: 'incomplete' }
  const packed = base64UrlDecode(run.slice(0, -1))
  if (!packed || packed.byteLength < CHECK_BYTES) return { result: 'incomplete' }
  const body = packed.subarray(0, packed.byteLength - CHECK_BYTES)
  const check = packed.subarray(packed.byteLength - CHECK_BYTES)
  if (!sameBytes(check, await checkOf(body))) return { result: 'incomplete' }

  let wire: unknown
  try {
    wire = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body))
  } catch {
    return { result: 'invalid' }
  }
  const invite = inviteFromWire(wire)
  if (!invite || !sameBytes(inviteBodyBytes(invite), body)) return { result: 'invalid' }
  return { result: 'ok', invite, expired: isInviteExpired(invite, now), code: run }
}

/**
 * Reads the invite in `text` at `now` (Unix seconds). When the text holds
 * several, the first that reads `ok` wins; otherwise the result is the first
 * one's.
 */
export async function readInvite(text: string, now: number): Promise<InviteReadResult> {
  if (typeof text !== 'string') return { result: 'notAnInvite' }
  let first: InviteReadResult | null = null
  for (const match of text.matchAll(PREFIX)) {
    let outcome: InviteReadResult
    if (match[1] !== '1') {
      outcome = { result: 'newerVersion' }
    } else {
      const after = text.slice(match.index + match[0].length)
      outcome = await readRun(CODE_CHARS.exec(after)![0], now)
    }
    if (outcome.result === 'ok') return outcome
    first ??= outcome
  }
  return first ?? { result: 'notAnInvite' }
}

/** The code and both links for `invite`. `linkBase` is the address the invite page is served at. */
export async function writeInvite(invite: Invite, linkBase: string = INVITE_LINK_BASE): Promise<InviteLinks> {
  const checked = hasInviteShape(invite) ? inviteFromWire(inviteToWire(invite)) : null
  if (!checked) throw new RangeError('invite field out of range')
  const body = inviteBodyBytes(checked)
  const packed = new Uint8Array(body.byteLength + CHECK_BYTES)
  packed.set(body)
  packed.set(await checkOf(body), body.byteLength)
  const code = base64UrlEncode(packed) + '0'
  if (code.length > MAX_RUN_LENGTH) throw new RangeError('invite too long')
  return { code, link: `${linkBase}#vshare1.${code}`, appLink: `${INVITE_APP_LINK_BASE}#vshare1.${code}` }
}
