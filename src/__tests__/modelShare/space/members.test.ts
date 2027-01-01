/** A space whose members join by a password and share with each other: who is in, what one may use of all, and who is out. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { base64UrlDecode, base64UrlEncode } from '../../../browser/modelShare/base64url'
import { MICROS_PER_UNIT } from '../../../browser/modelShare/bill/price'
import { roomLeft } from '../../../browser/modelShare/space/balance'
import { writeSettings, type ToldSettings } from '../../../browser/modelShare/space/bodies'
import { KINDS, signItem } from '../../../browser/modelShare/space/item'
import { itemAt, itemsOf } from '../../../browser/modelShare/space/itemStore'
import { NO_TRIALS, afterWrong, isShut, newSecret, secretIdOf, secretOfPassword } from '../../../browser/modelShare/space/join'
import { accountIn, roomWith, saidByOthers, totalsToTell } from '../../../browser/modelShare/space/ledger'
import { MEMBERS_MAX, readMember, recordOf, writeMember } from '../../../browser/modelShare/space/membership'
import { packMessage } from '../../../browser/modelShare/space/messages'
import { rulesIn } from '../../../browser/modelShare/space/rules'
import { newDeviceKey } from '../../deviceKey/memoryKeys'
import { SpaceNet, heldBy, memoryFile, seeded, type Member } from './net'

const SPACE = 'AAAAAAAAAAAAAAAAAAAAAA'
const START = 1_800_000_000_000
const HAD = 10_000

let clock: { ms: number }
let net: SpaceNet
let secret: Uint8Array
beforeEach(() => {
  clock = { ms: START }
  net = new SpaceNet(SPACE, clock)
  secret = newSecret()
})
afterEach(async () => {
  for (const { node } of net.members.values()) await node.close()
})

const rulesOf = async (creator: string, patch: Partial<ToldSettings> = {}): Promise<ToldSettings> => ({
  version: 1, epoch: 1, ledgerPeriod: 1, name: '', whoShares: 'members', rosterSeenBy: 'members', ledgerSeenBy: 'members', forwarding: 'members',
  join: 'password', approval: false, admins: [creator], kept: null, secretId: await secretIdOf(secret, 1),
  balance: { period: 'none', floor: 0, adders: 'none', start: HAD }, ...patch,
})
const nobody = () => false
/** As long as a proof, and none. */
const nobodysProof = base64UrlEncode(new Uint8Array(32))
/** The secret of that epoch in what a member saved. */
const secretOf = ({ files }: Member, of: number): Uint8Array =>
  base64UrlDecode((JSON.parse(new TextDecoder().decode(files.stored!)) as { keys: { ring: { secrets: [number, string][] } } }).keys.ring.secrets.find(([epoch]) => epoch === of)![1])!
const comes = async (creator: string | null, name: string, over: Parameters<SpaceNet['join']>[1] = {}, mine = secret): Promise<Member> => {
  const member = await net.join(creator, { letIn: nobody, ...over })
  await member.node.join(1, mine, name)
  clock.ms += 1_000
  return member
}
const room = async (size: number, patch: Partial<ToldSettings> = {}): Promise<Member[]> => {
  const creator = await comes(null, 'member 0')
  await creator.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(creator.id, patch)) }])
  const members = [creator]
  while (members.length < size) members.push(await comes(creator.id, `member ${members.length}`))
  return members
}
const meet = (members: readonly Member[]): void => members.forEach((one, at) => members.slice(at + 1).forEach(other => net.connect(one, other)))
const inFor = ({ node }: Member): string[] => Array.from(node.members()).sort()
const idsOf = (members: readonly Member[]): string[] => members.map(({ id }) => id).sort()

