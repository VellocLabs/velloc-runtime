/**
 * Contract: redeems one place of an invite over a connection of its own
 * (F-47): one request, one reply, and the connection is over. Rejects with a
 * `LinkError` when no reply came. The place may have been taken then; asking
 * again with the same key lands on it and takes no other.
 */
import type { SocketSurface } from '../../runtimeTransport'
import { base64UrlDecode } from '../base64url'
import type { DeviceKey } from '../../deviceKey/deviceKey'
import { ChannelFailure, openConsumerChannel } from '../channel'
import { readRedeemReply, type RedeemReply, type RedeemRequest } from '../wire'
import { LinkError, failureOfClose, watchedKey } from './relayDial'

/** Longer than the sharer takes to save the place. */
const REPLY_TIMEOUT_MS = 20_000

export type RedeemOptions = {
  /** The place becomes this computer's. */
  key: DeviceKey
  inviteId: string
  redeemCode: string
  sharerFingerprint: string
  request: RedeemRequest
  replyTimeoutMs?: number
}

export async function redeemOver(under: SocketSurface, options: RedeemOptions): Promise<RedeemReply> {
  const watched = watchedKey(options.key)
  const { socket, handshake } = openConsumerChannel(under, {
    identity: {
      kind: 'redeem',
      key: watched.key,
      inviteId: base64UrlDecode(options.inviteId)!,
      redeemCode: base64UrlDecode(options.redeemCode)!,
    },
    sharerFingerprint: base64UrlDecode(options.sharerFingerprint)!,
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const reply = new Promise<RedeemReply>((resolve, reject) => {
    socket.addEventListener('message', (event: MessageEvent) => {
      const read = readRedeemReply(event.data)
      if (read) resolve(read)
      else reject(new LinkError('version_mismatch'))
    })
    socket.addEventListener('close', (event: CloseEvent) => reject(new LinkError(failureOfClose(event))))
    timer = setTimeout(() => reject(new LinkError('sharer_offline')), options.replyTimeoutMs ?? REPLY_TIMEOUT_MS)
  })
  reply.catch(() => undefined)
  try {
    await handshake
    socket.send(JSON.stringify(options.request))
    return await reply
  } catch (error) {
    const unsigned = watched.failure()
    if (unsigned) throw new LinkError(unsigned)
    if (error instanceof ChannelFailure) throw new LinkError(failureOfClose({ code: error.code }))
    throw error
  } finally {
    clearTimeout(timer)
    socket.close(1000)
  }
}
