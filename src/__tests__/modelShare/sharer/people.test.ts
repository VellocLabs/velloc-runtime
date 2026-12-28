import { beforeEach, describe, expect, it } from 'vitest'

import {
  ENDED_ANSWER_SECONDS,
  KNOCKS_MAX,
  admittedKnocks,
  approve,
  cancelInvite,
  changeInvite,
  createInvite,
  decline,
  hide,
  leave,
  markSeen,
  nextDeadline,
  peopleCount,
  redeemPlace,
  rename,
  renewInvite,
  replaceDevice,
  revoke,
  setAllowance,
  setPaused,
  setPeopleLimit,
  setSharingEnds,
  setSpotCount,
  standingOf,
} from '../../../browser/modelShare/sharer/people'
import { INVITE_USE_BY_SECONDS } from '../../../browser/modelShare/sharer/limits'
import type { ShareInvite, ShareState } from '../../../browser/modelShare/sharer/shareState'
import { DAY, NOW, at, deviceKeyText, draft, freshState, must } from './fixtures'

let empty: ShareState
beforeEach(async () => {
  empty = await freshState()
})

/** A state with one person who redeemed an invite of their own. */
function withPerson(state: ShareState, seed = 1, patch = {}, now = NOW) {
  const made = must(createInvite(state, at(now), draft(patch)))
  const redeemed = redeemPlace(made.state, at(now), made.value.id, { deviceKey: deviceKeyText(seed), name: `P${seed}` })
  if (!redeemed.value.ok) throw new Error(redeemed.value.refusal)
  return { state: redeemed.state, invite: made.value, person: redeemed.value.credential }
}
const personIn = (state: ShareState, id: string) => state.credentials.find(row => row.id === id)!

describe('redeeming', () => {
  it('makes a credential of its own from a one-place invite, under the name the sharer wrote', () => {
    const { state, invite, person } = withPerson(empty, 1, { dailyAllowance: 10_000, tier: 'light' })
    expect(person).toMatchObject({
      name: 'Ada', dailyAllowance: 10_000, tier: 'light', status: 'active', joinedAt: NOW, deviceKey: deviceKeyText(1),
    })
    expect(person.knock).not.toBe(invite.knock)
    expect(state.credentials).toHaveLength(1)
    expect(state.invites[0].used).toBe(1)
  })

  it('gives each place to one person and then says none are left', () => {
    const made = must(createInvite(empty, at(NOW), draft({ places: 2, label: 'Team' })))
    let { state } = made
    for (const seed of [1, 2]) {
      const next = redeemPlace(state, at(NOW), made.value.id, { deviceKey: deviceKeyText(seed), name: `P${seed}` })
      expect(next.value).toMatchObject({ ok: true, credential: { name: `P${seed}` } })
      state = next.state
    }
    const late = redeemPlace(state, at(NOW), made.value.id, { deviceKey: deviceKeyText(3), name: 'P3' })
    expect(late.value).toEqual({ ok: false, refusal: 'no_places_left' })
    expect(late.state).toBe(state)
  })

  it('gives the same computer its own credential back, also when no place is left', () => {
    const { state, invite, person } = withPerson(empty)
    const again = redeemPlace(state, at(NOW + 5), invite.id, { deviceKey: deviceKeyText(1) })
    expect(again.state).toBe(state)
    expect(again.value).toEqual({ ok: true, credential: person })
  })

  it('needs a name when the invite has several places', () => {
    const made = must(createInvite(empty, at(NOW), draft({ places: 2 })))
    const result = redeemPlace(made.state, at(NOW), made.value.id, { deviceKey: deviceKeyText(1) })
    expect(result.value).toEqual({ ok: false, refusal: 'name_needed' })
    expect(result.state).toBe(made.state)
  })

  it('refuses an unknown, a cancelled and a lapsed invite the same way', () => {
    const made = must(createInvite(empty, at(NOW), draft()))
    const request = { deviceKey: deviceKeyText(1) }
    const invalid = { ok: false, refusal: 'invite_invalid' }
    expect(redeemPlace(empty, at(NOW), made.value.id, request).value).toEqual(invalid)
    const cancelled = must(cancelInvite(made.state, made.value.id)).state
    expect(redeemPlace(cancelled, at(NOW), made.value.id, request).value).toEqual(invalid)
    const last = NOW + INVITE_USE_BY_SECONDS
    expect(redeemPlace(made.state, at(last + 1), made.value.id, request).value).toEqual(invalid)
    expect(redeemPlace(made.state, at(last), made.value.id, request).value.ok).toBe(true)
  })

  it('waits for approval only when an invite with several places asks for it', () => {
    const several = withPerson(empty, 1, { places: 2, needsApproval: true })
    expect(standingOf(several.person, NOW)).toBe('awaiting_approval')
    const approved = must(approve(several.state, several.person.id)).state
    expect(standingOf(personIn(approved, several.person.id), NOW)).toBe('usable')
    expect(approve(approved, several.person.id)).toEqual({ ok: false, reason: 'wrong_state' })

    expect(standingOf(withPerson(empty, 1, { needsApproval: true }).person, NOW)).toBe('usable')
  })

  it('does not let a declined computer take another place, or give its place back', () => {
    const { state, invite, person } = withPerson(empty, 1, { places: 2, needsApproval: true })
    const declined = must(decline(state, NOW, person.id)).state
    const again = redeemPlace(declined, at(NOW), invite.id, { deviceKey: deviceKeyText(1), name: 'P1' })
    expect(again.value).toEqual({ ok: false, refusal: 'revoked' })
    expect(declined.invites[0].used).toBe(1)
  })

  it('leaves those who joined alone when the invite is cancelled', () => {
    const { state, invite, person } = withPerson(empty, 1, { places: 3 })
    const cancelled = must(cancelInvite(state, invite.id)).state
    expect(peopleCount(cancelled, NOW)).toBe(1)
    expect(standingOf(personIn(cancelled, person.id), NOW)).toBe('usable')
  })
})

