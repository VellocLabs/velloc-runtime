/** Members of a space over connections that lose, reorder and repeat what is said, and members who do what nobody may. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { writeSettings, writeTotal, type ToldSettings } from '../../../browser/modelShare/space/bodies'
import { KINDS, signItem, type ItemHead } from '../../../browser/modelShare/space/item'
import { STREAM_ITEMS_MAX } from '../../../browser/modelShare/space/itemStore'
import { packMessage, readBatch, type SpaceMessage } from '../../../browser/modelShare/space/messages'
import type { Row } from '../../../browser/modelShare/space/spaceNode'
import { newDeviceKey } from '../../deviceKey/memoryKeys'
import { SpaceNet, heldBy, seeded, type Member } from './net'

const SPACE = 'AAAAAAAAAAAAAAAAAAAAAA'
const START = 1_800_000_000_000

const rulesOf = (creator: string, patch: Partial<ToldSettings> = {}): ToldSettings => ({
  version: 1, epoch: 1, ledgerPeriod: 1, name: '', whoShares: 'members', rosterSeenBy: 'members', ledgerSeenBy: 'members', forwarding: 'members',
  join: 'password', approval: false, admins: [creator], kept: null, balance: { period: 'none', floor: 0, adders: 'none', start: 1000 }, ...patch,
})
/** One who shares with people who do not hear of each other. */
const INVITED: Partial<ToldSettings> = { whoShares: 'creator', rosterSeenBy: 'sharers', ledgerSeenBy: 'pair', forwarding: 'none', join: 'linkSecret' }
const settingsRow = (creator: string, patch: Partial<ToldSettings> = {}): Row => ({ kind: KINDS.settings, key: '', peer: null, body: writeSettings(rulesOf(creator, patch)) })
const totalRow = (about: string, spent: number, peer: string | null = null): Row =>
  ({ kind: KINDS.total, key: about, peer, body: writeTotal({ ledgerPeriod: 1, period: 0, earned: spent, spent: 0 }) })

let clock: { ms: number }
let net: SpaceNet
beforeEach(() => {
  clock = { ms: START }
  net = new SpaceNet(SPACE, clock)
})
afterEach(async () => {
  for (const { node } of net.members.values()) await node.close()
})

const room = async (size: number, patch: Partial<ToldSettings> = {}): Promise<Member[]> => {
  const creator = await net.join(null)
  const members = [creator]
  while (members.length < size) members.push(await net.join(creator.id))
  await creator.node.write([settingsRow(creator.id, patch)])
  return members
}
const messagesIn = (batch: readonly unknown[]): SpaceMessage[] => readBatch(batch) ?? []
const allEqual = (members: readonly Member[]): void => {
  const [first, ...rest] = members
  for (const member of rest) expect(heldBy(member)).toBe(heldBy(first!))
}

describe('members who are connected', () => {
  it('hold the same after one exchange, whoever of them wrote it', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    await b!.node.write([totalRow(a!.id, 5)])
    await net.settle()
    allEqual([a!, b!])
    expect(b!.node.audience().whoShares).toBe('members')
  })

  it('say nothing more once they hold the same, and only what they have when they meet again', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    const before = net.sent.length
    clock.ms += 3_600_000
    await a!.node.write([settingsRow(a!.id)])
    await net.settle()
    expect(net.sent.length - before).toBe(0)
    net.cut(a!, b!)
    net.connect(a!, b!)
    await net.settle()
    expect(net.sent.slice(before).map(({ batch }) => messagesIn(batch).map(({ t }) => t))).toEqual([['digest'], ['digest']])
  })

  it('pass on what they hear, over a chain and in a ring', async () => {
    const members = await room(6)
    for (let at = 1; at < 6; at += 1) net.connect(members[at - 1]!, members[at]!)
    net.connect(members[5]!, members[0]!)
    await net.settle()
    await members[3]!.node.write([totalRow(members[0]!.id, 7)])
    await net.settle()
    allEqual(members)
  })

  it.each(Array.from({ length: 24 }, (_, at) => at + 1))('come to hold the same through loss, disorder and repeats, seed %i', async seed => {
    const random = seeded(seed)
    const members = await room(8)
    const pairs = members.flatMap((a, at) => members.slice(at + 1).map(b => [a, b] as const))
    net.pick = count => Math.floor(random() * count)
    net.way = ({ batch }) => (random() < 0.15 ? [] : random() < 0.15 ? [batch, batch] : [batch])
    for (let round = 0; round < 12; round += 1) {
      const [a, b] = pairs[Math.floor(random() * pairs.length)]!
      if (random() < 0.3) net.cut(a, b)
      else net.connect(a, b)
      const writer = members[Math.floor(random() * 8)]!
      const about = members[Math.floor(random() * 8)]!
      clock.ms += Math.floor(random() * 20_000)
      if (writer !== about) await writer.node.write([totalRow(about.id, Math.floor(random() * 1_000))])
      if (random() < 0.5) await net.settle()
    }
    // What was lost is found at the latest when everyone meets again.
    net.way = null
    for (const [a, b] of pairs) net.cut(a, b)
    for (let at = 1; at < 8; at += 1) net.connect(members[at - 1]!, members[at]!)
    await net.settle()
    allEqual(members)
  })

  it('ask another when the first does not answer', async () => {
    const [a, b, c] = await room(3)
    net.connect(a!, c!)
    await net.settle()
    net.way = ({ from, batch }) => (from === a!.id && messagesIn(batch).some(({ t }) => t === 'items') ? [] : [batch])
    net.connect(a!, b!)
    await net.settle()
    expect(heldBy(b!)).toBe('')
    net.connect(b!, c!)
    await net.settle()
    clock.ms += 11_000
    await b!.node.write([])
    // The next word of any of them is enough to look again.
    net.cut(b!, c!)
    net.connect(b!, c!)
    await net.settle()
    allEqual([a!, b!, c!])
  })
})

