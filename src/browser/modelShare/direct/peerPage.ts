/**
 * Contract: one direct connection, held by the runtime host page for the
 * runtime (F-47) and loaded when the first is asked for. It gathers this
 * side's addresses, says its description once and each address found after it, and then carries whole
 * messages both ways in order. It ends when either side closes, when the way
 * between the two is lost, or when it never came about; the port says so once.
 * What was handed over before a `close` is still sent, unless the way is interrupted.
 */
import { MAX_MESSAGE_BYTES } from '../channel/limits'
import { createPartJoiner, partsOf } from './parts'
import type { FromPeerPage, PeerRequest, ToPeerPage } from './peerWire'

/** An address found later than this is not waited for, and follows the description. */
const GATHER_MS = 1_500
/** Left for further addresses once every network's public IPv4 one is known: a STUN server that is silent holds nothing up. */
const MORE_MS = 100
/** Descriptions exchanged and both sides trying included. */
const OPEN_MS = 20_000
const IPV4 = /^[\d.]+$/
/** A way that is interrupted often comes back by itself. The runtime gives up sooner when something waits for it. */
const INTERRUPTED_MS = 30_000
/** For what is still to be sent when it is closed. */
const CLOSE_MS = 5_000
/** Bytes left to the browser's own queue at a time. */
const QUEUE_HIGH = 1024 * 1024
const QUEUE_LOW = 256 * 1024

type Peer = Pick<RTCPeerConnection,
  'createDataChannel' | 'setLocalDescription' | 'setRemoteDescription' | 'addIceCandidate' | 'localDescription' | 'iceGatheringState' |
  'connectionState' | 'addEventListener' | 'close'>

export function servePeer(
  port: MessagePort,
  request: PeerRequest,
  make: (config: RTCConfiguration) => Peer = config => new RTCPeerConnection(config),
): void {
  const say = (message: FromPeerPage, transfer: Transferable[] = []): void => port.postMessage(message, transfer)
  let peer: Peer | null = null
  let channel: RTCDataChannel | null = null
  let over = false
  let closing = false
  let interrupted = false
  let lost: ReturnType<typeof setTimeout> | undefined
  const queue: { part: Uint8Array<ArrayBuffer>; done: number }[] = []
  const join = createPartJoiner(MAX_MESSAGE_BYTES)

  const end = (): void => {
    if (over) return
    over = true
    clearTimeout(late)
    clearTimeout(lost)
    queue.length = 0
    peer?.close()
    say({ t: 'closed' })
    port.close()
  }
  const late = setTimeout(end, OPEN_MS)

  const pump = (): void => {
    if (over || channel?.readyState !== 'open') return
    while (queue.length > 0 && channel.bufferedAmount < QUEUE_HIGH) {
      const { part, done } = queue.shift()!
      channel.send(part)
      if (done > 0) say({ t: 'sent', bytes: done })
    }
    // Its `close` comes once everything handed over was sent.
    if (closing && queue.length === 0) channel.close()
  }

  const gathered = (from: Peer): Promise<void> =>
    new Promise(resolve => {
      const look = (): void => {
        if (from.iceGatheringState === 'complete') resolve()
      }
      from.addEventListener('icegatheringstatechange', look)
      // IPv4 only: the other side may have no IPv6. A browser that hides local addresses gives names, and uses one network.
      const local = new Set<string>()
      const mapped = new Set<string>()
      const isEnough = (): boolean => mapped.size > 0 && [...local].every(address => mapped.has(address))
      from.addEventListener('icecandidate', ({ candidate }) => {
        if (!candidate?.address || !IPV4.test(candidate.address)) return
        if (candidate.type === 'host' && candidate.protocol === 'udp') local.add(candidate.address)
        if (candidate.type !== 'srflx') return
        mapped.add(candidate.relatedAddress ?? '')
        if (isEnough()) setTimeout(() => isEnough() && resolve(), MORE_MS)
      })
      setTimeout(resolve, GATHER_MS)
      look()
    })

  const start = async (): Promise<void> => {
    const made = make({ iceServers: request.stun.map(urls => ({ urls })) })
    peer = made
    made.addEventListener('connectionstatechange', () => {
      clearTimeout(lost)
      if (made.connectionState === 'failed' || made.connectionState === 'closed') return end()
      if (over) return
      interrupted = made.connectionState === 'disconnected'
      if (interrupted) {
        lost = setTimeout(end, INTERRUPTED_MS)
        say({ t: 'interrupted' })
      } else if (made.connectionState === 'connected') say({ t: 'restored' })
    })
    let isDescribed = false
    made.addEventListener('icecandidate', ({ candidate }) => {
      if (!isDescribed || over || !candidate?.candidate || !candidate.usernameFragment || candidate.protocol !== 'udp') return
      say({ t: 'address', address: { candidate: candidate.candidate, of: candidate.usernameFragment } })
    })
    made.addEventListener('icegatheringstatechange', () => {
      if (made.iceGatheringState === 'complete' && !over) say({ t: 'gathered' })
    })
    // Agreed on beforehand, so a channel the other side opens on its own is never listened to.
    const data = made.createDataChannel('model-share', { negotiated: true, id: 0 })
    channel = data
    data.binaryType = 'arraybuffer'
    data.bufferedAmountLowThreshold = QUEUE_LOW
    data.addEventListener('open', () => {
      clearTimeout(late)
      say({ t: 'open' })
      pump()
    })
    data.addEventListener('bufferedamountlow', pump)
    data.addEventListener('close', end)
    data.addEventListener('message', event => {
      try {
        if (!(event.data instanceof ArrayBuffer)) throw new Error('not a part')
        const message = join(new Uint8Array(event.data))
        if (message && !over) say({ t: 'data', data: message }, [message])
      } catch {
        end()
      }
    })
    if (request.offer !== undefined) await made.setRemoteDescription({ type: 'offer', sdp: request.offer })
    await made.setLocalDescription()
    await gathered(made)
    isDescribed = true
    if (!over) say({ t: 'description', sdp: made.localDescription!.sdp })
  }

  port.addEventListener('message', (event: MessageEvent<ToPeerPage>) => {
    if (over) return
    const message = event.data
    if (message.t === 'answer') peer?.setRemoteDescription({ type: 'answer', sdp: message.sdp }).catch(end)
    else if (message.t === 'address') {
      // One of an earlier try, or one the browser cannot use, is no reason to end.
      const { candidate, of } = message.address
      peer?.addIceCandidate({ candidate, sdpMLineIndex: 0, usernameFragment: of }).catch(() => undefined)
    } else if (message.t === 'data') {
      if (closing) return
      const bytes = message.data.byteLength
      for (const part of partsOf(new Uint8Array(message.data))) queue.push({ part, done: 0 })
      queue[queue.length - 1]!.done = bytes
      pump()
    } else {
      closing = true
      if (channel?.readyState !== 'open' || interrupted) return end()
      setTimeout(end, CLOSE_MS)
      pump()
    }
  })
  port.addEventListener('close', end)
  port.start()
  start().catch(end)
}