describe('making an invite', () => {
  it.each([
    [{ label: '' }], [{ label: 'x'.repeat(41) }], [{ label: 'a\u202eb' }], [{ places: 0 }], [{ places: 9 }], [{ places: 1.5 }],
    [{ dailyAllowance: -1 }], [{ dailyAllowance: 0.5 }], [{ sharingEnds: NOW }], [{ sharingEnds: Number.NaN }],
  ])('refuses %j', patch => {
    expect(createInvite(empty, at(NOW), draft(patch))).toEqual({ ok: false, reason: 'bad_value' })
  })

  it('is not open for longer than the sharing it invites to', () => {
    const made = must(createInvite(empty, at(NOW), draft({ sharingEnds: NOW + DAY })))
    expect(made.value.useBy).toBe(NOW + DAY)
  })
})

describe('the people limit', () => {
  it('counts the places of open invites from the moment they are made', () => {
    const made = must(createInvite(empty, at(NOW), draft({ places: 3 })))
    expect(peopleCount(made.state, NOW)).toBe(3)
    expect(createInvite(made.state, at(NOW), draft({ places: 3 }))).toEqual({ ok: false, reason: 'people_limit' })
    expect(createInvite(made.state, at(NOW), draft({ places: 2 })).ok).toBe(true)
    expect(peopleCount(made.state, NOW + INVITE_USE_BY_SECONDS + 1)).toBe(0)
  })

  it('counts a redeemed place once', () => {
    const { state } = withPerson(empty, 1, { places: 3 })
    expect(peopleCount(state, NOW)).toBe(3)
  })

  it('counts paused and waiting people, and not those who ended or expired', () => {
    const { state, person, invite } = withPerson(empty, 1, { places: 2, needsApproval: true, sharingEnds: NOW + DAY })
    const only = must(cancelInvite(state, invite.id)).state
    expect(peopleCount(only, NOW)).toBe(1)
    expect(peopleCount(must(setPaused(only, person.id, true)).state, NOW)).toBe(1)
    expect(peopleCount(must(decline(only, NOW, person.id)).state, NOW)).toBe(0)
    expect(peopleCount(must(revoke(only, NOW, person.id)).state, NOW)).toBe(0)
    expect(peopleCount(leave(only, NOW, person.id), NOW)).toBe(0)
    expect(peopleCount(only, NOW + DAY)).toBe(1)
    expect(peopleCount(only, NOW + DAY + 1)).toBe(0)
  })

  it('lets a counted person get another computer when full, and nobody else in', () => {
    const { state, person } = withPerson({ ...empty, peopleLimit: 1, spotCount: 1 })
    const replaced = must(replaceDevice(state, at(NOW), person.id))
    expect(peopleCount(replaced.state, NOW)).toBe(1)
    expect(createInvite(state, at(NOW), draft())).toEqual({ ok: false, reason: 'people_limit' })
  })

  it('keeps an ended or expired person out when full', () => {
    const first = withPerson({ ...empty, peopleLimit: 1, spotCount: 1 }, 1, { sharingEnds: NOW + DAY })
    const later = NOW + DAY + 1
    const second = withPerson(first.state, 2, {}, later)
    const full = { ok: false, reason: 'people_limit' }
    expect(setSharingEnds(second.state, later, first.person.id, later + DAY)).toEqual(full)
    expect(replaceDevice(second.state, at(later), first.person.id, 0)).toEqual(full)
    const roomy = must(revoke(second.state, later, second.person.id)).state
    expect(replaceDevice(roomy, at(later), second.person.id).ok).toBe(true)
    expect(setSharingEnds(roomy, later, first.person.id, 0).ok).toBe(true)
  })

  it('removes nobody when lowered', () => {
    let { state } = withPerson(empty, 1)
    state = withPerson(state, 2).state
    const lowered = must(setPeopleLimit(state, 1)).state
    expect(peopleCount(lowered, NOW)).toBe(2)
    expect(createInvite(lowered, at(NOW), draft())).toEqual({ ok: false, reason: 'people_limit' })
  })

  it('takes the spot count along while the two are equal, and otherwise only clamps it', () => {
    expect(must(setPeopleLimit(empty, 8)).state.spotCount).toBe(8)
    const apart = must(setSpotCount(empty, 3)).state
    expect(must(setPeopleLimit(apart, 8)).state.spotCount).toBe(3)
    expect(must(setPeopleLimit(apart, 2)).state.spotCount).toBe(2)
    expect(setSpotCount(empty, 6)).toEqual({ ok: false, reason: 'bad_value' })
    expect(setPeopleLimit(empty, 9)).toEqual({ ok: false, reason: 'bad_value' })
  })
})