describe('joining by a password', () => {
  it('needs the same password in the same space, however it was typed', async () => {
    const one = await secretOfPassword('caf\u00e9 au lait', SPACE)
    expect(one.byteLength).toBe(32)
    expect(await secretOfPassword('cafe\u0301 au lait', SPACE)).toEqual(one)
    expect(await secretOfPassword('cafe au lait', SPACE)).not.toEqual(one)
    expect(await secretOfPassword('caf\u00e9 au lait', 'AAAAAAAAAAAAAAAAAAAAAQ')).not.toEqual(one)
  })

  it('may be tried five times in a row, then after a minute, and after twice as long each time up to a day', () => {
    let trials = NO_TRIALS
    const waits: number[] = []
    for (let wrong = 1; wrong <= 75; wrong += 1) {
      trials = afterWrong(trials, START)
      expect(isShut(trials, START)).toBe(wrong % 5 === 0)
      if (wrong % 5 === 0) waits.push((trials.shutUntil - START) / 60_000)
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 1440, 1440, 1440, 1440])
    expect(isShut({ wrong: 5, shutUntil: START }, START)).toBe(false)
  })

  it('makes somebody a member for all, also over others, and everyone holds the same', async () => {
    const [a, b, c, d] = await room(4)
    net.connect(a!, b!)
    net.connect(b!, c!)
    net.connect(c!, d!)
    await net.settle()
    for (const member of [a!, b!, c!, d!]) {
      expect(inFor(member)).toEqual(idsOf([a!, b!, c!, d!]))
      expect(heldBy(member)).toBe(heldBy(a!))
    }
    expect(recordOf(a!.node.store(), d!.id)?.name).toBe('member 3')
  })

  it('does not with another password, and what such a one says is held by nobody', async () => {
    const [a, b] = await room(2)
    const stranger = await comes(a!.id, 'guest', {}, newSecret())
    meet([a!, b!, stranger])
    await stranger.node.write([{ kind: KINDS.card, key: '', peer: null, body: new Uint8Array([1]) }])
    await net.settle()
    expect(inFor(a!)).toEqual(idsOf([a!, b!]))
    expect(heldBy(a!)).not.toContain(Array.from(itemsOf(stranger.node.store(), KINDS.card))[0]!.hash)
  })

  it('tells who has not proven it this member\u2019s own word at most, and the rest once they have', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    const stranger = await comes(a!.id, 'guest', {}, newSecret())
    net.connect(a!, stranger)
    await net.settle()
    expect(JSON.stringify(net.sent.filter(({ to }) => to === stranger.id))).not.toContain(b!.id)
    await stranger.node.join(1, secret, 'guest')
    await net.settle()
    expect(heldBy(stranger)).toBe(heldBy(a!))
  })

  it('does not count for who had the same wrong one, once it was put right', async () => {
    const [a] = await room(1)
    const wrong = newSecret()
    const [b, stranger] = [await comes(a!.id, 'b', {}, wrong), await comes(a!.id, 'guest', {}, wrong)]
    net.connect(b, stranger)
    await net.settle()
    expect(b.node.isIn(stranger.id)).toBe(true)
    await b.node.join(1, secret, 'b')
    net.connect(a!, b)
    await net.settle()
    expect(inFor(b)).toEqual(idsOf([a!, b]))
  })

  it('brings two together again who both had a wrong one', async () => {
    const [a] = await room(1)
    const wrong = newSecret()
    const [b, c] = [await comes(a!.id, 'b', {}, wrong), await comes(a!.id, 'c', {}, wrong)]
    net.connect(b, c)
    await net.settle()
    await b.node.join(1, secret, 'b')
    await net.settle()
    await c.node.join(1, secret, 'c')
    await net.settle()
    expect([b.node.isIn(c.id), c.node.isIn(b.id)]).toEqual([true, true])
  })

  it('takes nothing once the space is closed, and writes nothing', async () => {
    const [a] = await room(1)
    await a!.node.close()
    a!.files.stored = null
    await expect(a!.node.exclude([])).rejects.toThrow('closed')
    await expect(a!.node.join(1, secret, 'a')).rejects.toThrow('closed')
    expect(a!.files.stored).toBeNull()
  })

  it('takes no name that others could not read, and goes on without it', async () => {
    const [a] = await room(1)
    const b = await net.join(a!.id, { letIn: nobody })
    await expect(b.node.join(1, secret, '\u540d'.repeat(54))).rejects.toThrow('too long')
    await b.node.join(1, secret, '\u540d'.repeat(53))
    net.connect(a!, b)
    await net.settle()
    expect(a!.node.isIn(b.id)).toBe(true)
  })

  it('is no use to who copies the proof of another', async () => {
    const [a, b] = await room(2)
    const thief = await newDeviceKey()
    const body = writeMember({ ...recordOf(b!.node.store(), b!.id)!, name: 'me too' })
    const { bytes } = await signItem(thief, { space: SPACE, kind: KINDS.member, peer: null, n: 9, prev: 0, key: '', keep: 0, at: START, body })
    const line = a!.node.attach({ peer: b!.id, way: 'relay', send: () => undefined }, false)
    await line.take([packMessage({ t: 'items', space: SPACE, items: [bytes], of: [] })])
    expect(a!.node.isIn(thief.fingerprint)).toBe(false)
  })

  it('goes on after a restart, with nothing asked again', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    await b!.node.close()
    net.leave(b!)
    const back = await net.join(a!.id, { key: b!.key, files: b!.files, letIn: nobody })
    expect(inFor(back)).toEqual(idsOf([a!, b!]))
    const before = net.sent.length
    net.connect(a!, back)
    await net.settle()
    expect(net.sent.length - before).toBe(2)
  })

  it('stops at so many members', async () => {
    const [a, ...rest] = await room(MEMBERS_MAX + 2)
    for (const member of rest) {
      net.connect(a!, member)
      await net.settle()
    }
    expect(a!.node.members().size).toBe(MEMBERS_MAX)
  })

  it('takes nobody\u2019s place for who comes later, also let in by the creator and whatever time they say they joined', async () => {
    let late = ''
    const a = await comes(null, 'a', { letIn: member => member === late })
    await a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(a.id)) }])
    const others: Member[] = []
    while (others.length < MEMBERS_MAX - 1) others.push(await comes(a.id, `member ${others.length}`))
    for (const other of others) net.connect(a, other)
    await net.settle()
    expect(inFor(a)).toEqual(idsOf([a, ...others]))
    const time = clock.ms
    clock.ms = 0
    const newcomer = await comes(a.id, 'late')
    clock.ms = time
    late = newcomer.id
    net.connect(a, newcomer)
    await net.settle()
    expect(recordOf(newcomer.node.store(), newcomer.id)!.joined).toBe(0)
    expect(inFor(a)).toEqual(idsOf([a, ...others]))
    await a.node.close()
    net.leave(a)
    const back = await net.join(null, { key: a.key, files: a.files, letIn: () => true })
    expect(inFor(back)).toEqual(idsOf([a, ...others]))
  })
})