describe('somebody who comes back', () => {
  it('reads what they held from their file, and asks for nothing', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    const held = heldBy(b!)
    net.leave(b!)
    await b!.node.close()
    const again = await net.join(a!.id, { key: b!.key, files: b!.files })
    expect(heldBy(again)).toBe(held)
    const before = net.sent.length
    net.connect(a!, again)
    await net.settle()
    expect(net.sent.slice(before).flatMap(({ batch }) => messagesIn(batch)).every(({ t }) => t === 'digest')).toBe(true)
  })

  it('with a damaged file, or one of another space, begins with nothing and gets it all again', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    await b!.node.close()
    const good = JSON.parse(new TextDecoder().decode(b!.files.stored!)) as { items: string[] }
    for (const stored of ['{', 'null', '{"version":9}', JSON.stringify({ ...good, space: 'BBBBBBBBBBBBBBBBBBBBBB' }), JSON.stringify({ ...good, items: [1, 'A', good.items[0]!.slice(4)] })]) {
      net.leave(b!)
      b!.files.stored = new TextEncoder().encode(stored)
      const again = await net.join(a!.id, { key: b!.key, files: b!.files })
      expect(heldBy(again)).toBe('')
      net.connect(a!, again)
      await net.settle()
      allEqual([a!, again])
      net.leave(again)
      await again.node.close()
    }
  })

  it('having lost what they wrote, gets it back from others and goes on after it', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    clock.ms += 5_000
    await a!.node.write([totalRow(b!.id, 50)])
    await net.settle()
    net.leave(a!)
    await a!.node.close()
    const again = await net.join(null, { key: a!.key })
    // Its clock is behind, and it wrote something before it heard.
    clock.ms -= 3_000
    await again.node.write([totalRow(b!.id, 1)])
    net.connect(again, b!)
    await net.settle()
    allEqual([again, b!])
    await again.node.write([totalRow(b!.id, 60)])
    await net.settle()
    allEqual([again, b!])
    expect([...b!.node.store().values()].find(({ by }) => by === a!.id)!.items.get(`${KINDS.total}:${b!.id}`)!.body).toEqual(totalRow(b!.id, 60).body)
  })

  it('having said two things with one number, is held the same by all', async () => {
    const [a, b, c] = await room(3)
    await a!.node.write([totalRow(b!.id, 1)])
    const twin = await net.join(a!.id, { key: a!.key })
    await twin.node.write([settingsRow(a!.id), totalRow(b!.id, 2)])
    net.leave(twin)
    const direct = (member: Member, to: Member): void => {
      net.members.set(`twin-${to.id}`, member)
      net.connect(member, to)
    }
    direct(twin, c!)
    await net.settle()
    net.connect(a!, b!)
    await net.settle()
    expect(heldBy(b!)).not.toBe(heldBy(c!))
    net.connect(b!, c!)
    await net.settle()
    allEqual([b!, c!])
  })
})

