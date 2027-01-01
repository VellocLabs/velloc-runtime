import { servePeer } from '../../../browser/modelShare/direct/peerPage'
import type { PeerRequest } from '../../../browser/modelShare/direct/peerWire'

type Fire = (event: Record<string, unknown>) => void

class Target {
  private readonly listeners = new Map<string, Set<Fire>>()
  addEventListener(type: string, listener: Fire): void {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener))
  }
  protected fire(type: string, event: Record<string, unknown> = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, ...event })
  }
}

/** A data channel whose browser queue empties a little at a time. */
class FakeChannel extends Target {
  readyState = 'connecting'
  bufferedAmount = 0
  bufferedAmountLowThreshold = 0
  binaryType = ''
  other: FakeChannel | null = null
  largest = 0
  highest = 0
  private queue: Uint8Array[] = []
  private closing = false

  opened(other: FakeChannel): void {
    this.other = other
    this.readyState = 'open'
    this.fire('open')
  }
  send(part: Uint8Array): void {
    if (this.readyState !== 'open') throw new Error('InvalidStateError')
    this.queue.push(part.slice())
    this.bufferedAmount += part.byteLength
    this.largest = Math.max(this.largest, part.byteLength)
    this.highest = Math.max(this.highest, this.bufferedAmount)
    if (this.queue.length === 1) setTimeout(() => this.drain(), 0)
  }
  private drain(): void {
    const before = this.bufferedAmount
    for (const part of this.queue.splice(0, 4)) {
      this.bufferedAmount -= part.byteLength
      this.other?.fire('message', { data: part.buffer })
    }
    if (this.queue.length > 0) setTimeout(() => this.drain(), 0)
    if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.fire('bufferedamountlow')
    if (this.closing && this.queue.length === 0) this.gone()
  }
  close(): void {
    this.closing = true
    if (this.queue.length === 0) this.gone()
  }
  gone(): void {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.fire('close')
    this.other?.gone()
  }
}

class FakePeer extends Target {
  iceGatheringState = 'new'
  connectionState = 'new'
  localDescription: { sdp: string } | null = null
  readonly channel = new FakeChannel()
  /** Addresses of the other side that came after its description. */
  readonly told: string[] = []
  constructor(private readonly net: PeerNet, readonly name: string) {
    super()
  }
  createDataChannel(): FakeChannel {
    return this.channel
  }
  async setLocalDescription(): Promise<void> {
    this.localDescription = { sdp: `v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=${this.name}\r\n` }
    if (this.net.late) {
      this.iceGatheringState = 'gathering'
      // One public address is enough for a description to be given soon.
      const first = { type: 'srflx', address: '203.0.113.1', relatedAddress: '0.0.0.0', protocol: 'udp' }
      setTimeout(() => this.fire('icecandidate', { candidate: first }), 0)
      setTimeout(() => this.finds(), LATE_MS)
      return
    }
    this.complete()
  }
  private finds(): void {
    const address = `203.0.113.${this.net.peers.indexOf(this) + 10}`
    const candidate = `candidate:1 1 udp 1 ${address} 50000 typ srflx raddr 0.0.0.0 rport 0`
    this.fire('icecandidate', { candidate: { candidate, type: 'srflx', address, relatedAddress: '0.0.0.0', protocol: 'udp', usernameFragment: this.name } })
    this.complete()
  }
  private complete(): void {
    this.iceGatheringState = 'complete'
    this.fire('icegatheringstatechange')
  }
  async addIceCandidate({ candidate, usernameFragment }: { candidate: string; usernameFragment: string }): Promise<void> {
    this.told.push(`${usernameFragment} ${candidate.split(' ')[4]}`)
    this.net.heard()
  }
  async setRemoteDescription({ type, sdp }: { type: string; sdp: string }): Promise<void> {
    if (type !== 'answer') return
    const other = this.net.peers.find(peer => sdp.includes(`a=${peer.name}\r\n`))
    if (!other) throw new Error('no such peer')
    const meet = (): void => {
      this.channel.opened(other.channel)
      other.channel.opened(this.channel)
    }
    if (this.net.late) this.net.meeting = { peers: [this, other], meet }
    else if (this.net.reachable) queueMicrotask(meet)
    else this.net.waiting.push(meet)
  }
  turn(state: string): void {
    this.connectionState = state
    this.fire('connectionstatechange')
  }
  close(): void {
    this.channel.gone()
  }
}

/** After a description with one public address was given. */
const LATE_MS = 250

/** Computers that can reach each other, or not. Each connection asked for is held by a page of its own. */
export class PeerNet {
  readonly peers: FakePeer[] = []
  reachable = true
  /** Each finds the address the other needs only after its description was given. */
  late = false
  meeting: { peers: FakePeer[]; meet: () => void } | null = null
  /** Those that would have met had the net been `reachable`. */
  readonly waiting: (() => void)[] = []
  readonly requests: PeerRequest[] = []

  /** In place of the runtime host page. */
  readonly open = (request: PeerRequest): MessagePort => {
    this.requests.push(request)
    const { port1, port2 } = new MessageChannel()
    servePeer(port2, request, () => {
      const peer = new FakePeer(this, `peer-${this.peers.length}`)
      this.peers.push(peer)
      return peer as never
    })
    return port1
  }

  /** They meet once each was told the other's late address. */
  heard(): void {
    if (!this.meeting?.peers.every(peer => peer.told.length > 0)) return
    this.meeting.meet()
    this.meeting = null
  }

  /** Lets those meet that are still trying. */
  release(): void {
    for (const meet of this.waiting.splice(0)) meet()
  }

  /** The way between the computers is lost. */
  cut(): void {
    this.waiting.length = 0
    for (const peer of this.peers) peer.turn('failed')
  }
}
