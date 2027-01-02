import { beforeEach, describe, expect, it } from 'vitest'

import {
  changePerson, changeShare, deleteShare, forgetInfo, leave, markUsed, pauseShare, redeemPlace, removePerson, replaceDevice, revoke,
} from '../../../browser/modelShare/sharer/people'
import { IN_USE_MS } from '../../../browser/modelShare/sharer/limits'
import { nextQuiet, sharerView, type SharerView, type SharerViewInput } from '../../../browser/modelShare/sharer/sharerView'
import type { ShareState } from '../../../browser/modelShare/sharer/shareState'
import { addCost } from '../../../browser/modelShare/sharer/spending'
import { DAY, NOW, at, deviceKeyText, freshState, midnightAfter, must, setPaused, shared, sharedModel } from './fixtures'

let state: ShareState
beforeEach(async () => { state = await freshState() })

const share = (patch = {}): string => {
  const made = shared(state, patch)
  state = made.state
  return made.value.id
}
let seeds = 0
/** Someone joins the share; answers their id. */
const joinTo = (id: string, name = 'Mia'): string => {
  const joined = redeemPlace(state, at(NOW), id, deviceKeyText((seeds += 1)), { name }, `user-${seeds}`)
  if (!joined.value.ok) throw new Error(joined.value.refusal)
  state = joined.state
  return joined.value.credential.id
}
const join = (patch = {}, name?: string): string => joinTo(share(patch), name)
const look = (patch: Partial<SharerViewInput> = {}): SharerView => sharerView({
  state, nowMs: NOW * 1000, serving: true, relay: 'online', running: [], lastModel: () => 'Acme Large', refusing: [], offered: () => 1, ...patch,
})
const standing = (id: string, nowMs = NOW * 1000) => look({ nowMs }).roster.find(person => person.id === id)?.standing

