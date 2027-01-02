import { beforeEach, describe, expect, it } from 'vitest'

import { COMPUTERS_KEPT_MAX, COMPUTERS_MAX, FURTHER_COMPUTERS_MAX, PEOPLE_LIMIT_MAX, SHARES_MAX, halfOf } from '../../../browser/modelShare/sharer/limits'
import {
  KNOCKS_MAX, changePerson, changeShare, identify, knocksOf, leave, pauseComputer, peopleIn, redeemPlace, removeComputer, removePerson, replaceDevice, revoke, standingOf,
} from '../../../browser/modelShare/sharer/people'
import { readShareState, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { addCost, spentToday, withRebuilt } from '../../../browser/modelShare/sharer/spending'
import { hadOn } from '../../../browser/modelShare/space/ofShare'
import { sharerView } from '../../../browser/modelShare/sharer/sharerView'
import { NOW, at, deviceKeyText, freshState, must, shared } from './fixtures'

const MS = NOW * 1000
/** How many the relay lets into one sharer's room. */
const RELAY_CONNECTIONS = 50
let empty: ShareState
beforeEach(async () => {
  empty = await freshState()
})

const redeem = (state: ShareState, share: string, seed: number, user: string | null, name = `P${seed}`, now = NOW + seed) =>
  redeemPlace(state, at(now), share, deviceKeyText(seed), { name }, user)
function join(state: ShareState, share: string, seed: number, user: string | null, name?: string) {
  const redeemed = redeem(state, share, seed, user, name)
  if (!redeemed.value.ok) throw new Error(redeemed.value.refusal)
  return { state: redeemed.state, one: redeemed.value.credential }
}
const refusalOf = (result: ReturnType<typeof redeem>) => (result.value.ok ? null : result.value.refusal)
const row = (state: ShareState, id: string) => state.credentials.find(one => one.id === id)!
const allowed = (state: ShareState, id: string) => hadOn(state, row(state, id), MS)
const used = (state: ShareState, person: string) => spentToday(state, MS)(`invite:${person}`)
const viewOf = (state: ShareState) => sharerView({
  state, nowMs: MS + 60_000, serving: true, relay: 'online', running: [], lastModel: () => null, refusing: [], offered: () => 1,
})

/** Mia on two computers of one share for three people. */
function twoComputers() {
  const made = shared(empty, { places: 3 })
  const first = join(made.state, made.value.id, 1, 'mia', 'Mia')
  const second = join(first.state, made.value.id, 2, 'mia', 'Laptop')
  return { state: second.state, share: made.value.id, a: first.one.id, b: second.one.id }
}

describe('half', () => {
  it('is rounded down to a whole cent, and one cent at least', () => {
    expect([30_000, 10_100, 300, 200, 150, 100, 50].map(halfOf)).toEqual([15_000, 5_000, 100, 100, 100, 100, 50])
  })

  it('is what somebody gets who is not signed in; an amount of their own and what is added for today stay whole', () => {
    const made = shared(empty, { places: 3, dailyAllowance: 30_000 })
    const { state, one } = join(made.state, made.value.id, 1, null)
    expect(allowed(state, one.id)).toBe(15_000)
    expect(allowed(must(changePerson(state, at(NOW), one.id, { extraToday: 10_000 })).state, one.id)).toBe(25_000)
    expect(allowed(must(changePerson(state, at(NOW), one.id, { allowance: 20_000 })).state, one.id)).toBe(20_000)
    expect(allowed(identify(state, at(NOW), one.id, 'mia'), one.id)).toBe(30_000)
  })
})

describe('a further computer of one person', () => {
  it('takes no place and shares name, allowance and what is used', () => {
    const { state, share, a, b } = twoComputers()
    expect(row(state, b)).toMatchObject({ person: a, name: 'Mia', ownName: 'Laptop' })
    expect(row(state, b).knock).not.toBe(row(state, a).knock)
    expect(state.invites[0]!.used).toBe(1)
    expect(peopleIn(state, share, NOW)).toBe(3)
    const spent = addCost(addCost(state, MS, `invite:${a}`, 700), MS, `invite:${b}`, 500)
    expect(used(spent, a)).toBe(1_200)
    expect([row(spent, a).total, row(spent, b).total]).toEqual([700, 500])
  })

  it('gets in when no place is left, while a stranger does not', () => {
    const made = shared(empty, { places: 1 })
    const { state } = join(made.state, made.value.id, 1, 'mia')
    expect(redeem(state, made.value.id, 2, 'mia').value.ok).toBe(true)
    expect(refusalOf(redeem(state, made.value.id, 3, 'eve'))).toBe('no_places_left')
    expect(refusalOf(redeem(state, made.value.id, 3, null))).toBe('no_places_left')
  })

  it(`is refused beyond ${COMPUTERS_MAX}, so that it takes no place from anybody else`, () => {
    const { state, share } = twoComputers()
    const three = join(state, share, 3, 'mia').state
    const fourth = redeem(three, share, 4, 'mia')
    expect(refusalOf(fourth)).toBe('no_places_left')
    expect(fourth.state).toBe(three)
  })

  it('is refused as paused while the person is, or while the only one they have is stopped', () => {
    const { state, a } = twoComputers()
    const paused = must(changePerson(state, at(NOW), a, { paused: true })).state
    const link = paused.invites[0]!.id
    expect(refusalOf(redeem(paused, link, 3, 'mia'))).toBe('paused')
    expect(redeem(paused, link, 3, 'eve').value.ok).toBe(true)
    const made = shared(empty, { places: 1 })
    const only = join(made.state, made.value.id, 1, 'mia')
    const stopped = must(pauseComputer(only.state, at(NOW), only.one.id, true)).state
    expect(refusalOf(redeem(stopped, made.value.id, 2, 'mia'))).toBe('paused')
  })

  it('adds no more rows once a person has had many, and then needs a place', () => {
    const made = shared(empty, { places: 1 })
    let { state } = join(made.state, made.value.id, 1, 'mia')
    for (let seed = 2; seed <= COMPUTERS_KEPT_MAX; seed += 1) {
      const next = join(state, made.value.id, seed, 'mia')
      state = leave(next.state, NOW, next.one.id)
    }
    expect(state.credentials).toHaveLength(COMPUTERS_KEPT_MAX)
    expect(refusalOf(redeem(state, made.value.id, 99, 'mia'))).toBe('no_places_left')
  })

  it('that left while signed out comes back signed in as one of theirs, also into a share that is full', () => {
    const made = shared(empty, { places: 8 })
    const gone = join(made.state, made.value.id, 1, null)
    let state = must(changeShare(leave(gone.state, NOW, gone.one.id), at(NOW), made.value.id, { places: 9 })).state
    state = join(state, made.value.id, 2, 'mia').state
    for (let seed = 3; seed <= 9; seed += 1) state = join(state, made.value.id, seed, `u${seed}`).state
    expect(peopleIn(state, made.value.id, NOW)).toBe(PEOPLE_LIMIT_MAX)
    const back = join(state, made.value.id, 1, 'mia')
    expect(back.one).toMatchObject({ id: gone.one.id, status: 'active', user: { id: 'mia' }, person: state.credentials[1]!.id })
    expect(peopleIn(back.state, made.value.id, NOW)).toBe(PEOPLE_LIMIT_MAX)
    // As nobody of the share they would be one too many.
    expect(refusalOf(redeem(state, made.value.id, 1, 'eve'))).toBe('no_places_left')
    expect(refusalOf(redeem(state, made.value.id, 1, null))).toBe('no_places_left')
  })

  it('is somebody else in another share, with an allowance of its own', () => {
    const { state, a } = twoComputers()
    const other = shared(state, { places: 2 })
    const { one } = join(other.state, other.value.id, 1, 'mia')
    expect(one.person).toBe(one.id)
    expect(one.person).not.toBe(a)
  })

  it('never keeps new people out: only further computers are counted against their limit', () => {
    let state = empty
    const shares: string[] = []
    for (let n = 0; n < 3; n += 1) {
      const made = shared(state, { places: 8 })
      state = made.state
      shares.push(made.value.id)
    }
    let seed = 0
    for (const share of shares) for (let who = 0; who < 7; who += 1) {
      for (let nth = 0; nth < 3; nth += 1) state = redeem(state, share, seed += 1, `u${who}`).state
    }
    const people = new Set(state.credentials.map(({ person }) => person))
    expect(SHARES_MAX * PEOPLE_LIMIT_MAX + FURTHER_COMPUTERS_MAX).toBeLessThanOrEqual(RELAY_CONNECTIONS - 10)
    expect(people.size).toBe(21)
    expect(state.credentials.length - people.size).toBe(FURTHER_COMPUTERS_MAX)
    for (const share of shares) state = join(state, share, seed += 1, null).state
    const { admit, paused } = knocksOf(state, NOW + seed)
    expect(admit.length + paused.length).toBeLessThanOrEqual(KNOCKS_MAX)
    for (const { knock } of state.credentials) expect(admit).toContain(knock)
  })
})

describe('two rows that turn out to be one person', () => {
  function apart() {
    const made = shared(empty, { places: 3 })
    const first = join(made.state, made.value.id, 1, null, 'Old')
    const second = join(first.state, made.value.id, 2, 'mia', 'New')
    return { state: second.state, a: first.one.id, b: second.one.id, share: made.value.id }
  }

  it('become one with the older name, the sum of what was used and added, the lower own allowance and a pause of either', () => {
    const { state, a, b } = apart()
    let next = addCost(addCost(state, MS, `invite:${a}`, 300), MS, `invite:${b}`, 400)
    next = must(changePerson(next, at(NOW), a, { extraToday: 1_000, allowance: 20_000 })).state
    next = must(changePerson(next, at(NOW), b, { extraToday: 2_000, allowance: 10_000, paused: true })).state
    const one = identify(next, at(NOW), a, 'mia')
    for (const id of [a, b]) {
      expect(row(one, id)).toMatchObject({ person: b, name: 'Old', ownStart: 10_000, paused: true, added: { amount: 3_000 }, user: { id: 'mia' } })
    }
    expect([used(one, b), used(one, a)]).toEqual([700, 0])
    expect(viewOf(one).roster).toHaveLength(1)
  })

  it('give a place back, which a new person can take', () => {
    const { state, a, share } = apart()
    expect(state.invites[0]!.used).toBe(2)
    const one = identify(state, at(NOW), a, 'mia')
    expect(one.invites[0]!.used).toBe(1)
    expect(peopleIn(one, share, NOW)).toBe(3)
    expect(join(join(one, share, 3, null).state, share, 4, null).state.invites[0]!.used).toBe(3)
  })

  it('stay two, the later one at half, when the person has too many computers already', () => {
    const { state, a, share } = apart()
    const full = join(join(state, share, 3, 'mia').state, share, 4, 'mia').state
    expect(identify(full, at(NOW), a, 'mia')).toBe(full)
    expect(allowed(full, a)).toBe(15_000)
  })

  it('never happens to a computer whose account is known, nor with one that was stopped or taken off the list', () => {
    const { state, a, b } = apart()
    expect(identify(state, at(NOW), b, 'eve')).toBe(state)
    const removed = must(removePerson(state, at(NOW), b)).state
    const one = identify(removed, at(NOW), a, 'mia')
    expect(row(one, a)).toMatchObject({ person: a, user: { id: 'mia' } })
  })

  it('leave the share with no more than the most people when one of them had left', () => {
    const made = shared(empty, { places: 8 })
    const gone = join(made.state, made.value.id, 1, 'mia')
    let state = leave(gone.state, NOW, gone.one.id)
    state = must(changeShare(state, at(NOW), made.value.id, { places: 9 })).state
    const back = join(state, made.value.id, 2, null)
    expect(peopleIn(back.state, made.value.id, NOW)).toBe(8)
    const one = identify(back.state, at(NOW), back.one.id, 'mia')
    expect(row(one, back.one.id).person).toBe(gone.one.id)
    expect(peopleIn(one, made.value.id, NOW)).toBe(8)
  })

  it('counts a reply that ended after they became one for the one they are', () => {
    const { state, a, b } = apart()
    expect(used(addCost(identify(state, at(NOW), a, 'mia'), MS, `invite:${a}`, 900), b)).toBe(900)
  })
})

describe('one computer of several', () => {
  it('is paused alone, and gives an open link a new address', () => {
    const { state, a, b } = twoComputers()
    const paused = must(pauseComputer(state, at(NOW), b, true)).state
    expect([a, b].map(id => standingOf(paused, row(paused, id), NOW))).toEqual(['usable', 'paused'])
    expect(paused.invites[0]!.knock).not.toBe(state.invites[0]!.knock)
    expect(viewOf(paused).roster[0]).toMatchObject({ paused: false })
    const again = must(pauseComputer(paused, at(NOW), b, false)).state
    expect(standingOf(again, row(again, b), NOW)).toBe('usable')
  })

  it('leaves the person shown as paused when it was the last that was not, and resuming them brings all back', () => {
    const { state, a, b } = twoComputers()
    const all = must(pauseComputer(must(pauseComputer(state, at(NOW), a, true)).state, at(NOW), b, true)).state
    expect(viewOf(all).roster[0]).toMatchObject({ paused: true })
    const again = must(changePerson(all, at(NOW), a, { paused: false })).state
    expect([a, b].map(id => standingOf(again, row(again, id), NOW))).toEqual(['usable', 'usable'])
  })

  it('is deleted alone, also the first one, and the person stays', () => {
    const { state, a, b } = twoComputers()
    const spent = addCost(addCost(state, MS, `invite:${a}`, 700), MS, `invite:${b}`, 500)
    const left = must(removeComputer(spent, at(NOW), a)).state
    expect(standingOf(left, row(left, b), NOW)).toBe('usable')
    expect(used(left, a)).toBe(1_200)
    expect(viewOf(left).roster).toMatchObject([{ id: a, name: 'Mia', computers: [{ id: b }] }])
    expect(must(changePerson(left, at(NOW), a, { name: 'Mia M' })).state.credentials.map(({ name }) => name)).toEqual(['Mia M', 'Mia M'])
    // It may know the link, which has another address now.
    expect(left.invites[0]!.knock).not.toBe(spent.invites[0]!.knock)
  })

  it('does not come back by a link that stays because every place is taken', () => {
    const made = shared(empty, { places: 1 })
    const first = join(made.state, made.value.id, 1, 'mia')
    const { state } = join(first.state, made.value.id, 2, 'mia')
    const left = must(removeComputer(state, at(NOW), first.one.id)).state
    expect(left.invites[0]!.knock).toBe(state.invites[0]!.knock)
    expect(refusalOf(redeem(left, made.value.id, 1, 'mia'))).toBe('revoked')
  })

  it.each([
    ['stopped', (state: ShareState, id: string) => must(pauseComputer(state, at(NOW), id, true)).state],
    ['deleted', (state: ShareState, id: string) => must(removeComputer(state, at(NOW), id)).state],
    ['replaced', (state: ShareState, id: string) => must(replaceDevice(state, at(NOW), id)).state],
    ['replaced, with the next one in use', (state: ShareState, id: string) => {
      const moved = must(replaceDevice(state, at(NOW), id))
      return redeemPlace(moved.state, at(NOW), moved.value.id, deviceKeyText(9), {}, 'mia').state
    }],
  ])('does not get in again by the link it knows once it was %s, with its key or another', (_what, act) => {
    const made = shared(empty, { places: 1 })
    const first = join(made.state, made.value.id, 1, 'mia')
    const { state, one } = join(first.state, made.value.id, 2, 'mia')
    const after = act(state, one.id)
    expect(after.invites[0]!.knock).toBe(state.invites[0]!.knock)
    for (const seed of [2, 5]) {
      const again = redeem(after, made.value.id, seed, 'mia')
      expect(again.value.ok && again.value.credential.id === one.id && standingOf(again.state, again.value.credential, NOW) === 'usable').toBe(false)
      if (seed === 5) expect(refusalOf(again)).toBe('no_places_left')
    }
    // Nobody else is kept out: another person needs a place as always.
    expect(refusalOf(redeem(after, made.value.id, 6, 'eve'))).toBe('no_places_left')
  })

  it('that was replaced is never the person again where a place is free', () => {
    const { state, share, b } = twoComputers()
    const moved = must(replaceDevice(state, at(NOW), b)).state
    expect(refusalOf(redeem(moved, share, 2, 'mia'))).toBe('no_places_left')
    const { state: after, one } = join(moved, share, 2, null)
    expect(identify(after, at(NOW), one.id, 'mia')).toBe(after)
  })

  it('that was replaced does not take a place that is added', () => {
    const made = shared(empty, { places: 1 })
    const lost = join(made.state, made.value.id, 1, 'mia')
    const moved = must(replaceDevice(lost.state, at(NOW), lost.one.id)).state
    const wider = must(changeShare(moved, at(NOW), made.value.id, { places: 2 })).state
    expect(wider.invites[0]!.knock).not.toBe(made.value.knock)
    expect(wider.invites[0]!.redeemCode).not.toBe(made.value.redeemCode)
  })

  it('that was replaced does not take a place that two others give back', () => {
    const made = shared(empty, { places: 3 })
    const lost = join(made.state, made.value.id, 1, 'mia')
    const first = join(lost.state, made.value.id, 2, 'bo')
    const second = join(first.state, made.value.id, 3, null)
    const moved = must(replaceDevice(second.state, at(NOW), lost.one.id)).state
    expect(moved.invites[0]!.knock).toBe(made.value.knock)
    const merged = identify(moved, at(NOW), second.one.id, 'bo')
    expect(merged.invites[0]!.used).toBe(2)
    expect(merged.invites[0]!.knock).not.toBe(made.value.knock)
  })

  it('can be replaced also when no further one fits', () => {
    let state = empty
    const shares = [0, 1, 2].map(() => {
      const made = shared(state, { places: 8 })
      state = made.state
      return made.value.id
    })
    let seed = 0
    for (const share of shares) for (let who = 0; who < 3; who += 1) for (let nth = 0; nth < 3; nth += 1) state = redeem(state, share, seed += 1, `u${who}`).state
    expect(state.credentials.filter(({ id, person }) => id !== person)).toHaveLength(FURTHER_COMPUTERS_MAX)
    expect(replaceDevice(state, at(NOW), state.credentials[1]!.id).ok).toBe(true)
  })

  it('is not brought back to a person who was stopped once somebody new has the account', () => {
    const { state, a, b } = twoComputers()
    const stopped = must(revoke(must(revoke(state, at(NOW), b)).state, at(NOW), a)).state
    const moved = must(replaceDevice(stopped, at(NOW), a))
    const { state: anew } = join(moved.state, moved.state.invites[0]!.id, 5, 'mia')
    expect(refusalOf(redeemPlace(anew, at(NOW), moved.value.id, deviceKeyText(6), {}, 'mia'))).toBe('invite_invalid')
    expect(replaceDevice(anew, at(NOW), a)).toEqual({ ok: false, reason: 'wrong_state' })
  })

  it('gives the place of the person back only when it is their last one', () => {
    const { state, share, a, b } = twoComputers()
    const one = must(removeComputer(state, at(NOW), a)).state
    expect(one.invites[0]!.used).toBe(1)
    const none = must(removeComputer(one, at(NOW), b)).state
    expect(none.invites[0]!.used).toBe(0)
    expect(peopleIn(none, share, NOW)).toBe(3)
  })

  it('goes with the person, as every other one does', () => {
    const { state, a } = twoComputers()
    const gone = must(removePerson(state, at(NOW), a)).state
    expect(gone.credentials.map(({ status, hidden }) => [status, hidden])).toEqual([['revoked', true], ['revoked', true]])
    // Whoever is removed and comes by a new link begins anew.
    const { one } = join(gone, gone.invites[0]!.id, 5, 'mia')
    expect(one.person).toBe(one.id)
  })

  it('gets a new link that keeps the person, whatever account the next computer shows', () => {
    const { state, a, b } = twoComputers()
    const moved = must(replaceDevice(state, at(NOW), b))
    const back = redeemPlace(moved.state, at(NOW), moved.value.id, deviceKeyText(7), {}, 'eve')
    expect(back.value.ok).toBe(true)
    expect(row(back.state, b)).toMatchObject({ person: a, user: { id: 'mia' }, deviceKey: deviceKeyText(7) })
    expect(row(back.state, a)).toEqual(row(state, a))
  })

  it('that left comes back to the person, also through another one of theirs', () => {
    const { state, share, a, b } = twoComputers()
    const gone = leave(leave(state, NOW, a), NOW, b)
    const { state: back, one } = join(gone, share, 3, 'mia')
    expect(one.person).toBe(a)
    expect(back.invites[0]!.used).toBe(1)
  })
})

describe('what is stored', () => {
  const stored = (state: ShareState) => JSON.parse(JSON.stringify(state)) as Record<string, unknown> & { credentials: Record<string, unknown>[] }

  it('is read back as it was', () => {
    const { state } = twoComputers()
    expect(readShareState(stored(state))).toEqual(state)
  })

  it('of before user ids keeps everybody with their bills and names, each as a person of one computer at half', () => {
    const made = shared(empty, { places: 3 })
    const { state, one } = join(made.state, made.value.id, 1, null, 'Mia')
    const ledger = { created: MS, signed: null, lines: [] }
    const spent = addCost({ ...state, credentials: [{ ...one, ledger, total: 5 }] }, MS, `invite:${one.id}`, 800)
    const old = stored(spent)
    for (const credential of old.credentials) for (const key of ['person', 'user', 'computerPaused', 'replacedLink']) delete credential[key]
    const read = readShareState(old)!
    expect(read).toEqual(spent)
    expect(row(read, one.id)).toMatchObject({ person: one.id, user: null, name: 'Mia', ledger, total: 805 })
    expect(used(read, one.id)).toBe(800)
    expect(allowed(read, one.id)).toBe(15_000)
  })

  it('cannot put a computer into a person of another account or share', () => {
    const { state, a, b } = twoComputers()
    const raw = stored(state)
    raw.credentials[1]!.user = { id: 'eve', checkedAt: NOW }
    expect(readShareState(raw)!.credentials.map(({ id }) => id)).toEqual([a])
    raw.credentials[1]!.user = null
    expect(readShareState(raw)!.credentials.map(({ id }) => id)).toEqual([a])
    expect(b).not.toBe(a)
  })

  it('has the day of a person rebuilt from what each of their computers used', () => {
    const { state, a, b } = twoComputers()
    const lost = { ...state, spending: null }
    const { day } = addCost(state, MS, 'x', 1).spending!
    expect(withRebuilt(lost, MS, { day, people: { [`invite:${a}`]: 30, [`invite:${b}`]: 12 } })!.people).toEqual({ [`invite:${a}`]: 42 })
  })
})

it('shows a person once, with their computers and the sum of the bills', () => {
  const { state, a, b } = twoComputers()
  const spent = addCost(addCost(state, MS, `invite:${a}`, 70_000), MS, `invite:${b}`, 50_000)
  const { roster, using } = viewOf(spent)
  expect(roster).toMatchObject([{ id: a, user: 'mia', name: 'Mia', usedToday: 1_200, total: 1_200, dailyAllowance: 30_000 }])
  expect(roster[0]!.computers.map(({ id }) => id).sort()).toEqual([a, b].sort())
  expect(using.people).toBe(0)
})
