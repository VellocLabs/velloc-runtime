import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { DAILY_ALLOWANCE_MAX } from '../../../browser/modelShare/sharer/limits'
import { replaceDevice } from '../../../browser/modelShare/sharer/people'
import { personKeyOf, type ShareCredential, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { MICROS_PER_UNIT, addCost, allowanceOn, dayOf, spentToday } from '../../../browser/modelShare/sharer/spending'
import { roomLeft, usedPercent } from '../../../browser/modelShare/space/balance'
import { accountOf, roomOf, spaceOf } from '../../../browser/modelShare/space/ofShare'
import { INVITE_SPACE } from '../../../browser/modelShare/space/settings'
import { NOW, at, credential, freshState, must, shared } from '../sharer/fixtures'

const NOW_MS = NOW * 1000
const DAY_MS = 24 * 3600_000

describe('a share read as a space', () => {
  it('has the rules of one sharer and the people they invited, under its own id', async () => {
    const { state, value: share } = shared(await freshState(), { dailyAllowance: 7_000 })
    expect(spaceOf(state, share.id)).toEqual({
      id: share.id,
      admins: [state.keyFingerprint],
      whoShares: 'creator', rosterSeenBy: 'sharers', ledgerSeenBy: 'pair', join: 'linkSecret', approval: false,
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
})

describe('a person\u2019s day read as an account', () => {
  const units = (amount: number): number => amount * MICROS_PER_UNIT
  const today = dayOf(NOW_MS)

  it('begins with what the share gives them, or with their own', async () => {
    const state = await freshState()
    expect(accountOf(state, credential('s'), NOW_MS)).toEqual({ start: units(30_000), added: 0, earned: 0, spent: 0 })
    expect(accountOf(state, credential('s', { ownAllowance: 100 }), NOW_MS)).toEqual({ start: units(100), added: 0, earned: 0, spent: 0 })
    // Somebody whose account is not known has half of the share's, and all of their own.
    expect(accountOf(state, credential('s', { user: null }), NOW_MS).start).toBe(units(15_000))
    expect(accountOf(state, credential('s', { user: null, ownAllowance: 100 }), NOW_MS).start).toBe(units(100))
  })

  it('counts what was added for the day apart, and only on that day', async () => {
    const state = await freshState()
    const ada = credential('s', { extra: { day: today, amount: 500 } })
    expect(accountOf(state, ada, NOW_MS)).toEqual({ start: units(30_000), added: units(500), earned: 0, spent: 0 })
    expect(accountOf(state, ada, NOW_MS + 2 * DAY_MS)).toEqual({ start: units(30_000), added: 0, earned: 0, spent: 0 })
  })

  it('holds no more than the highest amount a day can allow', async () => {
    const most = credential('s', { ownAllowance: DAILY_ALLOWANCE_MAX, extra: { day: today, amount: 500 } })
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
    const { state: base, value: share } = shared(await freshState())
    const amount = fc.integer({ min: 0, max: DAILY_ALLOWANCE_MAX })
    fc.assert(fc.property(
      fc.record({
        dailyAllowance: amount,
        ownAllowance: fc.option(amount, { nil: null }),
        extra: fc.option(fc.record({ day: fc.constantFrom(today, dayOf(NOW_MS + DAY_MS), dayOf(NOW_MS - DAY_MS), dayOf(NOW_MS + 2 * DAY_MS)), amount: fc.integer({ min: 1, max: DAILY_ALLOWANCE_MAX }) }), { nil: null }),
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
        expect(account.start).toBeGreaterThanOrEqual(0)
      },
    ))
  })
})