describe('somebody who is taken out', () => {
  it('is out for all who stay, who get the new secret also when they come back later', async () => {
    const [a, b, c, d] = await room(4)
    meet([a!, b!, c!, d!])
    await net.settle()
    net.cut(a!, d!); net.cut(b!, d!); net.cut(c!, d!)
    clock.ms += 1_000
    await a!.node.exclude([c!.id])
    await net.settle()
    for (const member of [a!, b!]) expect(inFor(member)).toEqual(idsOf([a!, b!, d!]))
    // They are told nothing any more, though they are still connected.
    const before = net.sent.length
    await a!.node.write([{ kind: KINDS.card, key: '', peer: null, body: new Uint8Array([8]) }])
    await net.settle()
    expect(net.sent.slice(before).filter(({ from, to }) => to === c!.id && from !== c!.id)).toEqual([])
    // What the one who is out says now, and had said, is held by nobody who stays.
    await c!.node.write([{ kind: KINDS.card, key: '', peer: null, body: new Uint8Array([7]) }])
    await net.settle()
    expect(Array.from(a!.node.store().values()).some(({ by, peer }) => by === c!.id || peer === c!.id)).toBe(false)
    net.connect(a!, d!)
    net.connect(b!, d!)
    await net.settle()
    for (const member of [a!, b!, d!]) {
      expect(inFor(member)).toEqual(idsOf([a!, b!, d!]))
      expect(readMember(itemAt(member.node.store(), { by: d!.id, peer: null }, KINDS.member, '')!.body)!.epoch).toBe(2)
    }
    // With the old password nobody comes in any more.
    const late = await comes(a!.id, 'late')
    net.connect(a!, late)
    await net.settle()
    expect(a!.node.isIn(late.id)).toBe(false)
  })

  it('cannot be taken out by who may not, and neither can the creator', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    await expect(b!.node.exclude([])).rejects.toThrow('may not')
    await expect(a!.node.exclude([a!.id])).rejects.toThrow('may not')
  })

  const withAdmins = async (a: Member, admins: readonly Member[], patch: Partial<ToldSettings> = {}): Promise<void> =>
    a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(a.id, { version: 2, admins: [a.id, ...admins.map(({ id }) => id)], ...patch })) }])
  const rulesAt = (a: Member, of: Member): ToldSettings => rulesIn(of.node.store(), a.id) as ToldSettings
  const again = async (a: Member, old: Member): Promise<Member> => {
    await old.node.close()
    net.leave(old)
    return net.join(old === a ? null : a.id, { key: old.key, files: old.files, letIn: nobody })
  }

  it('leaves in who is away meanwhile, also where only who shares sees the members', async () => {
    const [a, b, c] = await room(3, { rosterSeenBy: 'sharers', whoShares: 'creator', ledgerSeenBy: 'pair' })
    net.connect(a!, b!)
    net.connect(a!, c!)
    await net.settle()
    net.cut(a!, b!)
    await a!.node.exclude([c!.id])
    const back = await again(a!, a!)
    expect([back.node.isIn(b!.id), back.node.isIn(c!.id)]).toEqual([true, false])
    await back.node.write([{ kind: KINDS.card, key: '', peer: null, body: new Uint8Array([8]) }])
    net.connect(back, b!)
    await net.settle()
    expect(recordOf(back.node.store(), b!.id)!.epoch).toBe(2)
    expect(itemAt(b!.node.store(), { by: a!.id, peer: null }, KINDS.card, '')).not.toBeUndefined()
  })

  it('is told nothing after a restart either, and is in again once they have the new secret', async () => {
    const [a, b, c] = await room(3)
    meet([a!, b!, c!])
    await net.settle()
    await a!.node.exclude([c!.id])
    await net.settle()
    const back = await again(a!, a!)
    const before = net.sent.length
    net.connect(back, c!)
    await net.settle()
    expect(JSON.stringify(net.sent.slice(before).filter(({ to }) => to === c!.id))).not.toContain(b!.id)
    expect(rulesAt(a!, c!).epoch).toBe(1)
    const [, given] = ((JSON.parse(new TextDecoder().decode(back.files.stored!)) as { keys: { ring: { secrets: [number, string][] } } }).keys.ring.secrets)
      .find(([epoch]) => epoch === 2)!
    await c!.node.join(2, base64UrlDecode(given)!, 'back')
    await net.settle()
    expect(inFor(back)).toEqual(idsOf([a!, b!, c!]))
    const toAll = ({ peer }: { peer: string | null }) => peer === null
    expect(heldBy(c!, toAll)).toBe(heldBy(back, toAll))
  })

  it('pushes nobody out, and is pushed out by nobody, when they prove the new secret after others came, where members do not see each other', async () => {
    const a = await comes(null, 'a')
    await a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(a.id, { rosterSeenBy: 'sharers', ledgerSeenBy: 'pair' })) }])
    const others: Member[] = []
    while (others.length < MEMBERS_MAX - 1) others.push(await comes(a.id, `member ${others.length}`))
    const [b, ...away] = others
    for (const other of others) net.connect(a, other)
    for (const other of away) net.connect(b!, other)
    await net.settle()
    expect(b!.node.members().size).toBe(MEMBERS_MAX)
    for (const other of away) {
      net.cut(a, other)
      net.cut(b!, other)
    }
    await a.node.exclude([])
    await net.settle()
    const back = await again(a, a)
    const newcomer = await net.join(a.id, { letIn: nobody })
    await newcomer.node.join(2, secretOf(back, 2), 'late')
    net.connect(b!, newcomer)
    await net.settle()
    expect(b!.node.isIn(newcomer.id)).toBe(true)
    for (const other of away) net.connect(back, other)
    await net.settle()
    for (const other of away) net.connect(b!, other)
    await net.settle()
    expect(inFor(b!)).toEqual(idsOf([a, ...others, newcomer]))
  })

  it('has no place kept for them in a full space by the creator, who can still change the secret', async () => {
    const a = await comes(null, 'a')
    await a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(a.id, { rosterSeenBy: 'sharers', ledgerSeenBy: 'pair' })) }])
    const others: Member[] = []
    while (others.length < MEMBERS_MAX - 1) others.push(await comes(a.id, `member ${others.length}`))
    for (const other of others) net.connect(a, other)
    await net.settle()
    const [gone] = others
    await a.node.exclude([gone!.id])
    await net.settle()
    const back = await again(a, a)
    const given = secretOf(back, 2)
    const newcomer = await net.join(a.id, { letIn: nobody })
    await newcomer.node.join(2, given, 'late')
    net.connect(back, newcomer)
    await net.settle()
    await gone!.node.join(2, given, 'again')
    net.connect(back, gone!)
    await net.settle()
    expect([back.node.members().size, back.node.isIn(newcomer.id), back.node.isIn(gone!.id)]).toEqual([MEMBERS_MAX, true, false])
    await back.node.exclude([])
    expect(rulesAt(back, back).epoch).toBe(3)
  })

  it('is not in above the number there can be by taking their proof back and giving it again', async () => {
    const members = await room(MEMBERS_MAX)
    const [a, ...others] = members
    const odd = others.pop()!
    for (const member of others) net.connect(a!, member)
    await net.settle()
    const b = others[0]!
    const line = b.node.attach({ peer: odd.id, way: 'relay', send: () => undefined }, false)
    const proven = recordOf(odd.node.store(), odd.id)!
    let prev = 0
    const says = async (proof: string): Promise<void> => {
      const n = prev + 1
      const { bytes } = await signItem(odd.key, { space: SPACE, kind: KINDS.member, peer: null, n, prev, key: '', keep: 0, at: START, body: writeMember({ ...proven, proof }) })
      prev = n
      await line.take([packMessage({ t: 'items', space: SPACE, items: [bytes], of: [] })])
      await net.settle()
    }
    await says(proven.proof)
    expect([b.node.members().size, b.node.isIn(odd.id)]).toEqual([MEMBERS_MAX, true])
    await says(nobodysProof)
    expect(b.node.isIn(odd.id)).toBe(false)
    const newcomer = await comes(a!.id, 'late')
    net.connect(b, newcomer)
    await net.settle()
    await says(proven.proof)
    expect([b.node.members().size, b.node.isIn(newcomer.id), b.node.isIn(odd.id)]).toEqual([MEMBERS_MAX, true, false])
  })

  it('is not in by being let in alone, where the space has a secret, also when it is full or the secret changes', async () => {
    const a = await comes(null, 'a', { letIn: () => true })
    await a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(a.id)) }])
    const letIn = await newDeviceKey()
    expect(a.node.isIn(letIn.fingerprint)).toBe(false)
    await a.node.exclude([])
    expect(a.node.isIn(letIn.fingerprint)).toBe(false)
    // By what the rules say, and not by what this computer happens to have.
    const file = JSON.parse(new TextDecoder().decode(a.files.stored!)) as { keys: unknown }
    const files = memoryFile()
    files.stored = new TextEncoder().encode(JSON.stringify({ ...file, keys: null }))
    const bare = await net.join(null, { key: a.key, files, letIn: () => true })
    expect(bare.node.isIn(letIn.fingerprint)).toBe(false)
    await bare.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings({ ...rulesAt(a, a), version: 9, join: 'linkSecret', secretId: '' }) }])
    expect(bare.node.isIn(letIn.fingerprint)).toBe(true)
  })

  it('has room kept for them when their proof came before the new rules, also over a restart', async () => {
    const a = await comes(null, 'a')
    await a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(a.id, { rosterSeenBy: 'sharers', ledgerSeenBy: 'pair' })) }])
    const others: Member[] = []
    while (others.length < MEMBERS_MAX - 1) others.push(await comes(a.id, `member ${others.length}`))
    let b = others[0]!
    const c = others[1]!
    for (const other of others) net.connect(a, other)
    net.connect(b, c)
    await net.settle()
    for (const other of others) net.cut(a, other)
    await a.node.exclude([])
    const back = await again(a, a)
    const given = secretOf(back, 2)
    await c.node.join(2, given, 'ahead')
    await net.settle()
    expect([rulesAt(a, b).epoch, b.node.isIn(c.id)]).toEqual([1, false])
    net.cut(b, c)
    b = await again(a, b)
    net.connect(back, b)
    await net.settle()
    expect(rulesAt(a, b).epoch).toBe(2)
    while (b.node.members().size < MEMBERS_MAX) {
      const newcomer = await net.join(a.id, { letIn: nobody })
      await newcomer.node.join(2, given, 'late')
      net.connect(b, newcomer)
      await net.settle()
    }
    net.connect(b, c)
    await net.settle()
    expect(b.node.isIn(c.id)).toBe(true)
  })

  it('leaves nothing that saves later when the space could not be opened', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    const files = memoryFile()
    await b!.node.close()
    const saved = JSON.parse(new TextDecoder().decode(b!.files.stored!)) as { items: string[] }
    await a!.node.exclude([])
    await a!.node.close()
    // Everything the creator holds, so that there is something new to learn, and a key that does not sign.
    const theirs = JSON.parse(new TextDecoder().decode(a!.files.stored!)) as { items: string[] }
    files.stored = new TextEncoder().encode(JSON.stringify({ ...saved, items: theirs.items }))
    let writes = 0
    const write = files.write
    files.write = async bytes => { writes += 1; await write(bytes) }
    const key = { ...b!.key, sign: () => Promise.reject(new Error('locked')) }
    await expect(net.join(a!.id, { key, files })).rejects.toThrow('locked')
    await new Promise(resolve => setTimeout(resolve, 1_500))
    expect(writes).toBe(0)
  })

  it('is out also for who had not heard their new proof yet, once the rules name who stays', async () => {
    const a = await comes(null, 'a')
    await a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(a.id, { rosterSeenBy: 'sharers', ledgerSeenBy: 'pair' })) }])
    const b = await comes(a.id, 'b')
    const c = await comes(a.id, 'c')
    meet([a, b, c])
    await net.settle()
    net.cut(a, c)
    net.cut(b, c)
    await a.node.exclude([])
    await net.settle()
    expect(b.node.isIn(c.id)).toBe(false)
    await a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings({ ...rulesAt(a, a), version: 9, rosterSeenBy: 'members' }) }])
    await a.node.exclude([c.id])
    await net.settle()
    const before = net.sent.length
    net.connect(b, c)
    await net.settle()
    expect(JSON.stringify(net.sent.slice(before).filter(({ from }) => from === b.id))).not.toContain('"items"')
  })

  it('is not in again after a restart of another who had let them in, where members do not see each other', async () => {
    const a = await comes(null, 'a')
    await a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(a.id, { rosterSeenBy: 'sharers', ledgerSeenBy: 'pair' })) }])
    const b = await comes(a.id, 'b', { letIn: () => true })
    const c = await comes(a.id, 'c')
    meet([a, b, c])
    await net.settle()
    expect(b.node.isIn(c.id)).toBe(true)
    await a.node.exclude([c.id])
    await net.settle()
    expect(b.node.isIn(c.id)).toBe(false)
    await b.node.close()
    net.leave(b)
    const back = await net.join(a.id, { key: b.key, files: b.files, letIn: () => true })
    expect([back.node.isIn(a.id), back.node.isIn(c.id)]).toEqual([true, false])
  })

  it('is no admin any more, so nothing they say brings them back', async () => {
    const [a, b, c] = await room(3)
    await withAdmins(a!, [b!])
    meet([a!, b!, c!])
    await net.settle()
    await expect(b!.node.exclude([a!.id])).rejects.toThrow('may not')
    net.cut(a!, b!)
    net.cut(a!, c!)
    await a!.node.exclude([b!.id])
    await b!.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings({ ...rulesAt(a!, b!), version: 9, epoch: 9, kept: [b!.id] }) }])
    await net.settle()
    net.connect(a!, c!)
    await net.settle()
    expect(rulesAt(a!, c!)).toMatchObject({ epoch: 2, admins: [a!.id] })
    expect([inFor(a!), inFor(c!)]).toEqual([idsOf([a!, c!]), idsOf([a!, c!])])
  })

  it('is taken out by the creator alone, and no rules of an admin from before bring them back', async () => {
    const [a, b, c] = await room(3)
    await withAdmins(a!, [b!])
    meet([a!, b!, c!])
    await net.settle()
    await expect(b!.node.exclude([c!.id])).rejects.toThrow('may not')
    await expect(b!.node.exclude([])).rejects.toThrow('may not')
    net.cut(a!, b!)
    net.cut(b!, c!)
    await a!.node.exclude([c!.id])
    // Meanwhile the admin changes the name twice, and an admin who wants to can say anything of who is in.
    for (const version of [3, 4]) {
      await b!.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings({ ...rulesAt(a!, b!), version, name: `name ${version}`, epoch: version === 4 ? 9 : 1, kept: [c!.id] }) }])
    }
    net.connect(a!, b!)
    await net.settle()
    for (const member of [a!, b!]) {
      expect(inFor(member)).toEqual(idsOf([a!, b!]))
      expect(rulesAt(a!, member)).toMatchObject({ name: 'name 4', epoch: 2, kept: [b!.id] })
    }
  })

  it('stays in when that could not be signed or saved, also later', async () => {
    for (const broken of ['sign', 'write'] as const) {
      let isBroken = false
      const key = await newDeviceKey()
      const files = memoryFile()
      const { write } = files
      files.write = async bytes => (isBroken && broken === 'write' ? Promise.reject(new Error('disk full')) : write(bytes))
      const a = await comes(null, 'a', { key: { ...key, sign: (...args) => (isBroken && broken === 'sign' ? Promise.reject(new Error('locked')) : key.sign(...args)) }, files })
      await a.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings(await rulesOf(a.id)) }])
      const b = await comes(a.id, 'b')
      net.connect(a, b)
      await net.settle()
      isBroken = true
      await expect(a.node.exclude([b.id])).rejects.toThrow(broken === 'sign' ? 'locked' : 'saved')
      isBroken = false
      await net.settle()
      expect([a.node.isIn(b.id), rulesAt(a, b).epoch]).toEqual([true, 1])
      await a.node.exclude([])
      await net.settle()
      expect([a.node.isIn(b.id), rulesAt(a, b).epoch, recordOf(a.node.store(), b.id)!.epoch]).toEqual([true, 2, 2])
    }
  })

  it('is taken out also when they, as an admin, wrote rules nobody can go beyond or read, which go with them', async () => {
    for (const odd of ['highest', 'newer'] as const) {
      const [a, b] = await room(2)
      await withAdmins(a!, [b!])
      net.connect(a!, b!)
      await net.settle()
      const body = writeSettings({ ...rulesAt(a!, b!), version: 0xffff_ffff, name: 'theirs', balance: { period: 'none', floor: null, adders: 'none', start: HAD } })
      // The first byte is the version of the format.
      if (odd === 'newer') body[0] = 2
      await b!.node.write([{ kind: KINDS.settings, key: '', peer: null, body }])
      await net.settle()
      expect(rulesIn(a!.node.store(), a!.id) === 'newer').toBe(odd === 'newer')
      expect(a!.node.isIn(b!.id)).toBe(true)
      await a!.node.exclude([b!.id])
      expect(a!.node.isIn(b!.id)).toBe(false)
      expect(rulesAt(a!, a!)).toMatchObject({ version: 3, name: '', balance: { floor: 0 }, admins: [a!.id] })
      for (const member of [a!, b!]) net.leave(member)
    }
  })

  it('stays out when the computer stopped before it kept the new rules', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    await a!.node.close()
    const whole = JSON.parse(new TextDecoder().decode(a!.files.stored!)) as { items: string[] }
    const back = await again(a!, a!)
    await back.node.exclude([b!.id])
    const after = JSON.parse(new TextDecoder().decode(back.files.stored!)) as object
    back.files.stored = new TextEncoder().encode(JSON.stringify({ ...after, items: whole.items }))
    const files = memoryFile()
    files.stored = back.files.stored
    await back.node.close()
    net.leave(back)
    const third = await net.join(null, { key: a!.key, files, letIn: nobody })
    expect(third.node.isIn(b!.id)).toBe(false)
  })

  it('is nothing that happens to members by rules this version does not understand, also after a restart', async () => {
    const [a, b, c] = await room(3)
    await withAdmins(a!, [b!])
    meet([a!, b!, c!])
    await net.settle()
    const body = writeSettings({ ...rulesAt(a!, b!), version: 7 })
    body[0] = 2
    await b!.node.write([{ kind: KINDS.settings, key: '', peer: null, body }])
    await net.settle()
    const held = heldBy(c!)
    const back = await again(a!, c!)
    expect(inFor(back)).toEqual(idsOf([a!, b!, c!]))
    expect(heldBy(back)).toBe(held)
  })

  it('is out for a member who hears of it over another, who stays known to them throughout', async () => {
    const [a, b, c] = await room(3)
    net.connect(a!, b!)
    net.connect(b!, c!)
    await net.settle()
    const before = net.sent.length
    await a!.node.exclude([])
    await net.settle()
    expect(inFor(c!)).toEqual(idsOf([a!, b!, c!]))
    // Nothing was let go of, so nothing is asked for again.
    const asked = net.sent.slice(before).filter(({ from, batch }) => from === c!.id && JSON.stringify(batch).includes('"want"'))
    expect(asked).toEqual([])
  })

  it('cannot be kept in by a member whose key is none', async () => {
    const [a, b, c] = await room(3)
    meet([a!, b!, c!])
    await net.settle()
    await b!.node.write([{ kind: KINDS.member, key: '', peer: null, body: writeMember({ ...recordOf(b!.node.store(), b!.id)!, sealTo: base64UrlEncode(new Uint8Array(65).fill(4)) }) }])
    await net.settle()
    await a!.node.exclude([c!.id])
    expect(a!.node.isIn(c!.id)).toBe(false)
  })

  it('does not keep the others from who came while they were away', async () => {
    const [a, b] = await room(2)
    net.connect(a!, b!)
    await net.settle()
    net.cut(a!, b!)
    await a!.node.exclude([])
    const secrets = (JSON.parse(new TextDecoder().decode(a!.files.stored!)) as { keys: { ring: { secrets: [number, string][] } } }).keys.ring.secrets
    const late = await net.join(a!.id, { letIn: nobody })
    await late.node.join(2, base64UrlDecode(secrets.find(([epoch]) => epoch === 2)![1])!, 'late')
    net.connect(a!, late)
    await net.settle()
    net.connect(a!, b!)
    await net.settle()
    expect(inFor(b!)).toEqual(idsOf([a!, b!, late]))
  })
})