describe('another computer for the same person', () => {
  it('ends the old device at once and keeps the person', () => {
    const { state, person } = withPerson(empty)
    const replaced = must(replaceDevice(must(rename(state, person.id, 'Ada L')).state, at(NOW), person.id))
    expect(personIn(replaced.state, person.id)).toMatchObject({ deviceKey: null, knock: null, name: 'Ada L' })
    const back = redeemPlace(replaced.state, at(NOW + 9), replaced.value.id, { deviceKey: deviceKeyText(2) })
    expect(back.value).toMatchObject({ ok: true, credential: { id: person.id, name: 'Ada L', deviceKey: deviceKeyText(2), joinedAt: NOW } })
    expect(back.state.credentials).toHaveLength(1)
    expect(peopleCount(back.state, NOW)).toBe(1)
  })

  it('brings a revoked person back, and keeps one still waiting for approval waiting', () => {
    const { state, person } = withPerson(empty)
    const revoked = must(revoke(state, NOW, person.id)).state
    const again = must(replaceDevice(revoked, at(NOW), person.id))
    expect(peopleCount(again.state, NOW)).toBe(1)
    const back = redeemPlace(again.state, at(NOW), again.value.id, { deviceKey: deviceKeyText(2) })
    expect(back.value).toMatchObject({ ok: true, credential: { status: 'active', endedAt: 0 } })

    const waiting = withPerson(empty, 1, { places: 2, needsApproval: true })
    const moved = must(replaceDevice(waiting.state, at(NOW), waiting.person.id))
    const redeemed = redeemPlace(moved.state, at(NOW), moved.value.id, { deviceKey: deviceKeyText(2) })
    expect(redeemed.value).toMatchObject({ ok: true, credential: { status: 'awaiting' } })
  })

  it('leaves one such invite open at a time, and none once the person is revoked', () => {
    const { state, person } = withPerson(empty)
    const first = must(replaceDevice(state, at(NOW), person.id))
    const second = must(replaceDevice(first.state, at(NOW), person.id))
    const open = (from: ShareState): ShareInvite[] => from.invites.filter(row => row.forCredential && !row.cancelled)
    expect(open(second.state).map(row => row.id)).toEqual([second.value.id])
    expect(open(must(revoke(second.state, NOW, person.id)).state)).toEqual([])
  })

  it('follows an end date changed after the invite was made', () => {
    const { state, person } = withPerson(empty)
    const replaced = must(replaceDevice(state, at(NOW), person.id))
    const dated = must(setSharingEnds(replaced.state, NOW, person.id, NOW + DAY)).state
    expect(dated.invites.find(row => row.id === replaced.value.id)).toMatchObject({ sharingEnds: NOW + DAY, useBy: NOW + DAY })
    const back = redeemPlace(dated, at(NOW), replaced.value.id, { deviceKey: deviceKeyText(2) })
    expect(back.value).toMatchObject({ ok: true, credential: { sharingEnds: NOW + DAY } })
  })

  it('needs an end date in the future', () => {
    const { state, person } = withPerson(empty, 1, { sharingEnds: NOW + DAY })
    expect(replaceDevice(state, at(NOW + DAY + 1), person.id)).toEqual({ ok: false, reason: 'bad_value' })
  })
})

