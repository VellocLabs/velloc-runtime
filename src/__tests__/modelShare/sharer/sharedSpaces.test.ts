/** The sharer's spaces over the life of a share: what is told again, what is kept and what goes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import { writeSettings, writeTotal } from '../../../browser/modelShare/space/bodies'
import { KINDS, openItem, signItem } from '../../../browser/modelShare/space/item'
import { packMessage, readBatch } from '../../../browser/modelShare/space/messages'
import { NOTHING_SAID } from '../../../browser/modelShare/space/ledger'
import { periodOf, rowsToTell, spaceOf } from '../../../browser/modelShare/space/ofShare'
import { inviteTerms } from '../../../browser/modelShare/space/settings'
import { openSpaceNode } from '../../../browser/modelShare/space/spaceNode'
import type { KeptSpaces } from '../../../browser/modelShare/space/spaceFiles'
import { createSharedSpaces, type SharedSpaces } from '../../../browser/modelShare/sharer/sharedSpaces'
import type { ShareState } from '../../../browser/modelShare/sharer/shareState'
import { newDeviceKey } from '../../deviceKey/memoryKeys'
import { NOW, credential, freshState, mint, shared } from './fixtures'

let key: DeviceKey
let isLocked: boolean
let state: ShareState
let disk: Map<string, Uint8Array>
let spaces: SharedSpaces
let share: string

const kept: KeptSpaces = name => ({
  read: async () => disk.get(name) ?? null, write: async bytes => void disk.set(name, bytes), remove: async () => void disk.delete(name),
})
const start = (): void => void (spaces = createSharedSpaces({
  state: () => state, kept, now: () => NOW * 1000, log: () => undefined,
  key: { ...key, sign: (...args) => (isLocked ? Promise.reject(new Error('locked')) : key.sign(...args)) },
}))
const joins = async (patch: Parameters<typeof credential>[1] = {}) => {
  const person = await newDeviceKey()
  const row = credential(share, { deviceKey: person.publicText, ...patch })
  state = { ...state, credentials: [...state.credentials, row] }
  return { row, person }
}
const changed = (id: string, patch: object): void =>
  void (state = { ...state, credentials: state.credentials.map(row => (row.id === id ? { ...row, ...patch } : row)) })
/** What came over a connection, as the kinds of the items in it. */
const kindsIn = async (batches: readonly unknown[][]): Promise<number[]> => {
  const items = batches.flatMap(batch => readBatch(batch) ?? []).flatMap(message => (message.t === 'items' ? message.items : []))
  const opened = await Promise.all(items.map(openItem))
  return opened.flatMap(item => (item && item !== 'newer' ? [item.kind] : []))
}
const connect = async (id: string, connectionId = mint(8)) => {
  const pushed: unknown[][] = []
  const first = await spaces.open(connectionId, { credentialId: id, way: 'relay', push: batch => void pushed.push([...batch]) })
  return { connectionId, pushed, first }
}

beforeEach(async () => {
  key = await newDeviceKey()
  isLocked = false
  disk = new Map()
  const made = shared(await freshState(), { places: 5 })
  state = made.state
  share = made.value.id
  start()
})
afterEach(async () => {
  vi.useRealTimers()
  await spaces.dispose()
})

describe('a share', () => {
  it('keeps its space when sharing ends, and loses it with the share, also when nobody connected since the start', async () => {
    const { row } = await joins()
    await connect(row.id)
    await spaces.dispose()
    expect([...disk.keys()]).toEqual([share])
    start()
    spaces.tell()
    expect(disk.size).toBe(1)
    state = { ...state, invites: state.invites.map(invite => ({ ...invite, cancelled: true })) }
    spaces.tell()
    await expect.poll(() => disk.size).toBe(0)
  })

  it('loses an open space too, and begins none for it again', async () => {
    const { row } = await joins()
    await connect(row.id)
    state = { ...state, invites: [] }
    spaces.tell()
    await spaces.dispose()
    expect(disk.size).toBe(0)
    start()
    expect((await connect(row.id)).first).toBeNull()
  })
})

