/** What a consumer makes of the two words of a sharer: their offer, and what the space says of this person. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import { createJoinedSpaces, offerLine, type JoinedSpaces, type OfferLine } from '../../../browser/modelShare/consumer/joinedSpaces'
import { writeGrant, writeSettings, writeTotal } from '../../../browser/modelShare/space/bodies'
import { KINDS } from '../../../browser/modelShare/space/item'
import type { KeptSpaces } from '../../../browser/modelShare/space/spaceFiles'
import { openSpaceNode, type Attached, type Row, type SpaceNode } from '../../../browser/modelShare/space/spaceNode'
import type { ModelShareOffer } from '../../../browser/modelShare/wire'
import { newDeviceKey } from '../../deviceKey/memoryKeys'
import { quiet, until } from '../channel/harness'
import { mint } from '../sharer/fixtures'

const NOW = 1_800_000_000_000
const OFFER = { sharerName: 'Sam', tier: 'custom', sharingEnds: 0, paused: false, billsNeeded: false, direct: false, userKnown: true, prices: {}, models: [] }

let sharer: DeviceKey
let me: DeviceKey
let disk: Map<string, Uint8Array>
let spaces: JoinedSpaces
let told: ModelShareOffer[]
let odd: number
let line: OfferLine
/** The sharer does not answer what they are asked. */
let isSilent: boolean
const kept: KeptSpaces = (space, creator) => {
  const name = `${space} ${creator}`
  return { read: async () => disk.get(name) ?? null, write: async bytes => void disk.set(name, bytes), remove: async () => void disk.delete(name) }
}
beforeEach(async () => {
  sharer = await newDeviceKey()
  me = await newDeviceKey()
  disk = new Map()
  told = []
  odd = 0
  isSilent = false
  spaces = createJoinedSpaces({ kept, now: () => NOW, log: () => undefined })
})
afterEach(() => spaces.close())

const rows = (start: number, spent = 0): Row[] => [
  {
    kind: KINDS.settings, key: '', peer: null,
    body: writeSettings({
      version: 1, epoch: 1, ledgerPeriod: 1, name: '', whoShares: 'creator', rosterSeenBy: 'sharers', ledgerSeenBy: 'pair', forwarding: 'none',
      join: 'linkSecret', approval: false, admins: [sharer.fingerprint], kept: null, secretId: '', balance: { period: 'none', floor: 0, adders: 'creator', start: null },
    }),
  },
  { kind: KINDS.grant, key: me.fingerprint, peer: me.fingerprint, body: writeGrant({ ledgerPeriod: 1, period: 0, ends: 0, start, added: 0 }) },
  { kind: KINDS.total, key: me.fingerprint, peer: me.fingerprint, body: writeTotal({ ledgerPeriod: 1, period: 0, earned: spent, spent: 0 }) },
]
type Sharer = { node: SpaceNode; attached: Attached; first: readonly unknown[] }
/** The sharer's end of a new connection, over which this side hears what they say. */
const begin = async (space = mint(16), start = 1000): Promise<Sharer> => {
  const node = await openSpaceNode({ space, creator: sharer.fingerprint, me: sharer, now: () => NOW, letIn: member => member === me.fingerprint })
  await node.write(rows(start))
  let gathered: unknown[] | null = []
  const attached = node.attach({ peer: me.fingerprint, way: 'relay', send: batch => void (gathered ? gathered.push(...batch) : line.space(batch, false)) }, true)
  line = offerLine({
    way: 'relay', sharer: sharer.fingerprint, now: () => NOW,
    enter: first => spaces.enter('p', sharer.fingerprint, me, first),
    say: async batch => {
      if (isSilent) throw new Error('no answer')
      const answer: unknown[] = (gathered = [])
      await attached.take(batch)
      gathered = null
      return answer
    },
    onOffer: offer => void told.push(offer),
    onOdd: () => void (odd += 1),
  })
  await attached.opened
  const first = gathered ?? []
  gathered = null
  return { node, attached, first }
}