describe('pausing and ending', () => {
  it('undoes a pause and never a revoke', () => {
    const { state, person } = withPerson(empty)
    const paused = must(setPaused(state, person.id, true)).state
    expect(standingOf(personIn(paused, person.id), NOW)).toBe('paused')
    expect(standingOf(personIn(must(setPaused(paused, person.id, false)).state, person.id), NOW)).toBe('usable')
    const revoked = must(revoke(paused, NOW, person.id)).state
    expect(setPaused(revoked, person.id, false)).toEqual({ ok: false, reason: 'wrong_state' })
    expect(setSharingEnds(revoked, NOW, person.id, 0)).toEqual({ ok: false, reason: 'wrong_state' })
  })

  it('answers "not found" for a person or invite there is none of', () => {
    const missing = { ok: false, reason: 'not_found' }
    for (const result of [
      approve(empty, 'x'), decline(empty, NOW, 'x'), revoke(empty, NOW, 'x'), setPaused(empty, 'x', true),
      rename(empty, 'x', 'A'), setSharingEnds(empty, NOW, 'x', 0), replaceDevice(empty, at(NOW), 'x'), cancelInvite(empty, 'x'),
    ]) expect(result).toEqual(missing)
  })
})

describe('knock values', () => {
  it('admits a revoked person for a day more, and one who left not at all', () => {
    const { state, person, invite } = withPerson(empty)
    const only = must(cancelInvite(state, invite.id)).state
    expect(admittedKnocks(only, NOW)).toEqual([person.knock])
    const revoked = must(revoke(only, NOW, person.id)).state
    expect(admittedKnocks(revoked, NOW + ENDED_ANSWER_SECONDS)).toEqual([person.knock])
    expect(admittedKnocks(revoked, NOW + ENDED_ANSWER_SECONDS + 1)).toEqual([])
    expect(admittedKnocks(leave(only, NOW, person.id), NOW)).toEqual([])
  })

  it('admits an invite until its use-by time, places left or not', () => {
    const { state, invite } = withPerson(empty)
    expect(admittedKnocks(state, NOW + INVITE_USE_BY_SECONDS)).toContain(invite.knock)
    expect(admittedKnocks(state, NOW + INVITE_USE_BY_SECONDS + 1)).not.toContain(invite.knock)
  })

  it('stays within what the relay takes and keeps those who can use the models', () => {
    const { state, person } = withPerson(empty)
    const expired = Array.from({ length: 80 }, (_, index) => ({ ...person, id: `old${index}`, knock: `old${index}`, sharingEnds: NOW - 1 }))
    const knocks = admittedKnocks({ ...state, credentials: [...expired, person] }, NOW)
    expect(knocks).toHaveLength(KNOCKS_MAX)
    expect(knocks[0]).toBe(person.knock)
  })
})

describe('the next deadline', () => {
  it('is the first moment something changes by itself', () => {
    expect(nextDeadline(empty, NOW)).toBeNull()
    const { state, person, invite } = withPerson(empty, 1, { sharingEnds: NOW + DAY })
    expect(nextDeadline(state, NOW)).toBe(NOW + DAY + 1)
    expect(nextDeadline(state, NOW + DAY + 1)).toBeNull()
    const revoked = must(revoke(must(cancelInvite(state, invite.id)).state, NOW + 5, person.id)).state
    expect(nextDeadline(revoked, NOW + 5)).toBe(NOW + 5 + ENDED_ANSWER_SECONDS + 1)
  })
})