describe('what one may use of several who share', () => {
  /** What each used of each, as those two know it themselves. */
  const passed = new Map<string, Map<string, { earned: number; spent: number }>>()
  beforeEach(() => passed.clear())
  const between = (me: Member, other: Member) => {
    const mine = passed.get(me.id) ?? new Map<string, { earned: number; spent: number }>()
    passed.set(me.id, mine)
    const row = mine.get(other.id) ?? { earned: 0, spent: 0 }
    mine.set(other.id, row)
    return row
  }
  const tell = (creator: Member, me: Member): Promise<void> =>
    me.node.write(totalsToTell(me.node.store(), creator.id, me.id, passed.get(me.id) ?? new Map(), clock.ms))
  const roomAt = (creator: Member, sharer: Member, user: Member): number => {
    const store = sharer.node.store()
    const { account, period } = accountIn(store, creator.id, user.id, clock.ms)!
    const own = { ...account, earned: 0, spent: between(sharer, user).earned }
    return roomWith((rulesIn(store, creator.id) as ToldSettings).balance, own, saidByOthers(store, creator.id, sharer.id, user.id, period.id))
  }
  const serve = async (creator: Member, sharer: Member, user: Member, micros: number): Promise<boolean> => {
    if (roomAt(creator, sharer, user) < micros) return false
    between(sharer, user).earned += micros
    between(user, sharer).spent += micros
    await tell(creator, sharer)
    await tell(creator, user)
    return true
  }
  const spentOf = (user: Member): number => Array.from(passed.get(user.id)?.values() ?? []).reduce((sum, { spent }) => sum + spent, 0)
  const earnedOf = (user: Member): number => Array.from(passed.get(user.id)?.values() ?? []).reduce((sum, { earned }) => sum + earned, 0)

  it.each([0, -5_000])('stays over the floor %i together, with members who leave, are away and come back', async floor => {
    const random = seeded(floor === 0 ? 3 : 4)
    const members = await room(8, { balance: { period: 'none', floor, adders: 'none', start: HAD } })
    const [creator] = members
    meet(members)
    await net.settle()
    const cost = 200 * MICROS_PER_UNIT
    const sharers = members.slice(0, 4)
    const users = members.slice(4)
    let served = 0
    for (let round = 0; round < 400; round += 1) {
      clock.ms += 1_000
      const sharer = sharers[Math.floor(random() * sharers.length)]!
      const user = users[Math.floor(random() * users.length)]!
      if (await serve(creator!, sharer, user, cost)) served += 1
      // One of those who only use is away for a while: nobody serves it then, and nothing is lost.
      if (round % 40 === 10) for (const other of members) if (other !== users[3]) net.cut(users[3]!, other)
      if (round % 40 === 30) for (const other of members) if (other !== users[3]) net.connect(users[3]!, other)
      await net.settle()
    }
    // What a sharer has not said yet is less than a hundredth of what somebody had.
    const most = (HAD - floor) * MICROS_PER_UNIT + sharers.length * (HAD / 100) * MICROS_PER_UNIT
    for (const user of users) {
      expect(spentOf(user)).toBeLessThanOrEqual(most)
      expect(spentOf(user)).toBeGreaterThanOrEqual((HAD - floor) * MICROS_PER_UNIT - 2 * cost)
    }
    expect(served).toBeGreaterThan(100)
    meet(members)
    await net.settle()
    for (const member of members) expect(heldBy(member)).toBe(heldBy(creator!))
  }, 60_000)

  it('grows by what they earn, as far as both sides say so, and only where the sharer allows more', async () => {
    const [a, b, c] = await room(3)
    meet([a!, b!, c!])
    await net.settle()
    const unit = 1_000 * MICROS_PER_UNIT
    for (let times = 0; times < 5; times += 1) expect(await serve(a!, b!, c!, unit)).toBe(true)
    await net.settle()
    const accounts = [b!, c!].map(({ id }) => accountIn(a!.node.store(), a!.id, id, clock.ms)!.account)
    expect(accounts).toMatchObject([{ earned: 5 * unit, spent: 0 }, { earned: 0, spent: 5 * unit }])
    expect(roomLeft({ floor: 0 }, accounts[0]!)).toBe(15 * unit)
    // At another sharer there is still no more than that one's own account gives.
    expect(roomAt(a!, a!, b!)).toBe(10 * unit)
    // Their own word alone is worth nothing.
    between(b!, a!).earned = 50 * unit
    await tell(a!, b!)
    await net.settle()
    expect(accountIn(a!.node.store(), a!.id, b!.id, clock.ms)!.account.earned).toBe(5 * unit)
    expect(earnedOf(b!)).toBe(55 * unit)
  })

  it('is only as much at each as is left, for a sharer cut off from the others', async () => {
    const [a, b, c] = await room(3)
    meet([a!, b!, c!])
    await net.settle()
    net.cut(a!, b!)
    const unit = 1_000 * MICROS_PER_UNIT
    while (await serve(a!, a!, c!, unit)) { /* until nothing is left there */ }
    expect(spentOf(c!)).toBe(10 * unit)
    await net.settle()
    // It hears of it from the one who used it all.
    expect(roomAt(a!, b!, c!)).toBe(0)
  })
})
