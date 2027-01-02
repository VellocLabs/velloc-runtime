import fc from 'fast-check'
import { beforeEach, describe, expect, it } from 'vitest'

import { withHeld } from '../../../browser/modelShare/sharer/budgets'
import { DAILY_ALLOWANCE_MAX } from '../../../browser/modelShare/sharer/limits'
import { changePerson, changeShare, identify, leave, redeemPlace, removePerson, replaceDevice, withPlacesBack } from '../../../browser/modelShare/sharer/people'
import { readShareState, type ShareCredential, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { sharerView } from '../../../browser/modelShare/sharer/sharerView'
import { MICROS_PER_UNIT, addCost } from '../../../browser/modelShare/sharer/spending'
import { signingBase, unsignedMax } from '../../../browser/modelShare/bill/price'
import { usedPercent } from '../../../browser/modelShare/space/balance'
import { accountOf, hadOn, roomOf, spaceOf } from '../../../browser/modelShare/space/ofShare'
import { DAY, NOW, at, deviceKeyText, freshState, must, shared } from './fixtures'

const MS = NOW * 1000
const START = 30_000
const units = (amount: number): number => amount * MICROS_PER_UNIT

let made: ShareState
let share: string
beforeEach(async () => {
  const one = shared(await freshState(), { period: 'none', dailyAllowance: START, places: 5 })
  made = one.state
  share = one.value.id
})

const join = (state: ShareState, seed: number, user: string | null = `user-${seed}`, now = NOW + seed) => {
  const redeemed = redeemPlace(state, at(now), share, deviceKeyText(seed), { name: `P${seed}` }, user)
  if (!redeemed.value.ok) throw new Error(redeemed.value.refusal)
  return { state: redeemed.state, id: redeemed.value.credential.id }
}
const row = (state: ShareState, id: string): ShareCredential => state.credentials.find(one => one.id === id)!
const left = (state: ShareState, id: string, nowMs = MS): number => roomOf(state, row(state, id), nowMs) / MICROS_PER_UNIT
const spend = (state: ShareState, id: string, amount: number, nowMs = MS): ShareState => addCost(state, nowMs, `invite:${id}`, units(amount))
const add = (state: ShareState, id: string, added: number) => changePerson(state, at(NOW), row(state, id).person, { added })
const stored = (state: ShareState, patch: (raw: Record<string, never>) => void = () => undefined): ShareState => {
  const raw = JSON.parse(JSON.stringify(state))
  patch(raw)
  return readShareState(raw)!
}

describe('a budget', () => {
  it('is a share whose balances never begin anew', () => {
    expect(spaceOf(made, share)!.balance).toEqual({ period: 'none', start: START, floor: 0, adders: 'creator' })
  })

  it('goes down with what was used, and no day brings it back', () => {
    const { state, id } = join(made, 1)
    let used = spend(state, id, 20_000)
    expect([left(used, id), left(used, id, MS + 90 * DAY * 1000)]).toEqual([10_000, 10_000])
    used = spend(used, id, 10_000, MS + 90 * DAY * 1000)
    expect([left(used, id, MS + 90 * DAY * 1000), left(used, id, MS + 200 * DAY * 1000), left(used, id, MS - 30 * DAY * 1000)]).toEqual([0, 0, 0])
    expect(usedPercent(accountOf(used, row(used, id), MS))).toBe(100)
  })

  it('works again once it is added to, and adding the same again gives nothing more', () => {
    const { state, id } = join(made, 1)
    const more = must(add(spend(state, id, START), id, 5_000)).state
    expect(left(more, id)).toBe(5_000)
    expect(left(must(add(more, id, 5_000)).state, id)).toBe(5_000)
    expect(left(must(add(more, id, 12_000)).state, id)).toBe(12_000)
    // Taken back, what was used stays used.
    expect(left(must(add(more, id, 0)).state, id)).toBe(0)
    expect(hadOn(more, row(more, id), MS + 90 * DAY * 1000)).toBe(35_000)
  })

  it('is added to in its own way only, and a daily allowance in its own', async () => {
    const { state, id } = join(made, 1)
    expect(changePerson(state, at(NOW), id, { extraToday: 5 })).toEqual({ ok: false, reason: 'wrong_state' })
    for (const odd of [-1, 0.5, Number.NaN, DAILY_ALLOWANCE_MAX - START + 1]) expect(add(state, id, odd)).toEqual({ ok: false, reason: 'bad_value' })
    expect(add(state, id, DAILY_ALLOWANCE_MAX - START)).toMatchObject({ ok: true })
    const daily = shared(await freshState())
    const one = redeemPlace(daily.state, at(NOW), daily.value.id, deviceKeyText(1), {}, 'user-1')
    if (!one.value.ok) throw new Error(one.value.refusal)
    expect(one.value.credential.budget).toBeNull()
    expect(add(one.state, one.value.credential.id, 5)).toEqual({ ok: false, reason: 'wrong_state' })
  })

  it('is halved for who is not signed in, without what was added', () => {
    const { state, id } = join(made, 1, null)
    expect(left(state, id)).toBe(START / 2)
    expect(left(must(add(state, id, 1_000)).state, id)).toBe(START / 2 + 1_000)
    expect(left(identify(state, at(NOW), id, 'mia'), id)).toBe(START)
  })

  it('follows a start that is changed, and never what was used', () => {
    const { state, id } = join(made, 1)
    const used = spend(state, id, 10_000)
    expect(left(must(changeShare(used, at(NOW), share, { dailyAllowance: 50_000 })).state, id)).toBe(40_000)
    expect(left(must(changePerson(used, at(NOW), id, { allowance: 5_000 })).state, id)).toBe(-5_000)
  })

  it('is shown with what was added and used', () => {
    const { state, id } = join(made, 1)
    const view = sharerView({
      state: must(add(spend(state, id, 7_000), id, 2_000)).state, nowMs: MS + 9 * DAY * 1000,
      serving: true, relay: 'online', running: [], lastModel: () => null, refusing: [], offered: () => 1,
    })
    expect(view.roster[0]).toMatchObject({ dailyAllowance: 32_000, extraToday: 0, budget: { added: 2_000, used: 7_000 } })
    expect(view.shares[0]).toMatchObject({ period: 'none', dailyAllowance: START })
  })

  it('asks for a signature by what was given, between 1 and 20 US dollars', () => {
    expect([1, 10_000, 50_000, 200_000, 5_000_000].map(had => signingBase('none', had))).toEqual([10_000, 10_000, 50_000, 200_000, 200_000])
    expect([1, 5_000_000].map(had => signingBase('day', had))).toEqual([1, 5_000_000])
    expect([1, 5_000_000].map(had => unsignedMax(signingBase('none', had)))).toEqual([50_000, 1_000_000])
  })
})

describe('one person has one budget', () => {
  it('on all computers of their account', () => {
    const first = join(made, 1, 'mia')
    const { state, id } = join(spend(first.state, first.id, 10_000), 2, 'mia')
    const used = spend(state, id, 15_000)
    expect([left(used, first.id), left(used, id)]).toEqual([5_000, 5_000])
    expect(Object.keys(used.budgets)).toHaveLength(1)
    expect(left(must(add(used, id, 1_000)).state, first.id)).toBe(6_000)
  })

  it('once a second computer signs in to the account of the first', () => {
    const first = join(made, 1, 'mia')
    const second = join(first.state, 2, null)
    const used = spend(spend(second.state, first.id, 10_000), second.id, 12_000)
    const one = identify(must(add(used, second.id, 500)).state, at(NOW), second.id, 'mia')
    expect([left(one, first.id), left(one, second.id)]).toEqual([8_500, 8_500])
  })

  it.each([['account', 2, 'mia'], ['computer', 1, null], ['computer, now signed in', 1, 'mia']] as const)(
    'after they were removed and join again with the same %s', (_what, seed, user) => {
      const first = join(made, 1, seed === 1 ? null : 'mia')
      const before = spend(must(add(first.state, first.id, 2_000)).state, first.id, 14_000)
      const removed = must(removePerson(before, at(NOW), first.id)).state
      // Removing somebody changes the link's code, not what they used.
      const again = join(stored(removed), seed, user, NOW + 2 * DAY)
      expect(again.id).not.toBe(first.id)
      expect(row(again.state, again.id).budget).toBe(row(again.state, first.id).budget)
      expect(left(again.state, again.id)).toBe((user === null ? START / 2 : START) + 2_000 - 14_000)
    })

  it('after they left and come back', () => {
    const first = join(made, 1)
    const gone = leave(spend(first.state, first.id, 10_000), NOW, first.id)
    const back = join(gone, 1, 'user-1', NOW + DAY)
    expect(left(back.state, back.id)).toBe(20_000)
  })

  it('also on a computer that takes the place of theirs', () => {
    const first = join(made, 1, null)
    const again = must(replaceDevice(spend(first.state, first.id, 9_000), at(NOW), first.id))
    const moved = redeemPlace(again.state, at(NOW + 5), again.value.id, deviceKeyText(9), {}, null)
    if (!moved.value.ok) throw new Error(moved.value.refusal)
    expect(left(moved.state, moved.value.credential.id)).toBe(START / 2 - 9_000)
  })

  it('also on the computer that was replaced, when it joins again by the link of the share', () => {
    const first = join(made, 1, null)
    const again = must(replaceDevice(spend(first.state, first.id, START / 2), at(NOW), first.id))
    const moved = redeemPlace(again.state, at(NOW + 5), again.value.id, deviceKeyText(9), {}, null)
    for (const state of [again.state, moved.state]) {
      const back = join(stored(state), 1, null, NOW + 10)
      expect(back.id).not.toBe(first.id)
      expect(left(back.state, back.id)).toBe(0)
    }
  })

  it('and not on a computer they gave up to somebody with another account', () => {
    const first = join(made, 1, 'mia')
    const again = must(replaceDevice(spend(first.state, first.id, START), at(NOW), first.id))
    const other = join(again.state, 1, 'bo', NOW + 10)
    expect(left(other.state, other.id)).toBe(START)
    expect(row(other.state, other.id).budget).not.toBe(row(other.state, first.id).budget)
  })

  it('and nobody else\u2019s', () => {
    const first = join(made, 1)
    const { state, id } = join(spend(first.state, first.id, START), 2)
    expect([left(state, first.id), left(state, id)]).toEqual([0, START])
  })

  it('whatever the order in which computers join, sign in, use and go: never more than one start and what was added', () => {
    const step = fc.record({ kind: fc.constantFrom('join', 'spend', 'add', 'identify', 'remove', 'restart'), seed: fc.integer({ min: 1, max: 3 }), amount: fc.integer({ min: 0, max: 9_000 }) })
    fc.assert(fc.property(fc.array(step, { maxLength: 14 }), steps => {
      let state = made
      let [spentInAll, addedInAll] = [0, 0]
      for (const { kind, seed, amount } of steps) {
        const mine = state.credentials.find(one => one.deviceKey === deviceKeyText(seed) && one.status === 'active')
        if (kind === 'join') {
          // Each computer is told to be Mia's before it uses anything: till then nobody can know.
          const joined = redeemPlace(state, at(NOW), share, deviceKeyText(seed), {}, null)
          state = joined.value.ok ? identify(joined.state, at(NOW), joined.value.credential.id, 'mia') : joined.state
        } else if (kind === 'restart') state = stored(state)
        else if (!mine) continue
        else if (kind === 'spend') {
          const used = Math.min(amount, Math.max(0, left(state, mine.id)))
          state = spend(state, mine.id, used)
          spentInAll += used
        } else if (kind === 'add') {
          const now = state.budgets[row(state, mine.id).budget!]!.added
          const more = add(state, mine.id, now + amount)
          if (more.ok) {
            state = more.state
            addedInAll += amount
          }
        } else if (kind === 'identify') state = identify(state, at(NOW), mine.id, 'mia')
        else state = must(removePerson(state, at(NOW), mine.person)).state
      }
      expect(spentInAll).toBeLessThanOrEqual(START + addedInAll)
    }))
  })
})

describe('what is read back', () => {
  let state: ShareState
  let id: string
  beforeEach(() => {
    const one = join(made, 1)
    id = one.id
    state = must(add(spend(one.state, id, 25_000), id, 1_000)).state
  })

  it('is what was written', () => {
    expect(stored(state)).toEqual(state)
    expect(left(stored(state), id)).toBe(6_000)
  })

  it('has spent what requests were holding when the app ended without them', () => {
    const held = withHeld(state, id, units(4_000))
    // While they run, what they hold is counted beside the balance.
    expect(left(held, id)).toBe(6_000)
    expect(left(stored(held), id)).toBe(2_000)
    expect(stored(held).budgets[row(state, id).budget!]!.held).toBe(0)
    expect(left(stored(withHeld(held, id, -units(4_000))), id)).toBe(6_000)
  })

  it.each<[string, (raw: any) => void]>([
    ['no budgets', raw => { delete raw.budgets }],
    ['budgets that are a list', raw => { raw.budgets = [] }],
    ['none for this person', raw => { raw.budgets = {} }],
    ['an amount used that is none', raw => { raw.budgets[Object.keys(raw.budgets)[0]!].spent = null }],
    ['an amount used below zero', raw => { raw.budgets[Object.keys(raw.budgets)[0]!].spent = -5 }],
    ['an amount added that is too high', raw => { raw.budgets[Object.keys(raw.budgets)[0]!].added = 1e12 }],
    ['an amount held that is text', raw => { raw.budgets[Object.keys(raw.budgets)[0]!].held = '0' }],
    ['a person who names no budget', raw => { raw.credentials[0].budget = null }],
    ['a person who names another', raw => { raw.credentials[0].budget = 'AAAAAAAAAAAAAAAAAAAAAA' }],
  ])('leaves nothing, until it is added to, with %s', (_what, damage) => {
    const read = stored(state, damage)
    expect(read.credentials).toHaveLength(1)
    expect(left(read, id)).toBe(0)
    expect(left(must(add(read, id, hadOn(read, row(read, id), MS) + 700)).state, id)).toBe(700)
    expect(stored(read)).toEqual(read)
  })

  it('gives who joins again after such damage no new start', () => {
    const removed = must(removePerson(stored(state, raw => { delete (raw as any).budgets }), at(NOW), id)).state
    const again = join(removed, 1, 'user-1', NOW + DAY)
    expect(left(again.state, again.id)).toBe(0)
  })

  it('keeps the place of a lost row taken when an earlier version\u2019s file gets its places back', () => {
    const other = join(state, 2)
    const removed = must(removePerson(other.state, at(NOW), other.id)).state
    // That version had read the file with a row lost, took every place for taken, and saved it without the row.
    const read = stored(removed, raw => { Object.assign(raw, { placesBack: undefined, invites: removed.invites.map(invite => ({ ...invite, used: invite.places })) }) })
    expect(withPlacesBack(read, at(NOW)).invites[0]!.used).toBe(4)
  })

  it('lets nobody new in with a row lost, as it could be theirs, until the sharer makes room', () => {
    const read = stored(state, raw => { (raw as any).credentials[0].tier = 'odd' })
    expect(read.credentials).toEqual([])
    expect(redeemPlace(read, at(NOW), share, deviceKeyText(1), {}, 'user-1').value).toEqual({ ok: false, refusal: 'no_places_left' })
  })
})