describe('what the list keeps of a person', () => {
  const team = (patch = {}) => must(createInvite(empty, at(NOW), draft({ places: 3, label: 'Team', ...patch })))
  const joining = (state: ShareState, id: string, seed: number, name: string) => {
    const next = redeemPlace(state, at(NOW), id, { deviceKey: deviceKeyText(seed), name })
    if (!next.value.ok) throw new Error(next.value.refusal)
    return { state: next.state, person: next.value.credential }
  }

  it('is who typed the name, whether they are new, and which invite they came by', () => {
    const made = team()
    const { state, person } = joining(made.state, made.value.id, 1, 'Mia')
    expect(person).toMatchObject({ nameTyped: true, isNew: true, group: made.value.id, redeemedAt: NOW, lastUsedAt: 0 })
    expect(personIn(markSeen(state), person.id).isNew).toBe(false)
    expect(personIn(must(rename(state, person.id, 'Mia R')).state, person.id)).toMatchObject({ name: 'Mia R', nameTyped: false })
    const asked = team({ needsApproval: true })
    expect(joining(asked.state, asked.value.id, 1, 'Mia').person.isNew).toBe(false)
    expect(withPerson(empty).person).toMatchObject({ nameTyped: false, isNew: false, group: null })
  })

  it('is what they call themselves and their computer, also under a name the sharer gave', () => {
    const system = { os: 'Windows 11 Pro 10.0.26200', arch: 'x86_64' }
    const made = must(createInvite(empty, at(NOW), draft({ label: 'Dana' })))
    const { state, value } = redeemPlace(made.state, at(NOW), made.value.id, { deviceKey: deviceKeyText(1), name: 'dana77', system })
    if (!value.ok) throw new Error(value.refusal)
    expect(value.credential).toMatchObject({ name: 'Dana', nameTyped: false, ownName: 'dana77', system })
    const moved = must(replaceDevice(state, at(NOW), value.credential.id))
    const back = redeemPlace(moved.state, at(NOW), moved.value.id, { deviceKey: deviceKeyText(2) })
    // The computer is another one, which said nothing of itself; the person is the same.
    expect(back.value).toMatchObject({ ok: true, credential: { ownName: 'dana77', system: null } })
  })

  it('numbers a name someone on the list already has, within the longest a name may be', () => {
    const made = team()
    const long = 'x'.repeat(40)
    const first = joining(made.state, made.value.id, 1, long)
    const second = joining(first.state, made.value.id, 2, long)
    expect(second.person.name).toBe(`${'x'.repeat(38)} 2`)
    expect(joining(second.state, made.value.id, 3, long).person.name).toBe(`${'x'.repeat(38)} 3`)
  })

  it('keeps the group and the joining time when they get another computer', () => {
    const made = team()
    const { state, person } = joining(made.state, made.value.id, 1, 'Mia')
    const replaced = must(replaceDevice(state, at(NOW + DAY), person.id))
    const again = redeemPlace(replaced.state, at(NOW + DAY), replaced.value.id, { deviceKey: deviceKeyText(9) })
    expect(personIn(again.state, person.id)).toMatchObject({ group: made.value.id, joinedAt: NOW, redeemedAt: NOW + DAY })
  })
})

describe('taking someone off the list', () => {
  it('needs their access to be over, and does not let them in by the old invite again', () => {
    const made = must(createInvite(empty, at(NOW), draft({ places: 2 })))
    const joined = redeemPlace(made.state, at(NOW), made.value.id, { deviceKey: deviceKeyText(1), name: 'Mia' })
    const { id } = joined.state.credentials[0]!
    expect(hide(joined.state, NOW, id)).toEqual({ ok: false, reason: 'wrong_state' })
    const hidden = must(hide(must(revoke(joined.state, NOW, id)).state, NOW, id)).state
    expect(personIn(hidden, id)).toMatchObject({ hidden: true, status: 'revoked' })
    expect(redeemPlace(hidden, at(NOW), made.value.id, { deviceKey: deviceKeyText(1), name: 'Mia' }).value)
      .toEqual({ ok: false, refusal: 'revoked' })
  })

  it('ends an expired person for good, and waits while a new invite for them is open', () => {
    const { state, person } = withPerson(empty, 1, { sharingEnds: NOW + DAY })
    const later = NOW + 2 * DAY
    expect(personIn(must(hide(state, later, person.id)).state, person.id)).toMatchObject({ hidden: true, status: 'revoked', endedAt: later })
    const invited = must(replaceDevice(state, at(later), person.id, later + DAY)).state
    expect(hide(invited, later, person.id)).toEqual({ ok: false, reason: 'wrong_state' })
  })
})

