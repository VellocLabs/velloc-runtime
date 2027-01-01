import { beforeEach, describe, expect, it } from 'vitest'

import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import { ShareStore } from '../../../browser/modelShare/sharer/shareStore'
import { readShareState, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { redeemPlace, revoke } from '../../../browser/modelShare/sharer/people'
import { inviteTerms } from '../../../browser/modelShare/space/settings'
import { memoryDeviceKeys, newDeviceKey, type MemoryDeviceKeys } from '../../deviceKey/memoryKeys'
import { NOW, at, deviceKeyText, freshState, memoryFiles, mint, must, shared, storedJson } from './fixtures'

let key: DeviceKey
let keys: MemoryDeviceKeys
let full: ShareState
beforeEach(async () => {
  key ??= await newDeviceKey()
  keys = memoryDeviceKeys(key)
  const made = shared(await freshState({ keyFingerprint: key.fingerprint }), { windowLimit: 0 })
  full = redeemPlace(made.state, at(NOW), made.value.id, deviceKeyText(1), {}).state
})

describe('reading the stored state', () => {
  it('reads back what was written', () => {
    expect(readShareState(JSON.parse(JSON.stringify(full)))).toEqual(full)
  })

  it.each([
    ['another kind', { kind: 'public' }],
    ['an id of another length', { id: 'AAAA' }],
    ['a name with a control character', { name: 'a\nb' }],
    ['no name', { name: undefined }],
    ['a negative start', { start: -1 }],
    ['a start as text', { start: '1' }],
    ['a start of their own that cannot be read', { ownStart: '5' }],
    ['an unknown status', { status: 'admin' }],
    ['the status of someone not let in, which there was once', { status: 'awaiting' }],
    ['an unknown tier', { tier: 'unlimited' }],
    ['a pause that is not yes or no', { paused: 0 }],
    ['no end date field', { sharingEnds: undefined }],
    ['no share', { share: undefined }],
    ['a share there is not', { share: mint(16) }],
    ['a device key without a knock value', { knock: null }],
    ['a device key of another length', { deviceKey: 'AAAA' }],
    ['an active status with an end time', { endedAt: NOW }],
    ['a revoked status without one', { status: 'revoked' }],
  ])('drops a credential with %s', (_what, patch) => {
    const raw = { ...full, credentials: [{ ...full.credentials[0], ...patch }] }
    expect(readShareState(raw)!.credentials).toEqual([])
  })

  it.each([
    ['more places used than it has', { used: 2 }],
    ['too many places', { places: 65 }],
    ['an end before its use-by time', { sharingEnds: 5 }],
    ['no use-by time', { useBy: 0 }],
    ['a target that is not an id', { forCredential: 'x' }],
    ['no cancelled mark', { cancelled: undefined }],
    ['a short redeem code', { redeemCode: 'AAAA' }],
  ])('drops an invite with %s', (_what, patch) => {
    const raw = { ...full, invites: [{ ...full.invites[0], ...patch }] }
    expect(readShareState(raw)!.invites).toEqual([])
  })

  it.each([
    ['none', null],
    ['a total limit that cannot be read', { totalLimit: '5' }],
    ['no spot', { spotCount: 0 }],
    ['a window limit nobody can pick', { windowLimit: 5 }],
    ['a pause that is not yes or no', { paused: undefined }],
    ['a negative total', { spent: -1 }],
    ['nothing about balances', { balance: undefined }],
    ['a balance that begins anew at some other time', { balance: { period: 'week', floor: 0, adders: 'creator' } }],
    ['a floor above zero', { balance: { period: 'day', floor: 1, adders: 'creator' } }],
    ['a floor that is not a whole amount', { balance: { period: 'day', floor: -0.5, adders: 'creator' } }],
    ['somebody unknown adding to balances', { balance: { period: 'day', floor: 0, adders: 'members' } }],
    ['nothing about who shares in it', { space: undefined }],
    ['somebody unknown sharing in it', { space: { ...inviteTerms(), whoShares: 'anyone' } }],
    ['a space without a number for its rules', { space: { ...inviteTerms(), version: 0 } }],
  ])('drops a share with its people when its rules have %s', (_what, patch) => {
    const [invite] = full.invites
    const read = readShareState({ ...full, invites: [{ ...invite, rules: patch && { ...invite!.rules, ...patch } }] })!
    expect([read.invites, read.credentials]).toEqual([[], []])
  })

  it.each([
    [{ period: 'day', floor: 0, adders: 'creator' }],
    [{ period: 'day', floor: -25_000, adders: 'admins' }],
    [{ period: 'day', floor: null, adders: 'none' }],
    [{ period: 'none', floor: 0, adders: 'creator' }],
  ])('keeps how the balances of a share are counted: %j', balance => {
    const [invite] = full.invites
    const read = readShareState({ ...full, invites: [{ ...invite, rules: { ...invite!.rules, balance, more: 1 } }] })!
    expect(read.invites[0]!.rules!.balance).toEqual(balance)
    expect(read.credentials).toHaveLength(1)
  })

  it('keeps a start of their own and what was added for a day, and takes one that cannot be read for none', () => {
    const read = (patch: object) => readShareState({ ...full, credentials: [{ ...full.credentials[0], ...patch }] })!.credentials[0]!
    const added = { day: '2027-01-15', amount: 5 }
    expect(read({ ownStart: 0, added })).toMatchObject({ ownStart: 0, added })
    for (const odd of [undefined, 5, { ...added, amount: -5 }, { ...added, amount: '5' }, { ...added, day: 'today' }, { ...added, amount: 1e9 }]) {
      expect(read({ added: odd }).added).toBeNull()
    }
    expect([read({ total: undefined }).total, read({ total: -1 }).total, read({ total: 7 }).total]).toEqual([null, null, 7])
  })

  it('drops only the model it cannot read', () => {
    const [invite] = full.invites
    const models = [...invite!.rules!.models, { ...invite!.rules!.models[0], row: mint(16), highestTier: 3 }]
    expect(readShareState({ ...full, invites: [{ ...invite, rules: { ...invite!.rules, models } }] })!.invites).toEqual(full.invites)
  })

  it('reads a model written before its price was kept, and drops one whose price is none', () => {
    const [invite] = full.invites
    const [model] = invite!.rules!.models
    const { price: _none, ...older } = model!
    const read = (raw: object) => readShareState({ ...full, invites: [{ ...invite, rules: { ...invite!.rules, models: [raw] } }] })!.invites[0]!.rules!.models
    expect(read(older)).toEqual([{ ...model, price: null }])
    const price = { input: 3, output: 5, cacheRead: 0.3, longer: [{ above: 9, input: 6, output: 9, cacheRead: 0.6 }] }
    expect(read({ ...older, price })).toEqual([{ ...model, price }])
    expect(read({ ...older, price: { input: -1 } })).toEqual([])
  })

  it('keeps a credential written before there was a list', () => {
    const { nameTyped: _a, isNew: _b, redeemedAt: _d, lastUsedAt: _e, hidden: _f, ownName: _g, info: _h, infoTakenBack: _i, ...older } = full.credentials[0]!
    expect(readShareState({ ...full, credentials: [older] })!.credentials).toEqual([{ ...full.credentials[0], isNew: false }])
  })

  it('reads a share written before it could ask for anything as asking for nothing', () => {
    const [invite] = full.invites
    const { asks: _none, ...rules } = invite!.rules!
    expect(readShareState({ ...full, invites: [{ ...invite, rules }] })!.invites[0]!.rules!.asks).toEqual([])
    const asking = { ...invite, rules: { ...invite!.rules, asks: ['system', 'ip'] } }
    expect(readShareState({ ...full, invites: [asking] })!.invites).toEqual([asking])
  })

  it('never hides someone who still has access', () => {
    expect(readShareState({ ...full, credentials: [{ ...full.credentials[0], hidden: true }] })!.credentials[0]!.hidden).toBe(false)
  })

  it('reads every row of a long list', () => {
    const invites = Array.from({ length: 1200 }, () => ({ ...full.invites[0], id: mint(16) }))
    expect(readShareState({ ...full, invites })!.invites).toHaveLength(1200)
  })

  it('drops both of two rows with one id', () => {
    const row = full.credentials[0]
    expect(readShareState({ ...full, credentials: [row, { ...row, name: 'Eve' }] })!.credentials).toEqual([])
  })

  it('reads nothing without this sharer\u2019s own identity', () => {
    expect(readShareState({ ...full, hostToken: 'x' })).toBeNull()
    expect(readShareState({ ...full, keyFingerprint: 'AAAA' })).toBeNull()
    expect(readShareState([])).toBeNull()
  })
})

describe('the store', () => {
  it('makes an identity on first use, saves it, and finds it again', async () => {
    const files = memoryFiles()
    const first = await ShareStore.open(() => files, keys)
    expect(files.writes).toBe(1)
    const second = await ShareStore.open(() => files, keys)
    expect(second.state).toEqual(first.state)
    expect(files.writes).toBe(1)
    expect(second.key).toBe(key)
    expect(first.state.keyFingerprint).toBe(key.fingerprint)
  })

  it.each([
    ['a file it cannot read', () => '{"half": '],
    ['a fingerprint that is not one', () => ({ ...full, keyFingerprint: 'x' })],
    ['a file that names another key', () => ({ ...full, keyFingerprint: mint(32) })],
  ])('does not open with %s, and leaves it as it is until told to start over', async (_what, stored) => {
    const files = memoryFiles(stored())
    const before = files.stored
    await expect(ShareStore.open(() => files, keys)).rejects.toMatchObject({ code: 'state_unreadable' })
    expect([files.stored, files.writes, files.aside]).toEqual([before, 0, null])
    await ShareStore.startOver(() => files, keys)
    expect(files.aside).toEqual(before)
    expect((await ShareStore.open(() => files, keys)).state.credentials).toEqual([])
  })

  it('has a file for each key, and finds the one of the key in use', async () => {
    const folders = new Map([[key.fingerprint, memoryFiles(full)]])
    const filesOf = (keyId: string) => folders.get(keyId) ?? folders.set(keyId, memoryFiles()).get(keyId)!
    keys.key = null
    const blank = await ShareStore.open(filesOf, keys)
    expect(blank.key).toBe(keys.key)
    expect([blank.state.credentials, folders.get(key.fingerprint)!.writes]).toEqual([[], 0])
    keys.key = key
    expect((await ShareStore.open(filesOf, keys)).state).toEqual(full)
  })

  it('does not open while the key in use changes', async () => {
    const files = memoryFiles()
    const read = files.read
    files.read = async () => {
      keys.key = await newDeviceKey()
      return read()
    }
    await expect(ShareStore.open(() => files, keys)).rejects.toMatchObject({ code: 'key_unavailable' })
    expect(files.writes).toBe(0)
  })

  it.each(['key_unreadable', 'key_locked', 'client_outdated', 'key_unavailable'] as const)('says %s of the key, with a stored state, a damaged one and none', async problem => {
    keys.problem = problem
    for (const files of [memoryFiles(full), memoryFiles(), memoryFiles('{ damaged')]) {
      await expect(ShareStore.open(() => files, keys)).rejects.toMatchObject({ code: problem })
      expect([files.writes, files.aside]).toEqual([0, null])
    }
  })

  it('starts over with another key only where the one it has cannot be opened any more', async () => {
    const files = memoryFiles(full)
    const others = memoryFiles()
    const filesOf = (keyId: string) => (keyId === key.fingerprint ? files : others)
    keys.problem = 'key_locked'
    await expect(ShareStore.startOver(filesOf, keys)).rejects.toMatchObject({ code: 'key_locked' })
    keys.problem = 'key_unreadable'
    await ShareStore.startOver(filesOf, keys)
    expect(keys.key!.fingerprint).not.toBe(key.fingerprint)
    expect([files.writes, files.aside]).toEqual([0, null])
    expect((await ShareStore.open(filesOf, keys)).state).toMatchObject({ keyFingerprint: keys.key!.fingerprint, credentials: [] })
  })

  it('does not start over from a file that can be used', async () => {
    const files = memoryFiles(full)
    await ShareStore.startOver(() => files, keys)
    expect([files.writes, files.aside]).toEqual([0, null])
  })

  it('drops the bills of the other way of billing', async () => {
    const files = memoryFiles(full)
    const store = await ShareStore.open(() => files, keys)
    const ledger = { created: NOW * 1000, signed: null, lines: [] }
    await store.change(state => ({ state: { ...state, credentials: state.credentials.map(row => ({ ...row, ledger })) }, value: null }))
    const stored = storedJson(files)
    expect(readShareState(stored)!.credentials[0]!.ledger).toEqual(ledger)
    expect(readShareState({ ...stored, billsEnforced: !stored.billsEnforced })!.credentials[0]).toMatchObject({ ledger: null, billLost: false })
  })

  it('does not start over when the disk cannot be read', async () => {
    const files = memoryFiles()
    files.read = async () => { throw new Error('host away') }
    await expect(ShareStore.open(() => files, keys)).rejects.toThrow('host away')
    expect(files.writes).toBe(0)
  })

  it('makes a change hold at once and saves it with the next one when the disk refused', async () => {
    const files = memoryFiles(full)
    const store = await ShareStore.open(() => files, keys)
    const { id } = store.state.credentials[0]
    files.failing = true
    await expect(store.change(state => must(revoke(state, at(NOW), id)))).rejects.toThrow('disk full')
    expect(store.state.credentials[0].status).toBe('revoked')
    files.failing = false
    await store.change(state => ({ state, value: null }))
    expect(readShareState(storedJson(files))!.credentials[0].status).toBe('revoked')
  })

  it('flushes a change still being written, and tries once more what was not saved', async () => {
    const files = memoryFiles(full)
    const store = await ShareStore.open(() => files, keys)
    files.writeMs = 10
    const naming = store.change(state => ({ state: { ...state, sharerName: 'A' }, value: null }))
    await store.flush()
    expect(storedJson(files).sharerName).toBe('A')
    await naming
    files.failing = true
    await expect(store.change(state => ({ state: { ...state, sharerName: 'B' }, value: null }))).rejects.toThrow('disk full')
    files.failing = false
    await store.flush()
    expect(storedJson(files).sharerName).toBe('B')
  })

  it('writes nothing after it was closed, whatever comes late', async () => {
    const files = memoryFiles(full)
    const store = await ShareStore.open(() => files, keys)
    void store.change(state => ({ state: { ...state, sharerName: 'A' }, value: null }))
    await store.close()
    await store.change(state => ({ state: { ...state, sharerName: 'B' }, value: null }))
    expect(storedJson(files).sharerName).toBe('A')
  })

  it('writes nothing for a step that changes nothing, and the last state for several at once', async () => {
    const files = memoryFiles(full)
    const store = await ShareStore.open(() => files, keys)
    await store.change(state => ({ state, value: null }))
    expect(files.writes).toBe(0)
    await Promise.all(['A', 'B', 'C'].map(sharerName => store.change(state => ({ state: { ...state, sharerName }, value: null }))))
    expect(storedJson(files).sharerName).toBe('C')
  })
})
