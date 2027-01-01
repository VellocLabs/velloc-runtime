/** Two members who are not connected, and one between them, who may be anybody. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { base64UrlDecode, base64UrlEncode } from '../../../browser/modelShare/base64url'
import { acceptSharerChannel, openConsumerChannel } from '../../../browser/modelShare/channel'
import { writeSettings, type ToldSettings } from '../../../browser/modelShare/space/bodies'
import { KINDS } from '../../../browser/modelShare/space/item'
import type { SpaceMessage } from '../../../browser/modelShare/space/messages'
import { createThroughMembers, PART_BYTES, type Connected, type ThroughMembers } from '../../../browser/modelShare/space/throughMembers'
import type { SocketSurface } from '../../../browser/runtimeTransport'
import { SpaceNet, type Member, type Way } from './net'

const SPACE = 'AAECAwQFBgcICQoLDA0ODw'
let clock: { ms: number }
let net: SpaceNet
beforeEach(() => {
  clock = { ms: 1_800_000_000_000 }
  net = new SpaceNet(SPACE, clock)
})
afterEach(async () => {
  for (const { node } of net.members.values()) await node.close()
})

type Seen = { messages: (Uint8Array | string)[]; closes: number[] }
const watch = (socket: SocketSurface): Seen => {
  const seen: Seen = { messages: [], closes: [] }
  socket.addEventListener('message', event => {
    const { data } = event as MessageEvent
    seen.messages.push(typeof data === 'string' ? data : new Uint8Array(data as ArrayBuffer))
  })
  socket.addEventListener('close', event => void seen.closes.push((event as CloseEvent).code))
  return seen
}
const bytes = (...of: number[]): Uint8Array => new Uint8Array(of)
const rules = (creator: string, patch: Partial<ToldSettings>): ToldSettings => ({
  version: 1, epoch: 1, ledgerPeriod: 1, name: '', whoShares: 'members', rosterSeenBy: 'members', ledgerSeenBy: 'members', forwarding: 'members',
  join: 'linkSecret', approval: false, admins: [creator], kept: null, secretId: '',
  balance: { period: 'none', floor: 0, adders: 'none', start: 0 }, ...patch,
})
const code = Uint8Array.from({ length: 16 }, (_, at) => at + 1)

type Made = { a: Member; b: Member; c: Member; dialled: { from: string; socket: SocketSurface; seen: Seen }[] }
/** `a` and `c` are connected to `b` and not to each other; `b` made the space. `secured`: `c` shares over what is dialled. */
const three = async (patch: Partial<ToldSettings> = {}, over: { forwards?(): boolean } = {}, secured?: (proven: Promise<unknown>) => void): Promise<Made> => {
  const dialled: Made['dialled'] = []
  const b = await net.join(null, over)
  const a = await net.join(b.id)
  const c: Member = await net.join(b.id, {
    onDial: (from, socket) => {
      const accepted = secured && acceptSharerChannel(socket, { key: c.key, lookup: () => ({ kind: 'redeemCode', code }) })
      accepted?.handshake.catch(() => undefined)
      if (accepted) secured(accepted.handshake)
      dialled.push({ from, socket: accepted?.socket ?? socket, seen: watch(accepted?.socket ?? socket) })
    },
  })
  await b.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(rules(b.id, patch)) }])
  net.connect(a, b)
  net.connect(c, b)
  await net.settle()
  return { a, b, c, dialled }
}
type Raw = { t: string; from?: string; data?: string }
const carried = (): Raw[] => net.sent.flatMap(({ batch }) => batch as readonly Raw[])
const kinds = (): Set<string> => new Set(carried().map(({ t }) => t))
/** Carries on until it is so; what encrypts takes time of its own. */
const until = async (isSo: () => boolean): Promise<void> => {
  for (let round = 0; round < 400 && !isSo(); round += 1) {
    await net.settle()
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

describe('a member connected to two others', () => {
  it('carries what they send each other, whole and in order, and its end', async () => {
    const { a, c, dialled } = await three()
    const socket = a.node.dial(c.id)!
    const seen = watch(socket)
    const long = Uint8Array.from({ length: PART_BYTES * 2 + 5 }, (_, at) => at & 255)
    socket.send(bytes(1, 2))
    socket.send(long)
    await net.settle()
    expect(dialled.map(({ from }) => from)).toEqual([a.id])
    expect(dialled[0]!.seen.messages).toEqual([bytes(1, 2), long])
    dialled[0]!.socket.send(bytes(3))
    await net.settle()
    expect(seen.messages).toEqual([bytes(3)])
    socket.close(4001)
    await net.settle()
    expect([seen.closes, dialled[0]!.seen.closes]).toEqual([[4001], [4001]])
  })

  it('is not listened to any longer when it sends parts without end', async () => {
    const { a, b, c, dialled } = await three()
    a.node.dial(c.id)!.send(bytes(1))
    await net.settle()
    const { id } = carried().find(({ t }) => t === 'via') as Raw & { id: string }
    const line = c.node.attach({ peer: b.id, way: 'direct', send: () => undefined }, false)
    await line.take([{ t: 'peers', space: SPACE, n: 1, peers: [[a.id, 1]] }])
    const flood = Array.from({ length: 60 }, () => ({ t: 'via', space: SPACE, from: a.id, to: c.id, id, data: 'AQ' }))
    for (let times = 0; times < 60; times += 1) await line.take(flood)
    const heard = dialled[0]!.seen.messages.length
    expect(heard).toBeLessThanOrEqual(3_001)
    await line.take(flood)
    expect(dialled[0]!.seen.messages.length).toBe(heard)
  })

  it('carries many small ones that were sent at once', async () => {
    const { a, c, dialled } = await three()
    const socket = a.node.dial(c.id)!
    for (let at = 0; at < 200; at += 1) socket.send(bytes(at))
    await net.settle()
    expect(dialled[0]!.seen.messages).toEqual(Array.from({ length: 200 }, (_, at) => bytes(at)))
  })

  it('tells nobody of who is reached through another, and takes nothing for another from there', async () => {
    const { a, b, c } = await three()
    const d = await net.join(b.id)
    const sent: unknown[] = []
    const line = a.node.attach({ peer: d.id, way: 'member', send: batch => void sent.push(...batch) }, false)
    const before = net.sent.length
    await line.take([{ t: 'peers', space: SPACE, n: 1, peers: [[c.id, 1]] }])
    for (let times = 0; times < 20; times += 1) await line.take([{ t: 'via', space: SPACE, from: d.id, to: b.id, id: base64UrlEncode(new Uint8Array(8)), open: 1, data: 'AQ' }])
    await net.settle()
    const since = (net.sent.slice(before).flatMap(({ batch }) => batch) as Raw[]).concat(sent as Raw[])
    expect(since.filter(({ t }) => t === 'via' || t === 'peers')).toEqual([])
    // And it is not listened to any longer there.
    sent.length = 0
    await line.take([{ t: 'want', space: SPACE, streams: [[b.id, '', 0]] }])
    expect(sent).toEqual([])
  })

  it('ends it for both when one of the two ways is gone', async () => {
    const { a, b, c, dialled } = await three()
    const socket = a.node.dial(c.id)!
    const seen = watch(socket)
    socket.send(bytes(1))
    await net.settle()
    net.cut(b, c)
    await net.settle()
    expect([seen.closes, dialled[0]!.seen.closes]).toEqual([[1006], [1006]])
    expect(a.node.dial(c.id)).toBeNull()
  })

  it('offers no way when it does not want to pass anything on', async () => {
    const { a, c } = await three({}, { forwards: () => false })
    expect(a.node.dial(c.id)).toBeNull()
  })

  it.each([
    ['as in a share with the people it invited', { forwarding: 'none', rosterSeenBy: 'sharers', whoShares: 'creator', ledgerSeenBy: 'pair' }],
    ['where the rules let nobody forward', { forwarding: 'none' }],
    ['where members do not see each other', { rosterSeenBy: 'sharers' }],
  ] as [string, Partial<ToldSettings>][])('tells nobody of another and carries nothing, %s, also when asked to', async (_, patch) => {
    const { a, b, c, dialled } = await three(patch)
    expect(a.node.dial(c.id)).toBeNull()
    const before = net.sent.length
    const line = b.node.attach({ peer: a.id, way: 'direct', send: () => undefined }, false)
    await line.take([{ t: 'via', space: SPACE, from: a.id, to: c.id, id: base64UrlEncode(new Uint8Array(8)), open: 1, data: 'AQ' }])
    await net.settle()
    expect([kinds().has('peers'), kinds().has('via'), kinds().has('have'), dialled.length]).toEqual([false, false, false, 0])
    expect(JSON.stringify(net.sent.slice(before).filter(({ to }) => to === c.id))).not.toContain(a.id)
    // And nothing at all that one of the two was sent names the other.
    expect(JSON.stringify(net.sent.filter(({ from, to }) => from === b.id && to === a.id))).not.toContain(c.id)
    expect(JSON.stringify(net.sent.filter(({ from, to }) => from === b.id && to === c.id))).not.toContain(a.id)
  })
})

describe('the channel of model sharing over a member', () => {
  /** What the one between does with each part on its way to the sharer. */
  const between = (b: Member, c: Member, change: (part: Raw, index: number) => Raw[]): Way => {
    let index = 0
    return ({ from, to, batch }) => [from !== b.id || to !== c.id ? batch : (batch as readonly Raw[]).flatMap(one => (one.t === 'via' && one.data ? change(one, (index += 1)) : [one]))]
  }
  const opened = async (way?: (b: Member, c: Member) => Way, key?: Member['key']) => {
    let proven: Promise<unknown> = Promise.resolve(null)
    const made = await three({}, {}, one => void (proven = one))
    const { a, b, c, dialled } = made
    net.way = way?.(b, c) ?? null
    const channel = openConsumerChannel(a.node.dial(c.id)!, {
      identity: { kind: 'redeem', key: a.key, inviteId: new Uint8Array(16), redeemCode: code },
      sharerFingerprint: new Uint8Array(await crypto.subtle.digest('SHA-256', (key ?? c.key).publicKey as BufferSource)),
    })
    const seen = watch(channel.socket)
    let state: 'waits' | 'open' | 'failed' = 'waits'
    channel.handshake.then(() => (state = 'open'), () => (state = 'failed'))
    await until(() => state !== 'waits')
    return { ...made, channel, seen, state: () => state, proven: () => proven, sharer: () => dialled[0]!.seen }
  }

  it('proves both ends to each other, and who is between reads nothing of it', async () => {
    const { a, channel, state, proven, sharer } = await opened()
    expect(state()).toBe('open')
    channel.socket.send('what nobody between may read')
    await until(() => sharer().messages.length > 0)
    expect(((await proven()) as { publicKey: Uint8Array }).publicKey).toEqual(a.key.publicKey)
    expect(sharer().messages).toEqual(['what nobody between may read'])
    const parts = carried().filter(({ t, data }) => t === 'via' && data)
    expect(parts.length).toBeGreaterThan(2)
    for (const { data } of parts) expect(new TextDecoder().decode(base64UrlDecode(data!)!)).not.toContain('nobody between')
  })

  it('does not open to somebody else than who was dialled', async () => {
    const { b, state } = await opened(undefined, (await net.join(null)).key)
    expect([b.id.length > 0, state()]).toEqual([true, 'failed'])
  })

  it.each([
    ['alters', (part: Raw) => [{ ...part, data: base64UrlEncode(base64UrlDecode(part.data!)!.map((byte, at, all) => (at === all.length - 1 ? byte ^ 1 : byte))) }]],
    ['sends twice', (part: Raw) => [part, part]],
  ] as const)('ends and passes on nothing false when who is between %s something', async (_, change) => {
    let isOn = false
    const { channel, seen, sharer } = await opened((b, c) => between(b, c, part => (isOn ? change(part) : [part])))
    isOn = true
    channel.socket.send('one')
    channel.socket.send('two')
    await until(() => sharer().closes.length > 0 && seen.closes.length > 0)
    expect([sharer().closes.length, seen.closes.length]).toEqual([1, 1])
    expect(['one', 'two'].slice(0, sharer().messages.length)).toEqual(sharer().messages)
    expect(sharer().messages.length).toBeLessThan(2)
  })

  it('takes nothing that comes after something who is between left out', async () => {
    let isOn = false
    let count = 0
    const { channel, sharer } = await opened((b, c) => between(b, c, part => (isOn && (count += 1) === 1 ? [] : [part])))
    isOn = true
    channel.socket.send('left out')
    channel.socket.send('after it')
    await until(() => sharer().closes.length > 0)
    expect([sharer().messages, sharer().closes.length]).toEqual([[], 1])
  })

  it('fails, and does not hang on what is made up, when who is between answers the handshake with nonsense', async () => {
    const { state } = await opened((b, c) => between(b, c, part => [{ ...part, data: base64UrlEncode(new Uint8Array(40)) }]))
    expect(state()).toBe('failed')
  })
})

describe('what a member passes on', () => {
  const to = (member: string, over: Partial<Connected> = {}): Connected => ({ member, isDirect: false, link: 1, ...over })
  type Sent = { to: string; message: SpaceMessage }
  const made = (over: { me?: string; members?: string[]; links?: Connected[]; forwards?(): boolean; isOpen?(link: number): boolean; onDial?: (from: string, socket: SocketSurface) => void } = {}): { it: ThroughMembers; sent: Sent[] } => {
    const sent: Sent[] = []
    return {
      sent,
      it: createThroughMembers({
        space: SPACE, me: over.me ?? 'b', now: () => clock.ms, isOn: () => true, forwards: over.forwards ?? (() => true), isOpen: over.isOpen ?? (() => true),
        isMember: one => (over.members ?? ['a', 'b', 'c', 'd', 'e', 'f', 'g']).includes(one),
        neighbours: () => over.links ?? ['a', 'c', 'd', 'e', 'f', 'g'].map((member, link) => ({ member, isDirect: false, link })),
        send: (to, message) => void sent.push({ to, message }),
        ...(over.onDial ? { onDial: over.onDial } : {}),
      }),
    }
  }
  const via = (from: string, to: string, size = 1, id = 'x') =>
    ({ t: 'via', space: SPACE, from, to, id, isOpening: true, data: new Uint8Array(size), isMore: false, end: null }) as const
  const ends = (sent: readonly Sent[]): string[] => sent.flatMap(({ to, message }) => (message.t === 'via' && message.end === 1006 ? [to] : []))
  const atC = { me: 'c', links: [to('b')] }

  it('is under the name of who sent it, between members it is connected to', () => {
    const one = made()
    one.it.hearVia('a', via('d', 'c'))
    expect(one.sent).toEqual([])
    const stranger = made({ members: ['a', 'b'] })
    stranger.it.hearVia('a', via('a', 'c'))
    expect(ends(stranger.sent)).toEqual(['a'])
    const far = made({ links: [to('a')] })
    far.it.hearVia('a', via('a', 'c'))
    expect(ends(far.sent)).toEqual(['a'])
  })

  it('is so much in a minute for two and no more, and both hear that it is over', () => {
    const { it: middle, sent } = made()
    for (let part = 0; part < 8; part += 1) middle.hearVia('a', via('a', 'c', PART_BYTES))
    expect([sent.length, ends(sent)]).toEqual([8, []])
    middle.hearVia('a', via('a', 'c', PART_BYTES))
    expect(ends(sent).sort()).toEqual(['a', 'c'])
    clock.ms += 60_000
    sent.length = 0
    middle.hearVia('a', via('a', 'c', PART_BYTES))
    expect([sent.length, ends(sent)]).toEqual([1, []])
  })

  it('is so many parts in a minute, however small, so that who passes them on is not taken for who sent them', () => {
    const { it: middle, sent } = made()
    for (let part = 0; part < 300; part += 1) middle.hearVia('a', via('a', 'c', 0))
    expect(ends(sent)).toEqual([])
    middle.hearVia('a', via('a', 'c', 0))
    expect(ends(sent).sort()).toEqual(['a', 'c'])
    sent.length = 0
    for (const other of ['d', 'e']) for (let part = 0; part < 300; part += 1) middle.hearVia('a', via('a', other, 0))
    expect(ends(sent).length).toBeGreaterThan(0)
  })

  it('is nothing where it does not want to pass on, also when asked to', () => {
    const { it: middle, sent } = made({ forwards: () => false })
    middle.hearVia('a', via('a', 'c'))
    expect([sent.length, ends(sent).sort()]).toEqual([2, ['a', 'c']])
  })

  it('is offered again over another connection, and not twice over the same', () => {
    const links = [to('a'), to('c', { link: 2 })]
    let forwards = true
    const { it: middle, sent } = made({ links, forwards: () => forwards })
    const told = (): string[] => sent.splice(0).map(one => one.to)
    middle.tell()
    expect(told()).toEqual(['a', 'c'])
    middle.tell()
    expect(told()).toEqual([])
    links[0] = to('a', { link: 3 })
    middle.tell()
    expect(told()).toEqual(['a'])
    // Also that there is nobody any more.
    forwards = false
    links[0] = to('a', { link: 4 })
    middle.tell()
    expect(told()).toEqual(['a', 'c'])
    // And to who was away in between.
    const [first] = links.splice(0, 1)
    middle.tell()
    told()
    links.unshift({ ...first!, link: 5 })
    middle.tell()
    expect(told()).toEqual(['a'])
  })

  it('goes over who is connected directly, where there is a choice', () => {
    const { it: one, sent } = made({ me: 'a', links: [to('b'), to('d', { isDirect: true }), to('e')] })
    for (const [member, isDirect] of [['b', false], ['d', true], ['e', true]] as const) one.hearPeers(member, 1, { n: 1, peers: [{ member: 'c', isDirect }] })
    one.dial('c')!.send(bytes(1))
    expect(sent.map(({ to: hop }) => hop)).toEqual(['d'])
  })

  it('is refused once for each connection and so often in a minute, so that nobody is made to send as much as they get', () => {
    const { it: middle, sent } = made()
    for (let part = 0; part < 2_000; part += 1) middle.hearVia('a', via('a', 'c', 0))
    expect([sent.length, ends(sent).sort()]).toEqual([302, ['a', 'c']])
    for (let part = 0; part < 2_000; part += 1) middle.hearVia('a', via('a', 'c', 0, `x${part}`))
    expect(ends(sent).filter(hop => hop === 'c').length).toBe(100)
  })

  it('goes on when the connection it was offered over ends and another is there, and what comes late over the old one changes nothing', () => {
    const links = [to('b')]
    const gone = new Set<number>()
    const { it: one } = made({ me: 'a', links, isOpen: link => !gone.has(link) })
    one.hearPeers('b', 1, { n: 1, peers: [{ member: 'c', isDirect: false }] })
    const seen = watch(one.dial('c')!)
    links[0] = to('b', { link: 2, isDirect: true })
    gone.add(1)
    one.tell()
    expect(seen.closes).toEqual([])
    // Said later over the older of the two counts, and what was said before it does not.
    one.hearPeers('b', 2, { n: 3, peers: [{ member: 'c', isDirect: true }] })
    one.hearPeers('b', 1, { n: 2, peers: [] })
    one.tell()
    expect(seen.closes).toEqual([])
    expect(one.dial('c')).not.toBeNull()
    one.hearPeers('b', 1, { n: 4, peers: [] })
    expect([seen.closes, one.dial('c')]).toEqual([[1006], null])
  })

  it('is not offered for long over who does not say it again on the connection that is left', () => {
    const links = [to('b')]
    const gone = new Set<number>()
    const { it: one } = made({ me: 'a', links, isOpen: link => !gone.has(link) })
    one.hearPeers('b', 1, { n: 1, peers: [{ member: 'c', isDirect: false }] })
    links[0] = to('b', { link: 2 })
    gone.add(1)
    one.tell()
    expect(one.dial('c')).not.toBeNull()
    clock.ms += 10_000
    expect(one.dial('c')).toBeNull()
  })

  it('goes to several over the same one as long as each has room', () => {
    const { it: one, sent } = made({ me: 'a', links: [to('b')] })
    one.hearPeers('b', 1, { n: 1, peers: ['c', 'd'].map(member => ({ member, isDirect: false })) })
    const sockets = ['c', 'd'].map(member => one.dial(member)!)
    for (let at = 0; at < 200; at += 1) for (const socket of sockets) socket.send(bytes(1))
    expect([sent.length, ends(sent)]).toEqual([400, []])
    for (let at = 0; at < 101; at += 1) sockets[0]!.send(bytes(1))
    expect([ends(sent), sockets.map(({ readyState }) => readyState)]).toEqual([['b'], [3, 1]])
  })

  it('ends when who is between is no member any more', () => {
    const members = ['a', 'b', 'c']
    const { it: one, sent } = made({ me: 'a', links: [to('b')], members })
    one.hearPeers('b', 1, { n: 1, peers: [{ member: 'c', isDirect: false }] })
    const seen = watch(one.dial('c')!)
    members.splice(1, 1)
    one.tell()
    expect(seen.closes).toEqual([1006])
    // The other end hears of it while there is a way.
    expect(ends(sent)).toEqual(['b'])
  })

  it('is ended for who still holds a connection that is none here, and for all when this member goes', () => {
    const { it: end, sent } = made({ ...atC, onDial: () => undefined })
    end.hearVia('b', { ...via('a', 'c'), isOpening: false })
    expect(sent.map(({ to: hop, message }) => [hop, message.t === 'via' && [message.from, message.to, message.end]])).toEqual([['b', ['c', 'a', 1006]]])
    // An end is not answered with another.
    end.hearVia('b', { ...via('a', 'c'), isOpening: false, end: 1006 })
    expect(sent.length).toBe(1)
    end.hearVia('b', via('a', 'c', 1, 'y'))
    end.close()
    expect(ends(sent.slice(1))).toEqual(['b'])
  })

  it('is not given on as whole when it was broken off', () => {
    let seen: Seen | undefined
    const { it: end } = made({ ...atC, onDial: (_, socket) => void (seen = watch(socket)) })
    end.hearVia('b', { ...via('a', 'c', 9), isMore: true })
    end.hearVia('b', { ...via('a', 'c', 0), isOpening: false, end: 1006 })
    expect(seen).toEqual({ messages: [], closes: [1006] })
  })

  it('is so much in a minute for all together', () => {
    const { it: middle, sent } = made()
    for (const to of ['c', 'd', 'e', 'f']) for (let part = 0; part < 8; part += 1) middle.hearVia('a', via('a', to, PART_BYTES))
    expect([sent.length, ends(sent)]).toEqual([32, []])
    middle.hearVia('a', via('a', 'g'))
    expect(ends(sent).sort()).toEqual(['a', 'g'])
  })

  it('opens only so many sockets of one member, and so many in all, and none where nobody takes them', () => {
    const opened: string[] = []
    const end = made({ ...atC, onDial: from => void opened.push(from) })
    for (let at = 0; at < 6; at += 1) end.it.hearVia('b', via('a', 'c', 1, `x${at}`))
    expect([opened.length, ends(end.sent)]).toEqual([4, ['b', 'b']])
    for (const from of ['d', 'e', 'f', 'g']) for (let at = 0; at < 4; at += 1) end.it.hearVia('b', via(from, 'c', 1, `x${at}`))
    expect(opened.length).toBe(16)
    const nobody = made(atC)
    nobody.it.hearVia('b', via('a', 'c'))
    expect(ends(nobody.sent)).toEqual(['b'])
  })

  it('is not gathered without bound when a message never ends, nor in empty parts', () => {
    let seen: Seen | undefined
    const end = made({ ...atC, onDial: (_, socket) => void (seen = watch(socket)) })
    for (let part = 0; part < 40 && seen?.closes.length !== 1; part += 1) end.it.hearVia('b', { ...via('a', 'c', PART_BYTES), isOpening: part === 0, isMore: true })
    expect([seen!.closes, seen!.messages.length]).toEqual([[1006], 0])
  })

  it('goes over one member and no further', () => {
    const { it: middle, sent } = made({ links: [to('a'), to('c')] })
    middle.hearPeers('c', 1, { n: 1, peers: [{ member: 'd', isDirect: false }] })
    middle.hearVia('a', via('a', 'd'))
    expect([sent.every(({ to }) => to === 'a'), ends(sent)]).toEqual([true, ['a']])
  })
})
