import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dropDirectPage, hasDirectPage, onPageThere, setDirectPage } from '../../../browser/modelShare/direct/directPage'
import { giveUpWhenAwaited, openDirect, reachDirectly, stunFor, whenOpen, type DirectConnection } from '../../../browser/modelShare/direct/directSocket'
import { PART_BYTES, createPartJoiner, partsOf } from '../../../browser/modelShare/direct/parts'
import { servePeer } from '../../../browser/modelShare/direct/peerPage'
import { addressRoom, isAddressList, isDescription, triedAddresses, withTriedCandidates, type FromPeerPage, type PeerAddress } from '../../../browser/modelShare/direct/peerWire'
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

  const line = (address: string, transport = 'udp'): string => `a=candidate:1 1 ${transport} 2122260223 ${address} 50000 typ host generation 0\r\n`
  it('keeps the addresses another computer can have', () => {
    const kept = [
      '192.168.1.5', '10.0.0.2', '203.0.113.7', '100.64.0.9', '2001:db8::5', 'fd12:3456::1', '0a1b2c3d-1234-4abc-8def-0123456789ab.local',
    ].map(address => line(address)).join('')
    expect(withTriedCandidates(`${data}${kept}a=end-of-candidates\r\n`)).toBe(`${data}${kept}a=end-of-candidates\r\n`)
  })

  it.each([
    '127.0.0.1', '0.0.0.0', '169.254.169.254', '224.0.0.1', '255.255.255.255', '::1', '::', '::ffff:127.0.0.1', 'fe80::1', 'ff02::1', 'localhost', 'router.local', 'intranet.example',
  ])('leaves out %s', address => {
    expect(withTriedCandidates(data + line(address))).toBe(data)
  })

  it('leaves out TCP, and more addresses than a computer has', () => {
    expect(withTriedCandidates(data + line('192.168.1.5', 'tcp'))).toBe(data)
    const many = Array.from({ length: 60 }, (_, index) => line(`192.168.1.${index + 1}`)).join('')
    expect(withTriedCandidates(data + many).match(/a=candidate/g)).toHaveLength(24)
  })

  const later = (address: string, transport?: string): PeerAddress => ({ candidate: line(address, transport).trim().slice(2), of: 'abcd' })
  it('is followed by addresses under the same rule, which count with its own', () => {
    const room = addressRoom()
    withTriedCandidates(data + Array.from({ length: 22 }, (_, index) => line(`192.168.1.${index + 1}`)).join(''), room)
    const more = [later('127.0.0.1'), later('203.0.113.1', 'tcp'), later('router.local'), later('203.0.113.2'), later('203.0.113.3'), later('203.0.113.4')]
    expect(triedAddresses(more, room)).toEqual([later('203.0.113.2'), later('203.0.113.3')])
  })

  it('is followed by well-formed addresses only', () => {
    expect(isAddressList([])).toBe(true)
    expect(isAddressList([later('203.0.113.2')])).toBe(true)
    const odd = [
      null, {}, 'candidate:1', [null], [{ candidate: later('203.0.113.2').candidate }], [{ ...later('203.0.113.2'), of: '' }],
      [{ candidate: 'x', of: 'abcd' }], [{ candidate: 'candidate:1 1 udp 1 203.0.113.2 1 typ host\r\na=x', of: 'abcd' }],
      [{ candidate: `candidate:${'1'.repeat(600)}`, of: 'abcd' }], Array(25).fill(later('203.0.113.2')),
    ]
    for (const value of odd) expect(isAddressList(value)).toBe(false)
  })

  it('keeps every address when each of three servers sees another one, on several networks', () => {
    const networks = [1, 2, 3, 4, 5, 6].map(network => line(`192.168.${network}.5`) + line(`192.168.${network}.5`, 'tcp') +
      [1, 2, 3].map(server => line(`203.0.${network}.${server}`).replace('typ host', `typ srflx raddr 192.168.${network}.5 rport 50000`)).join(''))
    const full = data + networks.join('')
    expect(isDescription(full)).toBe(true)
    expect(withTriedCandidates(full).match(/typ srflx/g)).toHaveLength(18)
  })
})

