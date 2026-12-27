import { beforeEach, describe, expect, it } from 'vitest'

import {
  ENDED_ANSWER_SECONDS,
  INVITE_USE_BY_SECONDS,
  KNOCKS_MAX,
  admittedKnocks,
  approve,
  cancelInvite,
  createInvite,
  decline,
  leave,
  nextDeadline,
  peopleCount,
  redeemPlace,
  rename,
  replaceDevice,
  revoke,
  setPaused,
  setPeopleLimit,
  setSharingEnds,
  setSpotCount,
  standingOf,
} from '../../../browser/modelShare/sharer/people'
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
