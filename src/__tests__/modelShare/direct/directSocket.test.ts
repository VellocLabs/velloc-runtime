import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { dropDirectPage, hasDirectPage, onPageThere, setDirectPage } from '../../../browser/modelShare/direct/directPage'
import { openDirect, reachDirectly, stunFor, whenOpen, type DirectConnection } from '../../../browser/modelShare/direct/directSocket'
import { PART_BYTES, createPartJoiner, partsOf } from '../../../browser/modelShare/direct/parts'
import { isDescription } from '../../../browser/modelShare/direct/peerWire'
import type { SocketSurface } from '../../../browser/runtimeTransport'
import { until } from '../channel/harness'
import { PeerNet } from './fakePeers'

const filled = (length: number): Uint8Array => Uint8Array.from({ length }, (_, index) => (index * 7) % 251)

describe('a message in parts', () => {
  it('comes back as it was, whatever its size', () => {
    for (const size of [0, 1, PART_BYTES - 1, PART_BYTES, 3 * PART_BYTES + 5]) {
      const join = createPartJoiner(size)
      const parts = [...partsOf(filled(size))]
      expect(parts.every(part => part.byteLength <= PART_BYTES)).toBe(true)
      const answers = parts.map(join)
      expect(answers.slice(0, -1).every(answer => answer === null)).toBe(true)
      expect(new Uint8Array(answers.at(-1)!)).toEqual(filled(size))
    }
  })

  it('is refused when it is too large or no part', () => {
    const join = createPartJoiner(10)
    join(Uint8Array.of(0, ...filled(8)))
    expect(() => join(Uint8Array.of(0, ...filled(8)))).toThrow('too large')
    for (const odd of [Uint8Array.of(), Uint8Array.of(0), Uint8Array.of(2, 1)]) expect(() => createPartJoiner(10)(odd)).toThrow('not a part')
  })
})

describe('a description from the other computer', () => {
  const data = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
  it('is taken for data only', () => {
    expect(isDescription(data)).toBe(true)
    expect(isDescription(`${data}m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n`)).toBe(false)
    expect(isDescription('v=0\r\n')).toBe(false)
    expect(isDescription(data.padEnd(20_000, 'x'))).toBe(false)
    expect(isDescription({ sdp: data })).toBe(false)
  })
})

it('asks no server for addresses behind a development relay', () => {
  expect(stunFor('ws://127.0.0.1:8787')).toEqual([])
  expect(stunFor('wss://relay.velloc.app')).toHaveLength(1)
})

describe('two computers', () => {
  let net: PeerNet
  let other: DirectConnection
  const RELAY = 'ws://localhost:1'
  const reach = (): Promise<SocketSurface> =>
    reachDirectly(RELAY, net.open)!(async offer => {
      other = openDirect([], offer, net.open)!
      return { answer: await other.description }
    })
  const messagesOf = (socket: SocketSurface): Uint8Array[] => {
    const got: Uint8Array[] = []
    socket.addEventListener('message', event => got.push(new Uint8Array(event.data as ArrayBuffer)))
    return got
  }
  const opened: SocketSurface[] = []
  beforeEach(() => {
    net = new PeerNet()
  })
  afterEach(() => {
    for (const socket of opened.splice(0)) socket.close()
  })
  const both = async (): Promise<[SocketSurface, SocketSurface]> => {
    const own = await reach()
    await whenOpen(other.socket)
    opened.push(own, other.socket)
    return [own, other.socket]
  }

  it('carry messages of any size both ways, in order', async () => {
    const [own, theirs] = await both()
    const [atOwn, atTheirs] = [messagesOf(own), messagesOf(theirs)]
    const large = filled(3 * 1024 * 1024)
    own.send(large)
    own.send(Uint8Array.of(1, 2, 3))
    theirs.send(Uint8Array.of(4))
    await until(() => expect(atTheirs).toHaveLength(2))
    expect(atTheirs[0]!.byteLength).toBe(large.byteLength)
    expect(atTheirs[0]!.every((byte, index) => byte === large[index])).toBe(true)
    expect(atTheirs[1]).toEqual(Uint8Array.of(1, 2, 3))
    await until(() => expect(atOwn).toEqual([Uint8Array.of(4)]))
  })

  it('say how much is still to be sent, and leave the browser little at a time', async () => {
    const [own] = await both()
    own.send(filled(4 * 1024 * 1024))
    expect(own.bufferedAmount).toBe(4 * 1024 * 1024)
    await until(() => expect(own.bufferedAmount).toBe(0))
    const { channel } = net.peers[0]!
    expect(channel.highest).toBeLessThanOrEqual(1024 * 1024 + PART_BYTES)
    expect(channel.largest).toBeLessThanOrEqual(PART_BYTES)
  })

  it('get what was sent before a close', async () => {
    const [own, theirs] = await both()
    const got = messagesOf(theirs)
    const closes: number[] = []
    theirs.addEventListener('close', event => closes.push(event.code))
    own.send(filled(2 * 1024 * 1024))
    own.close()
    await until(() => expect(closes).toEqual([1006]))
    expect(got.map(message => message.byteLength)).toEqual([2 * 1024 * 1024])
    expect(own.readyState).toBe(3)
  })

  it('are told once when the way between them is lost', async () => {
    const [own, theirs] = await both()
    const closes: string[] = []
    own.addEventListener('close', () => closes.push('own'))
    theirs.addEventListener('close', () => closes.push('theirs'))
    net.cut()
    await until(() => expect(closes.sort()).toEqual(['own', 'theirs']))
  })

  it('are told when the page that holds the connection is gone', async () => {
    const page = new MessageChannel()
    let pages = 0
    const stop = onPageThere(() => (pages += 1))
    setDirectPage(page.port1)
    stop()
    expect(pages).toBe(1)
    const [own] = await both()
    const closes: number[] = []
    own.addEventListener('close', event => closes.push(event.code))
    dropDirectPage(new MessageChannel().port1)
    expect(closes).toEqual([])
    dropDirectPage(page.port1)
    expect(closes).toEqual([1006])
    expect(hasDirectPage()).toBe(false)
  })

  it('come to nothing when they cannot reach each other', async () => {
    net.reachable = false
    const reaching = reach()
    await until(() => expect(net.peers).toHaveLength(2))
    setTimeout(() => net.cut(), 20)
    await expect(reaching).rejects.toThrow('no direct connection')
    await until(() => expect(other.socket.readyState).toBe(3))
  })

  it('come to nothing when the other side wants the relay, or answers nonsense', async () => {
    for (const reply of [{ off: true }, { answer: 'hello' }, null]) {
      await expect(reachDirectly(RELAY, net.open)!(async () => reply)).rejects.toThrow('no direct connection')
    }
    expect(reachDirectly(RELAY, null)).toBeNull()
  })
})