describe('somebody who is gone', () => {
  it('leaves room, and what the others have stays', async () => {
    const [sharer, one, two] = await room(3, INVITED)
    await sharer!.node.write([totalRow(one!.id, 1, one!.id), totalRow(two!.id, 2, two!.id)])
    await sharer!.node.forget(member => member === one!.id)
    expect(Array.from(sharer!.node.store().values(), ({ by, peer }) => [by, peer])).toEqual([[sharer!.id, null], [sharer!.id, two!.id]])
    clock.ms += 1_000
    await sharer!.node.write([totalRow(one!.id, 1, one!.id)])
    net.connect(sharer!, one!)
    await net.settle()
    expect(one!.node.store().size).toBe(2)
  })
})

describe('what somebody may not see', () => {
  it('is named nowhere where people do not hear of each other', async () => {
    const [sharer, one, two, three] = await room(4, INVITED)
    const people = [one!, two!, three!]
    for (const person of people) net.connect(sharer!, person)
    await net.settle()
    await sharer!.node.write(people.map((person, at) => totalRow(person.id, at + 1, person.id)))
    for (const person of people) await person.node.write([totalRow(sharer!.id, 3, sharer!.id), { kind: KINDS.card, key: '', peer: null, body: new Uint8Array([1]) }])
    await net.settle()
    for (const person of people) {
      net.cut(sharer!, person)
      net.connect(sharer!, person)
    }
    await net.settle()
    for (const person of people) {
      const others = people.filter(other => other !== person)
      const heard = Buffer.concat(net.sent.filter(({ to }) => to === person.id).map(({ batch }) => {
        const messages = messagesIn(batch)
        return Buffer.concat([Buffer.from(JSON.stringify(batch)), ...messages.flatMap(message => (message.t === 'items' ? message.items.map(item => Buffer.from(item)) : []))])
      }))
      for (const other of others) {
        for (const bytes of [Buffer.from(other.id), Buffer.from(other.id, 'base64url'), Buffer.from(other.key.publicKey), Buffer.from(other.key.publicText)]) {
          expect(heard.includes(bytes)).toBe(false)
        }
        expect(Array.from(person.node.store().values()).some(({ by, peer }) => by === other.id || peer === other.id)).toBe(false)
      }
    }
    // The sharer has what each of them wrote.
    expect(Array.from(sharer!.node.store().values()).filter(({ by }) => by !== sharer!.id)).toHaveLength(6)
  })

  it('is not given when it is asked for', async () => {
    const [sharer, one, two] = await room(3, INVITED)
    for (const person of [one!, two!]) net.connect(sharer!, person)
    await sharer!.node.write([totalRow(two!.id, 1, two!.id)])
    await net.settle()
    const answers: unknown[] = []
    const line = sharer!.node.attach({ peer: one!.id, way: 'relay', send: batch => void answers.push(...batch) }, false)
    await line.take([packMessage({ t: 'want', space: SPACE, streams: [{ by: sharer!.id, peer: two!.id, n: 0 }, { by: two!.id, peer: null, n: 0 }] })])
    expect(answers).toEqual([])
  })

  it('is not taken either: what is for somebody else, or by nobody who is known', async () => {
    const [sharer, one] = await room(2, INVITED)
    net.connect(sharer!, one!)
    await net.settle()
    const stranger = await newDeviceKey()
    const items = await Promise.all([
      signItem(sharer!.key, { ...head(1), peer: stranger.fingerprint }),
      signItem(stranger, head(2)),
    ])
    const held = heldBy(one!)
    const line = one!.node.attach({ peer: sharer!.id, way: 'relay', send: () => undefined }, false)
    await line.take([packMessage({ t: 'items', space: SPACE, items: items.map(({ bytes }) => bytes), of: [] })])
    expect(heldBy(one!)).toBe(held)
  })
})

const head = (n: number, patch: Partial<ItemHead> = {}): ItemHead =>
  ({ space: SPACE, kind: KINDS.card, peer: null, n: START / 1000 + n, prev: 0, key: '', keep: 0, at: START, body: new Uint8Array([n]), ...patch })