describe('what somebody connected is told', () => {
  it('follows each change, also one that comes as the last was told', async () => {
    const { row } = await joins()
    const { pushed } = await connect(row.id)
    for (let added = 1; added <= 20; added += 1) {
      changed(row.id, { ownStart: 10_000 + added })
      spaces.tell()
      // A few steps later each time, so that one of them falls on the end of the telling before.
      for (let step = 0; step < added; step += 1) await Promise.resolve()
    }
    const last = async () => {
      const items = pushed.flatMap(batch => readBatch(batch) ?? []).flatMap(message => (message.t === 'items' ? message.items : []))
      const opened = await openItem(items.at(-1)!)
      return opened && opened !== 'newer' ? Buffer.from(opened.body).includes(Buffer.from([0x27, 0x10 + 20])) : false
    }
    await expect.poll(async () => pushed.length > 0 && (await last())).toBe(true)
  })

  it('is told later when the key did not sign', async () => {
    const { row } = await joins()
    const { pushed } = await connect(row.id)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    isLocked = true
    changed(row.id, { ownStart: 50_000 })
    spaces.tell()
    for (let step = 0; step < 50; step += 1) await new Promise(resolve => setImmediate(resolve))
    expect(pushed).toEqual([])
    isLocked = false
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    await expect.poll(() => kindsIn(pushed)).toEqual([KINDS.grant])
  })

  it('does not begin while the key does not sign', async () => {
    const { row } = await joins()
    isLocked = true
    await expect(connect(row.id)).rejects.toThrow('locked')
    isLocked = false
    expect((await connect(row.id)).first).toHaveLength(1)
  })

  it('says nothing of them that others said, as nobody else shares in it', async () => {
    const { row } = await joins()
    await connect(row.id)
    expect([spaces.saidOf(row.id), spaces.saidOf(mint(16))]).toEqual([NOTHING_SAID, NOTHING_SAID])
  })

  it('sends what one passes to another in the order it came, also while it answers them', async () => {
    const space = { ...inviteTerms(), whoShares: 'members', rosterSeenBy: 'members', ledgerSeenBy: 'members', forwarding: 'members' } as const
    state = { ...state, invites: state.invites.map(invite => (invite.rules ? { ...invite, rules: { ...invite.rules, space } } : invite)) }
    const [ada, bob] = [await joins(), await joins()]
    const atAda = await connect(ada.row.id)
    const atBob = await connect(bob.row.id)
    const part = (id: number) => packMessage({
      t: 'via', space: share, from: ada.person.fingerprint, to: bob.person.fingerprint, id: mint(8), isOpening: true, data: new Uint8Array(32 * 1024).fill(id), isMore: false, end: null,
    })
    const wants = packMessage({ t: 'want', space: share, streams: [{ by: key.fingerprint, peer: null, n: 0 }] })
    const answers = await Promise.all([spaces.take(atBob.connectionId, [wants]), spaces.take(atAda.connectionId, [part(1)]), spaces.take(atAda.connectionId, [part(2)]), spaces.take(atBob.connectionId, [wants])])
    const parts = (batches: readonly (readonly unknown[])[]): number[] => batches.flatMap(batch => (readBatch(batch) ?? []).flatMap(one => (one.t === 'via' && one.data.byteLength > 0 ? [one.data[0]!] : [])))
    expect([parts(answers), parts(atBob.pushed)]).toEqual([[], [1, 2]])
  })

  it('hears what somebody used of others who share in it', async () => {
    const space = { ...inviteTerms(), whoShares: 'members', rosterSeenBy: 'members', ledgerSeenBy: 'members' } as const
    state = { ...state, invites: state.invites.map(invite => (invite.rules ? { ...invite, rules: { ...invite.rules, space } } : invite)) }
    const [ada, bob] = [await joins(), await joins()]
    await connect(ada.row.id)
    const { connectionId } = await connect(bob.row.id)
    const total = { ledgerPeriod: 1, period: periodOf(state, spaceOf(state, share)!, NOW * 1000).id, earned: 5_000, spent: 0 }
    const said = { space: share, kind: KINDS.total, peer: null, n: NOW, prev: 0, key: ada.person.fingerprint, keep: 0, at: NOW * 1000, body: writeTotal(total) }
    const { bytes } = await signItem(bob.person, said)
    await spaces.take(connectionId, [packMessage({ t: 'items', space: share, items: [bytes], of: [] })])
    expect([spaces.saidOf(ada.row.id), spaces.saidOf(bob.row.id)]).toEqual([{ earned: 0, spent: 5_000 }, NOTHING_SAID])
  })

  it('leaves the rules alone once a later epoch began in the space', async () => {
    const settings = spaceOf(state, share)!
    const { balance, id: _id, ...rules } = settings
    const node = await openSpaceNode({ space: share, creator: key.fingerprint, me: key, now: () => NOW * 1000 })
    await node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings({ ...rules, epoch: 2, kept: null, secretId: '', balance }) }])
    expect(rowsToTell(state, settings, node.store(), key.fingerprint, [], NOW * 1000)).toEqual([])
    await node.close()
  })

  it('leaves what was said to those who left out of what is kept', async () => {
    const gone = await joins()
    const { connectionId } = await connect(gone.row.id)
    spaces.ended(connectionId)
    changed(gone.row.id, { status: 'left', endedAt: NOW })
    const stays = await joins()
    await connect(stays.row.id)
    await spaces.dispose()
    const { items } = JSON.parse(new TextDecoder().decode(disk.get(share))) as { items: string[] }
    const held = Buffer.concat(items.map(item => Buffer.from(item, 'base64url')))
    expect(held.includes(Buffer.from(stays.person.fingerprint, 'base64url'))).toBe(true)
    expect(held.includes(Buffer.from(gone.person.fingerprint, 'base64url'))).toBe(false)
  })
})