describe('the people list', () => {
  it('says where each person stands, and in which share', () => {
    const team = share({ places: 3 })
    const [here, left] = [joinTo(team), joinTo(team)]
    const pair = share({ places: 2 })
    const [active, stopped, ends] = [joinTo(pair), joinTo(pair), join({ sharingEnds: NOW + DAY })]
    state = must(revoke(state, at(NOW), stopped)).state
    state = leave(state, NOW, left)
    expect([active, here, stopped, left].map(id => standing(id))).toEqual(['active', 'active', 'revoked', 'left'])
    expect(standing(ends, (NOW + 2 * DAY) * 1000)).toBe('expired')
    expect(look().roster.filter(person => person.share === team).map(({ id }) => id)).toEqual([here, left])
  })

  it('names the others who gave the same device code, and never the code', () => {
    const code = 'A'.repeat(43)
    const team = share({ places: 4, asks: ['device'] })
    const add = (name: string, device: string) => {
      const joined = redeemPlace(state, at(NOW), team, deviceKeyText((seeds += 1)), {
        name, device: { code: device, source: 'tpm' },
      })
      if (!joined.value.ok) throw new Error(joined.value.refusal)
      state = joined.state
      return joined.value.credential.id
    }
    add('Mia', code)
    const lee = add('Lee', code)
    add('Kim', `${'A'.repeat(42)}E`)
    const dana = add('Dana', code)
    state = forgetInfo(state, dana)
    const same = () => look().roster.map(person => [person.name, person.sameComputer])
    expect(same()).toEqual([['Mia', ['Lee']], ['Lee', ['Mia']], ['Kim', []], ['Dana', []]])
    expect(JSON.stringify(look())).not.toContain(code)
    state = must(revoke(state, at(NOW), lee)).state
    expect(same()[0]).toEqual(['Mia', ['Lee']])
    state = must(removePerson(state, at(NOW), lee)).state
    expect(same()[0]).toEqual(['Mia', []])
  })

  it('shows a person with a new invite as invited, whatever they were, and tells when it lapsed', () => {
    const [one, two] = [join(), join()]
    state = must(revoke(state, at(NOW), two)).state
    for (const id of [one, two]) state = must(replaceDevice(state, at(NOW), id)).state
    expect([standing(one), standing(two)]).toEqual(['invited', 'invited'])
    expect(look().roster[0]!.invite).toEqual({ id: state.invites.find(row => row.forCredential === one)!.id, useBy: NOW + 7 * DAY })
    const later = (NOW + 8 * DAY) * 1000
    expect([standing(one, later), standing(two, later)]).toEqual(['lapsed', 'revoked'])
    // They are the person's own and not shares.
    expect(look().shares).toHaveLength(2)
  })

  it('says how fast the last replies reached a person, if any was timed', () => {
    const [timed, other] = [join(), join()]
    const speeds = [{ first: 900, rate: 40 }, { first: 1_200, rate: null }, { first: 3_000, rate: 60 }]
    state = { ...state, credentials: state.credentials.map(row => (row.id === timed ? { ...row, speeds } : row)) }
    const speedOf = (id: string) => look().roster.find(person => person.id === id)!.speed
    expect([speedOf(timed), speedOf(other)]).toEqual([{ firstTokenMs: 1_200, tokensPerSecond: 40 }, null])
  })

  it('leaves out those taken off it', () => {
    const id = join()
    state = must(removePerson(state, at(NOW), id)).state
    expect(look().roster).toEqual([])
  })

  it('counts today\u2019s use in hundredths of a cent, from none again the next day', () => {
    const id = join()
    state = addCost(state, NOW * 1000, `invite:${id}`, 21_050)
    expect(look()).toMatchObject({ roster: [{ usedToday: 210 }], shares: [{ spent: { used: 210, since: NOW } }] })
    expect(look({ nowMs: (NOW + DAY) * 1000 })).toMatchObject({ roster: [{ usedToday: 0 }], shares: [{ spent: { used: 210, since: NOW } }] })
  })

  it('counts on when the clock goes back over midnight, and not from a day further ahead', () => {
    const id = join()
    const midnight = midnightAfter(NOW)
    state = must(changePerson(state, at(midnight), id, { extraToday: 7 })).state
    state = addCost(state, midnight * 1000, `invite:${id}`, 1_000)
    const back = (midnight - 1) * 1000
    expect(look({ nowMs: back }).roster[0]).toMatchObject({ usedToday: 10, extraToday: 7 })
    state = addCost(state, back, `invite:${id}`, 500)
    expect([look({ nowMs: back }), look({ nowMs: midnight * 1000 })].map(({ roster }) => roster[0]!.usedToday)).toEqual([15, 15])
    const daysBefore = (midnight - 3 * DAY) * 1000
    expect(look({ nowMs: daysBefore }).roster[0]).toMatchObject({ usedToday: 0, extraToday: 0 })
    expect(addCost(state, daysBefore, `invite:${id}`, 100).spending!.people).toEqual({ [`invite:${id}`]: 100 })
  })

  it('names who may know the link of a share whose places are all taken', () => {
    const team = share({ places: 1 })
    const id = joinTo(team)
    expect(look().shares[0]!.linkKnownTo).toBeNull()
    state = must(setPaused(state, id, true)).state
    expect(look().shares[0]!.linkKnownTo).toBe('Mia')
  })

  it('shows an own allowance and what was added for today, which is gone the next day', () => {
    const id = join()
    expect(look().roster[0]).toMatchObject({ dailyAllowance: 30_000, ownAllowance: null, extraToday: 0 })
    state = must(changePerson(state, at(NOW), id, { allowance: 100_000, extraToday: 5 })).state
    expect(look().roster[0]).toMatchObject({ dailyAllowance: 100_005, ownAllowance: 100_000, extraToday: 5 })
    expect(look({ nowMs: (NOW + DAY) * 1000 }).roster[0]).toMatchObject({ dailyAllowance: 100_000, extraToday: 0 })
  })

  it('sums what each person used on all days, and for a share also those taken off the list', () => {
    const team = share({ places: 3 })
    const [mia, lee] = [joinTo(team), joinTo(team, 'Lee')]
    state = addCost(state, (NOW - DAY) * 1000, `invite:${mia}`, 1_000)
    state = addCost(state, NOW * 1000, `invite:${mia}`, 2_000)
    state = addCost(state, NOW * 1000, `invite:${lee}`, 500)
    expect(look().roster.map(({ total }) => total)).toEqual([30, 5])
    state = must(removePerson(state, at(NOW), lee)).state
    expect(look()).toMatchObject({ roster: [{ total: 30 }], shares: [{ total: 35 }] })
    state = { ...state, credentials: state.credentials.map(one => ({ ...one, total: null })) }
    expect(look().roster[0]!.total).toBeNull()
  })

  it('counts everyone and every free place of each share, and nobody who was stopped', () => {
    const team = share({ places: 3 })
    const [, stopped] = [joinTo(team), joinTo(team)]
    join()
    expect(look().shares.map(({ people }) => people)).toEqual([1, 3])
    state = must(revoke(state, at(NOW), stopped)).state
    expect(look().shares.map(({ people }) => people)).toEqual([1, 2])
  })
})

describe('the shares', () => {
  it('are listed newest first with their models and limits, and not once deleted', () => {
    const first = share({ label: 'One' })
    const made = shared(state, { label: 'Two', places: 2, totalLimit: 7, spotCount: 2, effortCapped: false }, [sharedModel({ highestTier: 'low' })])
    state = made.state
    const { shares } = look({ offered: id => (id === first ? 0 : 1) })
    expect(shares.map(({ label, usable }) => [label, usable])).toEqual([['Two', 1], ['One', 0]])
    expect(shares[0]).toMatchObject({
      places: 2, used: 0, totalLimit: 7, spotCount: 2, effortCapped: false, windowLimit: 400_000, paused: false, limitReached: false, ended: false,
      spent: { used: 0, since: 0 }, models: [{ providerId: 'acme', modelId: 'acme-large-2031', highestTier: 'low' }],
    })
    state = must(deleteShare(state, NOW, made.value.id)).state
    expect(look().shares.map(({ id }) => id)).toEqual([first])
  })

  it('say what became of their link, their end date and a pause', () => {
    const id = share({ sharingEnds: NOW + 30 * DAY })
    const now = (days: number) => look({ nowMs: (NOW + days * DAY) * 1000 }).shares[0]
    expect(now(0)).toMatchObject({ link: 'open', ended: false, paused: false })
    expect(now(8)).toMatchObject({ link: 'lapsed', ended: false })
    expect(now(31)).toMatchObject({ link: 'lapsed', ended: true })
    joinTo(id)
    state = must(pauseShare(state, id, true)).state
    expect(now(8)).toMatchObject({ link: 'full', paused: true })
  })
})

