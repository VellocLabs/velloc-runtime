import { beforeEach, describe, expect, it } from 'vitest'

import { createInvite, decline, hide, redeemPlace, replaceDevice, revoke, setPaused } from '../../../browser/modelShare/sharer/people'
import { sharerView, type SharerView, type SharerViewInput } from '../../../browser/modelShare/sharer/sharerView'
import type { ShareState } from '../../../browser/modelShare/sharer/shareState'
import { addCost } from '../../../browser/modelShare/sharer/spending'
import { DAY, NOW, at, deviceKeyText, draft, freshState, must } from './fixtures'

let state: ShareState
beforeEach(async () => { state = await freshState({ peopleLimit: 8 }) })

let seeds = 0
/** Someone joins; answers their id. */
const join = (patch = {}, name = 'Mia'): string => {
  const made = must(createInvite(state, at(NOW), draft(patch)))
  const joined = redeemPlace(made.state, at(NOW), made.value.id, { deviceKey: deviceKeyText((seeds += 1)), name })
  if (!joined.value.ok) throw new Error(joined.value.refusal)
  state = joined.state
  return joined.value.credential.id
}
const look = (patch: Partial<SharerViewInput> = {}): SharerView => sharerView({
  state, nowMs: NOW * 1000, serving: true, relay: 'online', running: [], refusing: [], offered: 1, spotsInUse: 0, ...patch,
})
const standing = (id: string, nowMs = NOW * 1000) => look({ nowMs }).roster.find(person => person.id === id)?.standing

describe('the people list', () => {
  it('says where each person stands', () => {
    const active = join()
    const awaiting = join({ places: 2, needsApproval: true })
    const ends = join({ sharingEnds: NOW + DAY })
    const stopped = join()
    const declined = join({ places: 2, needsApproval: true })
    state = must(revoke(state, NOW, stopped)).state
    state = must(decline(state, NOW, declined)).state
    expect([active, awaiting, stopped, declined].map(id => standing(id))).toEqual(['active', 'awaiting', 'revoked', 'declined'])
    expect(standing(ends, (NOW + 2 * DAY) * 1000)).toBe('expired')
  })

  it('shows a person with a new invite as invited, whatever they were, and tells when it lapsed', () => {
    const [one, two] = [join(), join()]
    state = must(revoke(state, NOW, two)).state
    for (const id of [one, two]) state = must(replaceDevice(state, at(NOW), id)).state
    expect([standing(one), standing(two)]).toEqual(['invited', 'invited'])
    expect(look().roster[0]!.invite).toEqual({ id: state.invites.find(row => row.forCredential === one)!.id, useBy: NOW + 7 * DAY })
    const later = (NOW + 8 * DAY) * 1000
    expect([standing(one, later), standing(two, later)]).toEqual(['lapsed', 'revoked'])
    // They are the person's own and not rows of their own.
    expect(look().invites).toEqual([])
  })

  it('leaves out those taken off it', () => {
    const id = join()
    state = must(hide(must(revoke(state, NOW, id)).state, NOW, id)).state
    expect(look().roster).toEqual([])
  })

  it('counts today\u2019s use in hundredths of a cent, from none again the next day', () => {
    const id = join()
    state = addCost(state, NOW * 1000, `invite:${id}`, 21_050)
    expect(look()).toMatchObject({ today: { used: 210 }, cumulative: { used: 210, since: NOW }, roster: [{ usedToday: 210 }] })
    const next = look({ nowMs: (NOW + DAY) * 1000 })
    expect(next).toMatchObject({ today: { used: 0 }, cumulative: { used: 210 }, roster: [{ usedToday: 0 }] })
    expect(next.today.resetsAt).toBeGreaterThan(NOW + DAY)
  })

  it('counts people and unused places apart', () => {
    join({ places: 3 })
    expect(look().people).toEqual({ count: 3, unusedPlaces: 2 })
  })
})

describe('the invites', () => {
  it('are the unused ones, and those with several places while someone is in them', () => {
    const single = must(createInvite(state, at(NOW), draft({ label: 'Kim' })))
    state = single.state
    const mia = join({ places: 2, label: 'Team' })
    expect(look().invites.map(row => [row.label, row.used, row.places, row.open])).toEqual([['Kim', 0, 1, true], ['Team', 1, 2, true]])
    const later = (NOW + 8 * DAY) * 1000
    expect(look({ nowMs: later }).invites.map(row => [row.label, row.open])).toEqual([['Kim', false], ['Team', false]])
    state = must(revoke(state, NOW, mia)).state
    expect(look({ nowMs: later }).invites.map(row => row.label)).toEqual(['Kim'])
  })
})

describe('who is using it now', () => {
  it('names one person and their model, and only counts several', () => {
    const [ada, bob] = [join({ label: 'Ada' }), join({ label: 'Bob' })]
    const reply = (credentialId: string) => ({ credentialId, modelName: 'Acme Large' })
    expect(look({ running: [reply(ada), reply(ada)] }).using).toEqual({ people: 1, only: { name: 'Ada', modelName: 'Acme Large' } })
    const both = look({ running: [reply(ada), reply(bob)] })
    expect(both.using).toEqual({ people: 2, only: null })
    expect(both.roster.map(person => person.using)).toEqual([true, true])
  })
})

describe('what needs attention', () => {
  it('is nothing for a paused person or a full list', () => {
    const id = join()
    state = must(setPaused({ ...state, peopleLimit: 1 }, id, true)).state
    expect(look({ relay: 'connecting' }).attention).toEqual([])
  })

  it('comes most pressing first, both totals as one', () => {
    const id = join({ places: 2, needsApproval: true }, 'Mia')
    state = { ...state, totalDailyLimit: 0, cumulativeLimit: 0 }
    const refusing = [{ id: 'acme', label: 'Acme' }]
    expect(look({ relay: 'unreachable', refusing }).attention).toEqual([
      { kind: 'relay' },
      { kind: 'awaiting', id, name: 'Mia' },
      { kind: 'limits', cumulative: true, daily: true },
      { kind: 'provider', id: 'acme', label: 'Acme' },
    ])
    expect(look({ serving: false, relay: 'off', refusing }).attention).toEqual([])
  })
})

it('holds no secret of an invite or a person', () => {
  join()
  state = must(createInvite(state, at(NOW), draft({ label: 'Kim' }))).state
  const text = JSON.stringify(look())
  const secrets = [
    state.hostToken, state.longTermKey.d,
    ...state.invites.flatMap(row => [row.redeemCode, row.knock]),
    ...state.credentials.flatMap(row => [row.knock!, row.deviceKey!]),
  ]
  expect(secrets.filter(secret => text.includes(secret))).toEqual([])
})
