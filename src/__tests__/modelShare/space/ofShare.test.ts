import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { DAILY_ALLOWANCE_MAX, halfOf } from '../../../browser/modelShare/sharer/limits'
import { changePerson, replaceDevice } from '../../../browser/modelShare/sharer/people'
import { personKeyOf, type ShareCredential, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { MICROS_PER_UNIT, addCost, addedOn, dayOf, spentToday } from '../../../browser/modelShare/sharer/spending'
import { UNLIMITED_ROOM, roomLeft, usedPercent } from '../../../browser/modelShare/space/balance'
import { accountOf, hadOn, membersOf, roomOf, spaceOf } from '../../../browser/modelShare/space/ofShare'
import { INVITE_SPACE, type BalanceTerms } from '../../../browser/modelShare/space/settings'
import { NOW, at, credential, freshState, must, shared } from '../sharer/fixtures'

const NOW_MS = NOW * 1000
const DAY_MS = 24 * 3600_000

/** `state` with other terms for the balances of its one share. */
const withTerms = (state: ShareState, balance: BalanceTerms): ShareState =>
  ({ ...state, invites: state.invites.map(invite => (invite.rules ? { ...invite, rules: { ...invite.rules, balance } } : invite)) })

describe('a share as a space', () => {
  it('has the rules of one sharer and the people they invited, under its own id', async () => {
    const { state, value: share } = shared(await freshState(), { dailyAllowance: 7_000 })
    expect(spaceOf(state, share.id)).toEqual({
      id: share.id, version: 1, epoch: 1, ledgerPeriod: 1, name: '',
      admins: [state.keyFingerprint],
      whoShares: 'creator', rosterSeenBy: 'sharers', ledgerSeenBy: 'pair', forwarding: 'none', join: 'linkSecret', approval: false,
      balance: { period: 'day', start: 7_000, floor: 0, adders: 'creator' },
    })
    expect(spaceOf(state, share.id)).toMatchObject(INVITE_SPACE)
  })

  it('is none for an id no share has, and for an invite to a person\u2019s next computer', async () => {
    const { state, value: share } = shared(await freshState())
    const ada = credential(share.id)
    const again = must(replaceDevice({ ...state, credentials: [ada] }, at(NOW), ada.id))
    expect(spaceOf(again.state, ada.id)).toBeNull()
    expect(spaceOf(again.state, again.value.id)).toBeNull()
    expect(spaceOf(again.state, share.id)).not.toBeNull()
  })

  it('counts balances as the share keeps it: down to its floor, and added to by whom it says', async () => {
    const { state: made, value: share } = shared(await freshState())
    const ada = credential(share.id)
    const used = addCost({ ...made, credentials: [ada] }, NOW_MS, `invite:${ada.id}`, 30_000 * MICROS_PER_UNIT)
    expect(roomOf(used, ada, NOW_MS)).toBe(0)
    const below = withTerms(used, { period: 'day', floor: -500, adders: 'creator' })
    expect(spaceOf(below, share.id)!.balance).toEqual({ period: 'day', start: 30_000, floor: -500, adders: 'creator' })
    expect(roomOf(below, ada, NOW_MS)).toBe(500 * MICROS_PER_UNIT)
    expect(roomOf(withTerms(used, { period: 'day', floor: null, adders: 'creator' }), ada, NOW_MS)).toBe(UNLIMITED_ROOM)

    const closed = withTerms(used, { period: 'day', floor: 0, adders: 'none' })
    expect(changePerson(closed, at(NOW), ada.id, { extraToday: 100 })).toEqual({ ok: false, reason: 'wrong_state' })
    expect(changePerson(closed, at(NOW), ada.id, { extraToday: 0, allowance: 40_000 })).toMatchObject({ ok: true })
    const more = must(changePerson(used, at(NOW), ada.id, { extraToday: 100 })).state
    expect(roomOf(more, more.credentials[0]!, NOW_MS)).toBe(100 * MICROS_PER_UNIT)
  })
})

describe('the people of a share', () => {
  it('are members of its space as long as they have their place, with nothing to prove', async () => {
    const { state, value: share } = shared(await freshState())
    const ada = credential(share.id, { name: 'Ada', deviceKey: 'key' })
    const gone = credential(share.id, { status: 'left', endedAt: NOW, deviceKey: 'other key' })
    const all = { ...state, credentials: [ada, gone] }
    expect([...membersOf(all, share.id)]).toEqual([['key', { epoch: 1, proof: '', sealTo: '', joined: ada.joinedAt, name: 'Ada' }]])
    expect(membersOf(all, 'none').size).toBe(0)
  })

  it('have no more here than what others say they used of it leaves, and never more by it', async () => {
    const { state, value: share } = shared(await freshState())
    const ada = credential(share.id)
    const all = { ...state, credentials: [ada] }
    const room = roomOf(all, ada, NOW_MS)
    expect(roomOf(all, ada, NOW_MS, { earned: 0, spent: 10 * MICROS_PER_UNIT })).toBe(room - 10 * MICROS_PER_UNIT)
    expect(roomOf(all, ada, NOW_MS, { earned: 10 * MICROS_PER_UNIT, spent: 0 })).toBe(room)
  })
})

describe('a person\u2019s day as an account', () => {
  const units = (amount: number): number => amount * MICROS_PER_UNIT
  const today = dayOf(NOW_MS)

  it('begins with what the share gives them, or with their own', async () => {
    const state = await freshState()
    expect(accountOf(state, credential('s'), NOW_MS)).toEqual({ start: units(30_000), added: 0, earned: 0, spent: 0 })
    expect(accountOf(state, credential('s', { ownStart: 100 }), NOW_MS)).toEqual({ start: units(100), added: 0, earned: 0, spent: 0 })
    // Somebody whose account is not known has half of the share's, and all of their own.
    expect(accountOf(state, credential('s', { user: null }), NOW_MS).start).toBe(units(15_000))
    expect(accountOf(state, credential('s', { user: null, ownStart: 100 }), NOW_MS).start).toBe(units(100))
  })

  it('counts what was added for the day apart, and only on that day', async () => {
    const state = await freshState()
    const ada = credential('s', { added: { day: today, amount: 500 } })
    expect(accountOf(state, ada, NOW_MS)).toEqual({ start: units(30_000), added: units(500), earned: 0, spent: 0 })
    expect(accountOf(state, ada, NOW_MS + 2 * DAY_MS)).toEqual({ start: units(30_000), added: 0, earned: 0, spent: 0 })
  })

  it('holds no more than the highest amount a day can allow', async () => {
    const most = credential('s', { ownStart: DAILY_ALLOWANCE_MAX, added: { day: today, amount: 500 } })
    const { start, added } = accountOf(await freshState(), most, NOW_MS)
    expect([start + added, added]).toEqual([units(DAILY_ALLOWANCE_MAX), units(500)])
  })

  it('counts what the person used on every computer of theirs, today', async () => {
    const ada = credential('s')
    const second = credential('s', { person: ada.id })
    const state = addCost(addCost({ ...(await freshState()), credentials: [ada, second] }, NOW_MS, `invite:${ada.id}`, 70), NOW_MS, `invite:${second.id}`, 30)
    expect(accountOf(state, ada, NOW_MS).spent).toBe(100)
    expect(accountOf(state, second, NOW_MS).spent).toBe(100)
    expect(accountOf(state, ada, NOW_MS + 2 * DAY_MS).spent).toBe(0)
  })

  it('leaves nobody room in a share that is gone', async () => {
    const { state, value: share } = shared(await freshState())
    const ada = credential(share.id)
    expect(roomOf(state, ada, NOW_MS)).toBe(units(30_000))
    expect(roomOf({ ...state, invites: [] }, ada, NOW_MS)).toBe(0)
  })

  it('leaves, shows and ends as a day\u2019s allowance does, whatever the amounts', async () => {
    /** A day's allowance: their own amount or the share's, halved for nobody known, with what was added, and no more than the highest there is. */
    const allowanceOn = (person: ShareCredential, nowMs: number): number =>
      Math.min(DAILY_ALLOWANCE_MAX, (person.ownStart ?? (person.user ? person.start : halfOf(person.start))) + addedOn(person, nowMs))
    const { state: base, value: share } = shared(await freshState())
    const amount = fc.integer({ min: 0, max: DAILY_ALLOWANCE_MAX })
    fc.assert(fc.property(
      fc.record({
        start: amount,
        ownStart: fc.option(amount, { nil: null }),
        added: fc.option(fc.record({ day: fc.constantFrom(today, dayOf(NOW_MS + DAY_MS), dayOf(NOW_MS - DAY_MS), dayOf(NOW_MS + 2 * DAY_MS)), amount: fc.integer({ min: 1, max: DAILY_ALLOWANCE_MAX }) }), { nil: null }),
        user: fc.constantFrom<ShareCredential['user']>(null, { id: 'user-1', checkedAt: NOW }),
      }),
      fc.integer({ min: 0, max: 2 * DAILY_ALLOWANCE_MAX * MICROS_PER_UNIT }),
      fc.constantFrom(0, 1, DAY_MS - 1, DAY_MS, 3 * DAY_MS),
      (patch, spent, later) => {
        const ada = credential(share.id, patch)
        const state: ShareState = addCost({ ...base, credentials: [ada] }, NOW_MS, `invite:${ada.id}`, spent)
        const nowMs = NOW_MS + later
        const allowed = allowanceOn(ada, nowMs) * MICROS_PER_UNIT
        const used = spentToday(state, nowMs)(personKeyOf(ada))
        const account = accountOf(state, ada, nowMs)
        expect(roomOf(state, ada, nowMs)).toBe(allowed - used)
        expect(roomLeft(INVITE_SPACE.balance, account)).toBe(allowed - used)
        expect(roomOf(state, ada, nowMs) > 0).toBe(Math.floor(used / MICROS_PER_UNIT) < allowanceOn(ada, nowMs))
        expect(usedPercent(account)).toBe(used >= allowed ? 100 : Math.min(99, Math.floor((used / allowed) * 100)))
        expect((account.start + account.added) / MICROS_PER_UNIT).toBe(allowanceOn(ada, nowMs))
        expect(hadOn(state, ada, nowMs)).toBe(allowanceOn(ada, nowMs))
        expect(account.start).toBeGreaterThanOrEqual(0)
      },
    ))
  })
})