describe('changing what was promised', () => {
  it('sets a person\u2019s amount, and that of the invite waiting for them', () => {
    const { state, person } = withPerson(empty)
    const invited = must(replaceDevice(state, at(NOW), person.id))
    const changed = must(setAllowance(invited.state, person.id, 'custom', 12_345)).state
    expect(personIn(changed, person.id)).toMatchObject({ tier: 'custom', dailyAllowance: 12_345 })
    expect(changed.invites.find(row => row.id === invited.value.id)).toMatchObject({ tier: 'custom', dailyAllowance: 12_345 })
    expect(setAllowance(state, person.id, 'custom', -1)).toEqual({ ok: false, reason: 'bad_value' })
  })

  it('dates someone who was stopped only while a new invite for them is open', () => {
    const { state, person } = withPerson(empty)
    const stopped = must(revoke(state, NOW, person.id)).state
    expect(setSharingEnds(stopped, NOW, person.id, NOW + DAY)).toEqual({ ok: false, reason: 'wrong_state' })
    const invited = must(replaceDevice(stopped, at(NOW), person.id)).state
    expect(personIn(must(setSharingEnds(invited, NOW, person.id, NOW + DAY)).state, person.id).sharingEnds).toBe(NOW + DAY)
  })

  it('changes an open invite, and of a lapsed one only the label', () => {
    const { state, value } = must(createInvite(empty, at(NOW), draft()))
    const shorter = must(changeInvite(state, NOW, value.id, { sharingEnds: NOW + DAY, tier: 'light', dailyAllowance: 1 })).state
    expect(shorter.invites[0]).toMatchObject({ sharingEnds: NOW + DAY, useBy: NOW + DAY, dailyAllowance: 1 })
    // Longer again, it is open as long as an invite can be.
    expect(must(changeInvite(shorter, NOW, value.id, { sharingEnds: 0 })).state.invites[0]!.useBy).toBe(NOW + INVITE_USE_BY_SECONDS)
    const lapsed = NOW + INVITE_USE_BY_SECONDS + 1
    expect(changeInvite(state, lapsed, value.id, { sharingEnds: 0 })).toEqual({ ok: false, reason: 'wrong_state' })
    expect(must(changeInvite(state, lapsed, value.id, { label: 'Dana' })).state.invites[0]!.label).toBe('Dana')
  })

  it('puts a new invite in the place of one nobody used, which then answers nothing', () => {
    const { state, value } = must(createInvite({ ...empty, peopleLimit: 1 }, at(NOW), draft()))
    const renewed = must(renewInvite(state, at(NOW + DAY), value.id))
    expect(renewed.state.invites).toHaveLength(1)
    expect(renewed.value).toMatchObject({ label: 'Ada', dailyAllowance: 30_000, useBy: NOW + DAY + INVITE_USE_BY_SECONDS })
    expect(renewed.value.redeemCode).not.toBe(value.redeemCode)
    expect(redeemPlace(renewed.state, at(NOW + DAY), value.id, { deviceKey: deviceKeyText(1) }).value).toEqual({ ok: false, refusal: 'invite_invalid' })
    expect(renewInvite(withPerson(empty).state, at(NOW), withPerson(empty).invite.id)).toMatchObject({ ok: false })
  })

  it('needs room for an invite that had lapsed', () => {
    const { state, value } = must(createInvite({ ...empty, peopleLimit: 1 }, at(NOW), draft()))
    const later = NOW + INVITE_USE_BY_SECONDS + 1
    const full = must(createInvite(state, at(later), draft({ label: 'Bob' }))).state
    expect(renewInvite(full, at(later), value.id)).toEqual({ ok: false, reason: 'people_limit' })
  })
})
