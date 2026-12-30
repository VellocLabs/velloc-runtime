/**
 * Contract: the consumer's way through the relay (F-47). `dialSharer` opens
 * one connection, shows its knock value and resolves with the socket once the
 * relay has paired it with a leg of the sharer. It dials once and never again;
 * whether to try again is the caller's to decide.
 *
 * Security: the relay's word is a hint only. That it lets nobody in, or
 * calls the share paused, says neither that the sharer is offline nor that
 * this device was removed, and nothing is ever deleted because of it. The
 * knock value travels in the first message, never in the address.
 */
import type { SocketSurface } from '../../runtimeTransport'
import { base64UrlDecode } from '../base64url'
import { CLOSE_VERSION_UNSUPPORTED } from '../channel'
import { DeviceKeyError, type DeviceKey, type DeviceKeyProblem } from '../../deviceKey/deviceKey'
import { CLOSE_SHARE_REFUSED, isShareRefusal, type ShareRefusal } from '../wire'

/**
 * Why no usable connection came of it, or why one ended; a `ShareRefusal` is the sharer's own word, a
 * `DeviceKeyProblem` is about this computer's key: `key_unavailable` says nothing that is worth keeping.
 */
export type LinkFailure = 'relay_unreachable' | 'sharer_offline' | 'version_mismatch' | DeviceKeyProblem | ShareRefusal

export class LinkError extends Error {
  /** `ofPlace`: found out with one place at the sharer, and no word about another. */
  constructor(readonly failure: LinkFailure, readonly ofPlace = false) {
    super(`shared model connection: ${failure}`)
    this.name = 'LinkError'
  }
}

export type DialOptions = {
  /** `wss://host`, without a trailing slash. */
  base: string
  /** Both base64url. */
  room: string
  knock: string
  createSocket(url: string): SocketSurface
  /** Asks the relay where this computer connects from, and is given what it said once paired. */
  onWhere?: (where: Record<string, unknown>) => void
  openTimeoutMs?: number
  pairTimeoutMs?: number
}

const OPEN_TIMEOUT_MS = 10_000
/** The relay gives up on a leg nobody claimed after about ten seconds. */
const PAIR_TIMEOUT_MS = 15_000
const CLOSE_NOT_ADMITTED = 4001
const CLOSE_NOT_CLAIMED = 4002
/** The sharer paused it, there or not. */
const CLOSE_PAUSED = 4003

const FAILURE_OF_CLOSE: ReadonlyMap<number, LinkFailure> = new Map([
  [CLOSE_NOT_ADMITTED, 'sharer_offline'],
  [CLOSE_NOT_CLAIMED, 'sharer_offline'],
  [CLOSE_PAUSED, 'paused'],
])

/** The relay's word that it paired this connection, or null for any other message. */
function readPaired(data: unknown): Record<string, unknown> | null {
  if (typeof data !== 'string') return null
  try {
    const message = JSON.parse(data) as Record<string, unknown> | null
    return message?.t === 'paired' ? message : null
  } catch {
    return null
  }
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

export function dialSharer(options: DialOptions): Promise<SocketSurface> {
  return new Promise((resolve, reject) => {
    let socket: SocketSurface
    try {
      socket = options.createSocket(`${options.base}/r/${hex(base64UrlDecode(options.room)!)}/rt`)
    } catch {
      reject(new LinkError('relay_unreachable'))
      return
    }
    let opened = false
    let timer: ReturnType<typeof setTimeout>
    const settle = (): void => {
      clearTimeout(timer)
      socket.removeEventListener('open', onOpen)
      socket.removeEventListener('message', onMessage)
      socket.removeEventListener('close', onClose)
      socket.removeEventListener('error', onError)
    }
    const fail = (failure: LinkFailure, ofPlace = false): void => {
      settle()
      try {
        socket.close(1000)
      } catch {
        /* already gone */
      }
      reject(new LinkError(failure, ofPlace))
    }
    const onOpen = (): void => {
      opened = true
      clearTimeout(timer)
      timer = setTimeout(() => fail('sharer_offline'), options.pairTimeoutMs ?? PAIR_TIMEOUT_MS)
      socket.send(JSON.stringify({ t: 'knock', value: options.knock, ...(options.onWhere ? { where: true } : {}) }))
    }
    const onMessage = (event: MessageEvent): void => {
      const paired = readPaired(event.data)
      if (!paired) return
      settle()
      if (typeof paired.where === 'object' && paired.where !== null) options.onWhere?.(paired.where as Record<string, unknown>)
      resolve(socket)
    }
    // The relay does not say whether the sharer is away or only this knock value is not let in.
    const onClose = (event: CloseEvent): void =>
      fail((opened && FAILURE_OF_CLOSE.get(event.code)) || 'relay_unreachable', opened && event.code === CLOSE_NOT_ADMITTED)
    const onError = (): void => {
      // Its close follows and carries the code; an error with none after it runs into the timeout.
      if (socket.readyState === 3) fail('relay_unreachable')
    }
    timer = setTimeout(() => fail('relay_unreachable'), options.openTimeoutMs ?? OPEN_TIMEOUT_MS)
    socket.addEventListener('open', onOpen)
    socket.addEventListener('message', onMessage)
    socket.addEventListener('close', onClose)
    socket.addEventListener('error', onError)
  })
}

/** `key` for one handshake, and why it did not sign, which a channel ends without telling; null: it did, or was not asked to. */
export function watchedKey(key: DeviceKey): { key: DeviceKey; failure(): DeviceKeyProblem | null } {
  let failure: DeviceKeyProblem | null = null
  const sign: DeviceKey['sign'] = (purpose, message) => key.sign(purpose, message).catch((error: unknown) => {
    failure = error instanceof DeviceKeyError ? error.code : 'key_unavailable'
    throw error
  })
  return { key: { ...key, sign }, failure: () => failure }
}

/** What the end of an encrypted channel means. Only a refusal sealed by the sharer is taken as one. */
export function failureOfClose(event: { code?: number; reason?: string; wasClean?: boolean }): LinkFailure {
  if (event.code === CLOSE_VERSION_UNSUPPORTED) return 'version_mismatch'
  if (event.code === CLOSE_SHARE_REFUSED && event.wasClean && isShareRefusal(event.reason)) return event.reason
  return 'sharer_offline'
}
