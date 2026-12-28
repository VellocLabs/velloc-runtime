import { beforeEach, describe, expect, it } from 'vitest'

import { ShareStore } from '../../../browser/modelShare/sharer/shareStore'
import { readShareState, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { createInvite, redeemPlace, revoke } from '../../../browser/modelShare/sharer/people'
import { NOW, at, deviceKeyText, draft, freshState, memoryFiles, mint, must, storedJson } from './fixtures'

let full: ShareState
beforeEach(async () => {
  const made = must(createInvite(await freshState(), at(NOW), draft()))
  full = redeemPlace(made.state, at(NOW), made.value.id, { deviceKey: deviceKeyText(1) }).state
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
    ['a negative allowance', { dailyAllowance: -1 }],
    ['an allowance as text', { dailyAllowance: '1' }],
    ['an unknown status', { status: 'admin' }],
    ['an unknown tier', { tier: 'unlimited' }],
    ['a pause that is not yes or no', { paused: 0 }],
    ['no end date field', { sharingEnds: undefined }],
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
    ['too many places', { places: 9 }],
    ['an end before its use-by time', { sharingEnds: 5 }],
    ['no use-by time', { useBy: 0 }],
    ['a target that is not an id', { forCredential: 'x' }],
    ['no cancelled mark', { cancelled: undefined }],
    ['a short redeem code', { redeemCode: 'AAAA' }],
  ])('drops an invite with %s', (_what, patch) => {
    const raw = { ...full, invites: [{ ...full.invites[0], ...patch }] }
    expect(readShareState(raw)!.invites).toEqual([])
  })

  it('keeps a credential written before there was a list', () => {
    const { nameTyped: _a, isNew: _b, group: _c, redeemedAt: _d, lastUsedAt: _e, hidden: _f, ownName: _g, system: _h, ...older } = full.credentials[0]!
    expect(readShareState({ ...full, credentials: [older] })!.credentials).toEqual(full.credentials)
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

  it('falls back to safe counts', () => {
    expect(readShareState({ ...full, peopleLimit: 99, spotCount: 99 })).toMatchObject({ peopleLimit: 5, spotCount: 5 })
    expect(readShareState({ ...full, peopleLimit: 2, spotCount: 3 })).toMatchObject({ peopleLimit: 2, spotCount: 2 })
  })

  it('reads nothing without this sharer\u2019s own identity', () => {
    expect(readShareState({ ...full, hostToken: 'x' })).toBeNull()
    expect(readShareState({ ...full, longTermKey: { ...full.longTermKey, d: '' } })).toBeNull()
    expect(readShareState([])).toBeNull()
  })
})

describe('the store', () => {
  it('makes an identity on first use, saves it, and finds it again', async () => {
    const files = memoryFiles()
    const first = await ShareStore.open(files)
    expect(files.writes).toBe(1)
    const second = await ShareStore.open(files)
    expect(second.state).toEqual(first.state)
    expect(files.writes).toBe(1)
    expect(second.longTermKey.privateKey.extractable).toBe(false)
  })

  it('keeps a copy of a file it cannot read before writing a new one', async () => {
    const files = memoryFiles('{"half": ')
    await ShareStore.open(files)
    expect(new TextDecoder().decode(files.aside!)).toBe('{"half": ')
    expect(readShareState(storedJson(files))).not.toBeNull()
  })

  it('sets the file aside when the stored key is not a key', async () => {
    const files = memoryFiles({ ...full, longTermKey: { ...full.longTermKey, x: full.longTermKey.y } })
    const store = await ShareStore.open(files)
    expect(files.aside).not.toBeNull()
    expect(store.state.credentials).toEqual([])
  })

  it('does not start over when the disk cannot be read', async () => {
    const files = memoryFiles()
    files.read = async () => { throw new Error('host away') }
    await expect(ShareStore.open(files)).rejects.toThrow('host away')
    expect(files.writes).toBe(0)
  })

  it('makes a change hold at once and saves it with the next one when the disk refused', async () => {
    const files = memoryFiles(full)
    const store = await ShareStore.open(files)
    const { id } = store.state.credentials[0]
    files.failing = true
    await expect(store.change(state => must(revoke(state, NOW, id)))).rejects.toThrow('disk full')
    expect(store.state.credentials[0].status).toBe('revoked')
    files.failing = false
    await store.change(state => ({ state, value: null }))
    expect(readShareState(storedJson(files))!.credentials[0].status).toBe('revoked')
  })

  it('flushes a change still being written, and tries once more what was not saved', async () => {
    const files = memoryFiles(full)
    const store = await ShareStore.open(files)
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

  it('writes nothing for a step that changes nothing, and the last state for several at once', async () => {
    const files = memoryFiles(full)
    const store = await ShareStore.open(files)
    await store.change(state => ({ state, value: null }))
    expect(files.writes).toBe(0)
    await Promise.all(['A', 'B', 'C'].map(sharerName => store.change(state => ({ state: { ...state, sharerName }, value: null }))))
    expect(storedJson(files).sharerName).toBe('C')
  })
})