describe('an offer with a balance', () => {
  it('is told once both are here, in whichever order, and again when either changes', async () => {
    const { node, first } = await begin()
    line.offer(OFFER)
    await quiet()
    expect(told).toEqual([])
    line.space(first, true)
    await until(() => expect(told).toHaveLength(1))
    expect(told[0]).toMatchObject({ sharerName: 'Sam', balance: { period: 'none', start: 1000, usedPercent: 0 } })
    await node.write(rows(1000, 50_000))
    await until(() => expect(told.at(-1)).toMatchObject({ balance: { usedPercent: 50, used: 500 } }))
    line.offer({ ...OFFER, paused: true })
    expect(told.at(-1)).toMatchObject({ paused: true, balance: { usedPercent: 50 } })
    expect(odd).toBe(0)
  })

  it('is odd from a sharer who says nothing of a space, or an offer that is none', async () => {
    await begin()
    line.offer(OFFER)
    line.space(null, true)
    await until(() => expect(odd).toBe(1))
    line.offer({ sharerName: 7 })
    expect(odd).toBe(2)
    expect(told).toEqual([])
  })

  it('is odd where the space goes by rules this version does not know', async () => {
    const { node, first } = await begin()
    const [settings, ...rest] = rows(1000)
    settings!.body[0] = 2
    await node.write([settings!, ...rest])
    line.offer(OFFER)
    line.space(first, true)
    await until(() => expect(odd).toBeGreaterThan(0))
    expect(told).toEqual([])
  })

  it('is odd with a figure beyond the bounds of any offer', async () => {
    const { first } = await begin(mint(16), 100_000_001)
    line.offer(OFFER)
    line.space(first, true)
    await until(() => expect(odd).toBe(1))
    expect(told).toEqual([])
  })

  it('waits where the sharer has nothing to say yet', async () => {
    await begin()
    line.offer(OFFER)
    line.space([], true)
    await quiet()
    expect([told.length, odd]).toEqual([0, 0])
  })

  it('is not told after the connection ended', async () => {
    const { first } = await begin()
    line.space(first, true)
    line.close()
    line.offer(OFFER)
    await quiet()
    expect([told.length, odd]).toEqual([0, 0])
  })
})

describe('the space of a provider', () => {
  it('is kept, and is there at once the next time', async () => {
    const space = mint(16)
    const first = await begin(space)
    line.offer(OFFER)
    line.space(first.first, true)
    await until(() => expect(told).toHaveLength(1))
    await spaces.close()
    expect(disk.size).toBe(1)
    spaces = createJoinedSpaces({ kept, now: () => NOW, log: () => undefined })
    const joined = await spaces.enter('p', sharer.fingerprint, me, first.first)
    expect(joined!.node.store().size).toBe(2)
  })

  it('gives what was known when the sharer does not answer, and with nothing known waits', async () => {
    const space = mint(16)
    const { node, first } = await begin(space)
    isSilent = true
    line.offer(OFFER)
    line.space(first, true)
    await quiet()
    expect([told.length, odd]).toEqual([0, 0])
    line.close()
    isSilent = false
    const again = await begin(space)
    line.offer(OFFER)
    line.space(again.first, true)
    await until(() => expect(told).toHaveLength(1))
    line.close()
    isSilent = true
    const last = await begin(space, 2_000)
    line.offer(OFFER)
    line.space(last.first, true)
    await until(() => expect(told).toHaveLength(2))
    expect(told[1]).toMatchObject({ balance: { start: 1000 } })
    expect(odd).toBe(0)
    await node.close()
  })

  it('makes room for another when the sharer names another, and is gone with the provider', async () => {
    const [one, two] = [await begin(mint(16)), await begin(mint(16), 300)]
    const first = await spaces.enter('p', sharer.fingerprint, me, one.first)
    const second = await spaces.enter('p', sharer.fingerprint, me, two.first)
    expect(second!.node.space).not.toBe(first!.node.space)
    expect(await spaces.enter('p', sharer.fingerprint, me, two.first)).toBe(second)
    line.offer(OFFER)
    line.space(two.first, true)
    await until(() => expect(told.at(-1)).toMatchObject({ balance: { start: 300 } }))
    await spaces.drop('p', sharer.fingerprint)
    expect(disk.size).toBe(0)
  })

  it('is gone with the provider also when the sharer was not reached since the start', async () => {
    const { first } = await begin()
    line.offer(OFFER)
    line.space(first, true)
    await until(() => expect(told).toHaveLength(1))
    await spaces.close()
    expect(disk.size).toBe(1)
    spaces = createJoinedSpaces({ kept, now: () => NOW, log: () => undefined })
    await spaces.drop('p', sharer.fingerprint)
    expect(disk.size).toBe(0)
  })
})