it('asks no server for addresses behind a development relay, and these three otherwise', () => {
  expect(stunFor('ws://127.0.0.1:8787')).toEqual([])
  expect(stunFor('wss://relay.velloc.app')).toEqual([
    'stun:stun.cloudflare.com:3478', 'stun:stun.hitv.com:3478', 'stun:stun.chat.bilibili.com:3478',
  ])
})

describe('a description is given', () => {
  /** A connection whose addresses are found when the test says so. */
  class Gathering extends EventTarget {
    iceGatheringState = 'gathering'
    connectionState = 'new'
    localDescription = { sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n' }
    createDataChannel = (): EventTarget => new EventTarget()
    setLocalDescription = async (): Promise<void> => undefined
    close = (): void => undefined
    finds(type: string, address: string, relatedAddress: string | null = null): void {
      this.localDescription = { sdp: `${this.localDescription.sdp}a=candidate:1 1 udp 1 ${address} 50000 typ ${type}\r\n` }
      this.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { type, address, relatedAddress, protocol: 'udp' } }))
    }
    completes(): void {
      this.iceGatheringState = 'complete'
      this.dispatchEvent(new Event('icegatheringstatechange'))
    }
  }

  const gather = async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const peer = new Gathering()
    const { port1, port2 } = new MessageChannel()
    const given: string[] = []
    port1.onmessage = ({ data }: MessageEvent<FromPeerPage>) => void (data.t === 'description' && given.push(data.sdp))
    servePeer(port2, { type: 'peer.open', stun: ['stun:one', 'stun:silent'] }, () => peer as never)
    const passes = async (ms: number): Promise<string[]> => {
      await vi.advanceTimersByTimeAsync(ms)
      for (let turn = 0; turn < 3; turn += 1) await new Promise(resolve => setImmediate(resolve))
      return given
    }
    ends = () => port1.close()
    expect(await passes(0)).toEqual([])
    return { peer, passes }
  }
  let ends = (): void => undefined
  afterEach(() => {
    ends()
    vi.useRealTimers()
  })

  it('soon after the first public IPv4 address, though another server is silent', async () => {
    const { peer, passes } = await gather()
    peer.finds('host', '192.168.1.5')
    peer.finds('srflx', '203.0.113.7', '192.168.1.5')
    expect(await passes(50)).toEqual([])
    peer.finds('srflx', '203.0.113.8', '192.168.1.5')
    expect(await passes(50)).toHaveLength(1)
    expect((await passes(5_000))[0]).toMatch(/203\.0\.113\.7[^]*203\.0\.113\.8/)
    expect(await passes(0)).toHaveLength(1)
  })

  it('soon after it as well when the browser hides the local address', async () => {
    const { peer, passes } = await gather()
    peer.finds('host', '0a1b2c3d-1234-4abc-8def-0123456789ab.local')
    peer.finds('srflx', '203.0.113.7', '0.0.0.0')
    expect(await passes(100)).toHaveLength(1)
  })

  it('with the public address of every network, however late the second one comes', async () => {
    const { peer, passes } = await gather()
    peer.finds('host', '10.8.0.2')
    peer.finds('host', '192.168.1.5')
    peer.finds('srflx', '198.51.100.9', '10.8.0.2')
    expect(await passes(400)).toEqual([])
    peer.finds('srflx', '203.0.113.7', '192.168.1.5')
    expect((await passes(100))[0]).toMatch(/198\.51\.100\.9[^]*203\.0\.113\.7/)
  })

  it('at once when every server has answered', async () => {
    const { peer, passes } = await gather()
    peer.finds('srflx', '203.0.113.7')
    peer.completes()
    expect(await passes(0)).toHaveLength(1)
  })

  it.each([
    ['only addresses of the local network are known', 'host', '192.168.1.5'],
    ['the only public address is an IPv6 one', 'srflx', '2001:db8::5'],
  ])('after 1.5 seconds when %s', async (_, type, address) => {
    const { peer, passes } = await gather()
    peer.finds(type, address)
    expect(await passes(1_400)).toEqual([])
    expect(await passes(100)).toHaveLength(1)
  })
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

  describe('whose way is interrupted', () => {
    const interrupted = async (isAwaited: () => boolean) => {
      const [own] = await both()
      giveUpWhenAwaited(own, isAwaited)
      const closes: number[] = []
      own.addEventListener('close', event => closes.push(event.code))
      const told = new Promise<void>(resolve => (own as unknown as EventTarget).addEventListener('interrupted', () => resolve()))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      const peer = net.peers[0]!
      peer.turn('disconnected')
      await told
      const passes = async (ms: number): Promise<void> => {
        vi.advanceTimersByTime(ms)
        await new Promise(resolve => setImmediate(resolve))
        await new Promise(resolve => setImmediate(resolve))
      }
      return { peer, closes, passes }
    }
    afterEach(() => void vi.useRealTimers())

    it('go on when it comes back within half a minute', async () => {
      const { peer, closes, passes } = await interrupted(() => false)
      await passes(29_000)
      expect(closes).toEqual([])
      peer.turn('connected')
      await passes(60_000)
      expect(closes).toEqual([])
    })

    it('end after half a minute', async () => {
      const { closes, passes } = await interrupted(() => false)
      await passes(30_000)
      expect(closes).toHaveLength(1)
    })

    it('end sooner while something waits for it', async () => {
      const { closes, passes } = await interrupted(() => true)
      await passes(7_000)
      expect(closes).toEqual([])
      await passes(1_000)
      expect(closes).toHaveLength(1)
    })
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

  it('reach each other by addresses that were found after the descriptions', async () => {
    net.late = true
    const own = await reachDirectly(RELAY, net.open)!(
      async offer => {
        other = openDirect([], offer, net.open)!
        return { answer: await other.description, more: !other.isGathered() }
      },
      async mine => {
        if (!mine) return { addresses: await other.moreAddresses() }
        other.addAddresses(mine)
        return null
      },
    )
    opened.push(own, other.socket)
    expect(net.peers.map(peer => peer.told)).toEqual([['peer-1 203.0.113.11'], ['peer-0 203.0.113.10']])
  })

  it('go on giving late addresses after some could not be passed on', async () => {
    const { port1, port2 } = new MessageChannel()
    const finds = (address: PeerAddress): void => port2.postMessage({ t: 'address', address } satisfies FromPeerPage)
    const late = [7, 8, 9].map((last): PeerAddress => ({ candidate: `candidate:1 1 udp 1 203.0.113.${last} 5000 typ srflx`, of: 'abcd' }))
    const sdp = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
    port2.postMessage({ t: 'description', sdp } satisfies FromPeerPage)
    const passed: (PeerAddress[] | null)[] = []
    const reaching = reachDirectly(RELAY, () => port1)!(
      async () => ({ answer: sdp }),
      own => {
        passed.push(own)
        // Both ways to fail: at once, and as an answer that does not come.
        if (passed.length === 1) throw new Error('not now')
        return passed.length === 2 ? Promise.reject(new Error('no answer')) : Promise.resolve(null)
      },
    )
    const ended = expect(reaching).rejects.toThrow('no direct connection')
    for (const [index, address] of late.entries()) {
      finds(address)
      await until(() => expect(passed).toHaveLength(index + 1))
    }
    expect(passed).toEqual(late.map(address => [address]))
    port2.postMessage({ t: 'closed' } satisfies FromPeerPage)
    await ended
  })

  it('give many late addresses in lists the other side takes', async () => {
    const { port1, port2 } = new MessageChannel()
    const made = openDirect([], undefined, () => port1)!
    for (let index = 1; index <= 30; index += 1) {
      port2.postMessage({ t: 'address', address: { candidate: `candidate:1 1 udp 1 203.0.113.${index} 5000 typ srflx`, of: 'abcd' } } satisfies FromPeerPage)
    }
    port2.postMessage({ t: 'gathered' } satisfies FromPeerPage)
    await until(() => expect(made.isGathered()).toBe(true))
    const lists = [await made.moreAddresses(), await made.moreAddresses()]
    expect(lists.map(list => list?.length)).toEqual([24, 6])
    expect(lists.every(isAddressList)).toBe(true)
    expect(await made.moreAddresses()).toBeNull()
    made.socket.close()
  })

  it('say that no address will follow once all are known, or the connection is over', async () => {
    const made = openDirect([], undefined, net.open)!
    await made.description
    expect(made.isGathered()).toBe(true)
    expect(await made.moreAddresses()).toBeNull()
    made.socket.close()
    net.late = true
    const ended = openDirect([], undefined, net.open)!
    await ended.description
    expect(ended.isGathered()).toBe(false)
    const asked = ended.moreAddresses()
    ended.socket.close()
    expect(await asked).toBeNull()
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