describe('a member who says what does not count', () => {
  type Mallory = { a: Member; say(batch: unknown): Promise<void>; answers: unknown[]; ready: Promise<boolean> }
  const beside = async (): Promise<Mallory> => {
    const [a, b] = await room(2)
    const answers: unknown[] = []
    const line = a!.node.attach({ peer: b!.id, way: 'relay', send: batch => void answers.push(...batch) }, false)
    return { a: a!, say: batch => line.take(batch), answers, ready: line.ready }
  }

  it('is not listened to after enough of it, and the others are', async () => {
    const { a, say, answers, ready } = await beside()
    for (let times = 0; times < 20; times += 1) await say('nonsense')
    await say([packMessage({ t: 'want', space: SPACE, streams: [{ by: a.id, peer: null, n: 0 }] })])
    expect(answers).toEqual([])
    expect(await ready).toBe(false)
    const c = await net.join(a.id)
    net.connect(a, c)
    await net.settle()
    allEqual([a, c])
  })

  it('may send no more than so much in a minute, and more in the next', async () => {
    const { a, say, answers } = await beside()
    const want = packMessage({ t: 'want', space: SPACE, streams: [{ by: a.id, peer: null, n: 0 }] })
    await say(Array.from({ length: 64 }, () => want))
    await say(Array.from({ length: 64 }, () => want))
    expect(answers).toHaveLength(64)
    clock.ms += 60_000
    await say([want])
    expect(answers).toHaveLength(65)
  })

  it('cannot make anyone ask for the same again and again', async () => {
    const { say, answers } = await beside()
    const stranger = (await newDeviceKey()).fingerprint
    const claim = packMessage({ t: 'digest', space: SPACE, streams: [{ by: stranger, peer: null, n: 4_000_000_000, sum: 'AAAAAAAAAAA' }], isReply: true })
    await say([claim])
    const asked = answers.length
    expect(asked).toBe(1)
    await say([packMessage({ t: 'items', space: SPACE, items: [], of: [{ by: stranger, peer: null, n: 0 }] })])
    for (let times = 0; times < 5; times += 1) await say([])
    expect(answers).toHaveLength(asked)
  })

  it('cannot fill anyone up', async () => {
    const { a, say } = await beside()
    const writer = await newDeviceKey()
    const items = []
    for (let n = 1; n <= STREAM_ITEMS_MAX + 20; n += 1) items.push(await signItem(writer, head(n, { prev: n === 1 ? 0 : START / 1000 + n - 1, key: Buffer.from([n]).toString('base64url') })))
    for (const { bytes } of items) await say([packMessage({ t: 'items', space: SPACE, items: [bytes], of: [] })])
    const stream = Array.from(a.node.store().values()).find(({ by }) => by === writer.fingerprint)
    expect(stream?.items.size).toBeLessThanOrEqual(STREAM_ITEMS_MAX)
  })

  it('does not stop a batch whose other messages are known, and a newer message is left out', async () => {
    const { a, say, answers } = await beside()
    await say([{ t: 'dance', space: SPACE, steps: 3 }, packMessage({ t: 'want', space: SPACE, streams: [{ by: a.id, peer: null, n: 0 }] })])
    expect(answers).toHaveLength(1)
  })
})

describe('a batch', () => {
  it('is read only when every field is what it says', () => {
    const line = [`${'A'.repeat(43)}`, '', 1, 'AAAAAAAAAAA']
    const good = { t: 'digest', space: SPACE, streams: [line] }
    expect(readBatch([good])).toHaveLength(1)
    for (const bad of [null, 1, { ...good, t: 1 }, { ...good, space: 'x' }, { ...good, streams: 1 }, { ...good, streams: [[...line.slice(0, 3)]] }, { ...good, streams: [['x', '', 1, line[3]]] },
      { ...good, streams: [[line[0], '', -1, line[3]]] }, { ...good, streams: Array.from({ length: 257 }, () => line) }, { t: 'items', space: SPACE, items: [7] }, { t: 'items', space: SPACE, items: ['*'] },
      { t: 'items', space: SPACE, items: ['A'.repeat(20_000)] }, { t: 'want', space: SPACE }]) expect(readBatch([bad]), JSON.stringify(bad)?.slice(0, 80)).toBeNull()
    expect(readBatch({})).toBeNull()
    expect(readBatch(Array.from({ length: 65 }, () => good))).toBeNull()
  })

  it('of anything at all is never thrown at', () => {
    const random = seeded(3)
    const values: unknown[] = [null, true, 1, -1, 1.5, '', 'digest', 'want', 'items', SPACE, 'A'.repeat(43), [], {}, [[]], ['']]
    const any = (): unknown => values[Math.floor(random() * values.length)]
    for (let round = 0; round < 5_000; round += 1) {
      const message = { t: any(), space: random() < 0.7 ? SPACE : any(), streams: [any(), [any(), any(), any(), any()]], items: [any()], of: any(), re: any() }
      expect(() => readBatch([message])).not.toThrow()
    }
  })
})