describe('who is using it now', () => {
  it('names one person and their model, and only counts several', () => {
    const [ada, bob] = [join({}, 'Ada'), join({}, 'Bob')]
    const reply = (credentialId: string) => ({ credentialId, modelName: 'Acme Large' })
    expect(look({ running: [reply(ada), reply(ada)] }).using).toEqual({ people: 1, replying: 1, only: { name: 'Ada', modelName: 'Acme Large' } })
    const both = look({ running: [reply(ada), reply(bob)] })
    expect(both.using).toEqual({ people: 2, replying: 2, only: null })
    expect(both.roster.map(person => person.using)).toEqual([true, true])
  })

  it('still counts someone between two replies, until they were quiet for a while', () => {
    const ada = join({}, 'Ada')
    state = markUsed(state, NOW, ada)
    const after = (ms: number, patch = {}) => look({ nowMs: NOW * 1000 + ms, ...patch })
    expect(after(IN_USE_MS - 1)).toMatchObject({
      using: { people: 1, replying: 0, only: { name: 'Ada', modelName: 'Acme Large' } }, roster: [{ using: true }],
    })
    expect(after(0, { lastModel: () => null }).using.only).toEqual({ name: 'Ada', modelName: null })
    expect(after(IN_USE_MS)).toMatchObject({ using: { people: 0, replying: 0, only: null }, roster: [{ using: false }] })
    expect(nextQuiet(state, NOW * 1000)).toBe(NOW * 1000 + IN_USE_MS)
    expect(nextQuiet(state, NOW * 1000 + IN_USE_MS)).toBeNull()
  })

  it('does not count someone who cannot go on, unless a reply is still in progress', () => {
    const team = share()
    const ada = joinTo(team, 'Ada')
    state = markUsed(state, NOW, ada)
    const using = (patch = {}) => look(patch).using.people
    const before = state
    expect(using()).toBe(1)
    expect(using({ serving: false })).toBe(0)
    state = must(setPaused(before, ada, true)).state
    expect(using()).toBe(0)
    expect(using({ running: [{ credentialId: ada, modelName: 'Acme Large' }] })).toBe(1)
    state = must(pauseShare(before, team, true)).state
    expect(using()).toBe(0)
    state = must(revoke(before, at(NOW), ada)).state
    expect(using()).toBe(0)
    state = must(changeShare(before, at(NOW), team, { totalLimit: 0 })).state
    expect(using()).toBe(0)
    state = must(changeShare(before, at(NOW), team, { dailyAllowance: 0 })).state
    expect(using()).toBe(0)
  })
})

describe('what needs attention', () => {
  it('is nothing for a paused person or a paused share, whatever it spent', () => {
    const id = share({ totalLimit: 0 })
    const person = joinTo(id)
    state = must(setPaused(state, person, true)).state
    state = must(pauseShare(state, id, true)).state
    expect(look({ relay: 'connecting' }).attention).toEqual([])
  })

  it('is nothing for a share that is over, whatever it spent', () => {
    share({ totalLimit: 0, sharingEnds: NOW + DAY })
    expect(look({}).attention).toHaveLength(1)
    expect(look({ nowMs: (NOW + 2 * DAY) * 1000 }).attention).toEqual([])
  })

  it('comes most pressing first', () => {
    const team = share({ places: 2, label: 'Team' })
    joinTo(team)
    state = must(changeShare(state, at(NOW), team, { totalLimit: 0 })).state
    const refusing = [{ id: 'acme', label: 'Acme' }]
    expect(look({ relay: 'unreachable', refusing }).attention).toEqual([
      { kind: 'relay' },
      { kind: 'limit', id: team, label: 'Team' },
      { kind: 'provider', id: 'acme', label: 'Acme' },
    ])
    expect(look({ serving: false, relay: 'off', refusing }).attention).toEqual([])
  })
})

it('holds no secret of a share or a person', () => {
  join()
  share({ label: 'Kim' })
  const text = JSON.stringify(look())
  const secrets = [
    state.hostToken,
    ...state.invites.flatMap(row => [row.redeemCode, row.knock]),
    ...state.credentials.flatMap(row => [row.knock!, row.deviceKey!]),
  ]
  expect(secrets.filter(secret => text.includes(secret))).toEqual([])
})
