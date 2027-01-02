import { beforeEach, describe, expect, it } from 'vitest'

import {
  ENDED_ANSWER_SECONDS,
  KNOCKS_MAX,
  changePerson,
  forgetInfo,
  renewInfo,
  linkKnownTo,
  changeShare,
  createShare,
  deleteShare,
  invitedBy,
  knocksOf,
  leave,
  markSeen,
  nextDeadline,
  pauseShare,
  peopleIn,
  redeemPlace,
  removePerson,
  replaceDevice,
  restartShare,
  revoke,
  standingOf,
  withPlacesBack,
} from '../../../browser/modelShare/sharer/people'
import { INVITE_USE_BY_SECONDS, PEOPLE_LIMIT_MAX } from '../../../browser/modelShare/sharer/limits'
import type { ShareAsk } from '../../../browser/modelShare/invite/inviteBody'
import { ACCEPTED, NO_TRACE, type Slip } from '../../../browser/modelShare/bill/bill'
import { NO_SHARE_INFO } from '../../../browser/modelShare/wire'
import { readShareState } from '../../../browser/modelShare/sharer/shareState'
import type { ShareInvite, ShareState } from '../../../browser/modelShare/sharer/shareState'
import { addCost } from '../../../browser/modelShare/sharer/spending'
import { hadOn } from '../../../browser/modelShare/space/ofShare'
import { DAY, NOW, at, deviceKeyText, draft, freshState, midnightAfter, must, rename, setPaused, shared, sharedModel } from './fixtures'

let empty: ShareState
beforeEach(async () => {
  empty = await freshState()
})

/** Each computer is signed in as somebody else. */
const join = (state: ShareState, id: string, seed: number, name: string | null = `P${seed}`, now = NOW) => {
  const redeemed = redeemPlace(state, at(now), id, deviceKeyText(seed), { ...(name === null ? {} : { name }) }, `user-${seed}`)
  if (!redeemed.value.ok) throw new Error(redeemed.value.refusal)
  return { state: redeemed.state, person: redeemed.value.credential }
}
/** A state with one more share and one person in it. */
function withPerson(state: ShareState, seed = 1, patch = {}, now = NOW) {
  const made = shared(state, patch, [sharedModel()], now)
  return { ...join(made.state, made.value.id, seed, `P${seed}`, now), share: made.value }
}
const personIn = (state: ShareState, id: string) => state.credentials.find(row => row.id === id)!
const shareIn = (state: ShareState, id: string) => state.invites.find(row => row.id === id)!
const standing = (state: ShareState, id: string, now = NOW) => standingOf(state, personIn(state, id), now)
const full = { ok: false, reason: 'people_limit' }
const missing = { ok: false, reason: 'not_found' }
const crowd = (state: ShareState, id: string, count: number): ShareState =>
  Array.from({ length: count }, (_, index) => index + 1).reduce((now, seed) => join(now, id, seed).state, state)

describe('redeeming', () => {
  it('makes a credential of its own, with what the share gives each person', () => {
    const { state, share, person } = withPerson(empty, 1, { dailyAllowance: 10_000, tier: 'light' })
    expect(person).toMatchObject({
      name: 'P1', start: 10_000, tier: 'light', status: 'active', joinedAt: NOW, deviceKey: deviceKeyText(1), share: share.id,
    })
    expect(person.knock).not.toBe(share.knock)
    expect(state.credentials).toHaveLength(1)
    expect(state.invites[0]!.used).toBe(1)
  })

  it('gives each place to one person and then says none are left', () => {
    const made = shared(empty, { places: 2 })
    let { state } = made
    for (const seed of [1, 2]) state = join(state, made.value.id, seed).state
    expect(state.credentials.map(({ name }) => name)).toEqual(['P1', 'P2'])
    const late = redeemPlace(state, at(NOW), made.value.id, deviceKeyText(3), { name: 'P3' })
    expect(late.value).toEqual({ ok: false, refusal: 'no_places_left' })
    expect(late.state).toBe(state)
  })

  it('gives the same computer its own credential back, also when no place is left or the share is paused', () => {
    const { state, share, person } = withPerson(empty)
    for (const from of [state, must(pauseShare(state, share.id, true)).state]) {
      const again = redeemPlace(from, at(NOW + 5), share.id, deviceKeyText(1), {})
      expect(again.state).toBe(from)
      expect(again.value).toEqual({ ok: true, credential: person })
    }
  })

  it('takes the title for a name only when the share is for one person', () => {
    const one = shared(empty, { label: 'Dana' })
    expect(join(one.state, one.value.id, 1, null).person.name).toBe('Dana')
    const two = shared(empty, { places: 2 })
    const result = redeemPlace(two.state, at(NOW), two.value.id, deviceKeyText(1), {})
    expect(result.value).toEqual({ ok: false, refusal: 'name_needed' })
    expect(result.state).toBe(two.state)
  })

  it('lets everyone in at once, and shows them as new', () => {
    const { state, person } = withPerson(empty, 1, { places: 2 })
    expect(standing(state, person.id)).toBe('usable')
    expect(person.isNew).toBe(true)
  })

  it('does not let a stopped computer back by the link it knew, or give its place back', () => {
    const { state, share, person } = withPerson(empty, 1, { places: 1 })
    const stopped = must(revoke(state, at(NOW), person.id)).state
    const again = redeemPlace(stopped, at(NOW), share.id, deviceKeyText(1), { name: 'P1' })
    expect(again.value).toEqual({ ok: false, refusal: 'revoked' })
    expect(stopped.invites[0]!.used).toBe(1)
  })

  it('gives who left their place back by the same link, with their bill and what the sharer set for them', () => {
    const { state, share, person } = withPerson(empty, 1, { places: 2 })
    const set = must(changePerson(state, at(NOW), person.id, { paused: true, allowance: 5_000 })).state
    const ledger = { created: NOW * 1000, signed: null, lines: [] }
    const owing = { ...set, credentials: set.credentials.map(row => ({ ...row, ledger, isNew: false })) }
    const left = leave(owing, NOW + 1, person.id)
    expect(personIn(left, person.id)).toMatchObject({ status: 'left', endedAt: NOW + 1 })
    const back = redeemPlace(left, at(NOW + 9), share.id, deviceKeyText(1), { name: 'Mia' })
    expect(back.value).toMatchObject({ ok: true, credential: { id: person.id } })
    expect(personIn(back.state, person.id)).toMatchObject({
      status: 'active', endedAt: 0, ownName: 'Mia', name: person.name, ledger, paused: true, ownStart: 5_000, isNew: true, redeemedAt: NOW + 9,
    })
    expect(personIn(back.state, person.id).knock).not.toBe(person.knock)
    expect(shareIn(back.state, share.id).used).toBe(1)
  })

  it('lets nobody back who left and was stopped or taken off the list since, or who has another key', () => {
    const { state, share, person } = withPerson(empty, 1, { places: 1 })
    const left = leave(state, NOW, person.id)
    const taken = must(removePerson(left, at(NOW), person.id)).state
    // The link they know is none any more.
    expect(shareIn(taken, share.id).knock).not.toBe(share.knock)
    expect(shareIn(taken, share.id).redeemCode).not.toBe(share.redeemCode)
    expect(redeemPlace(left, at(NOW), share.id, deviceKeyText(2), {}).value).toEqual({ ok: false, refusal: 'no_places_left' })
  })

  it('changes the link when who left is taken off the list, since they know it, also of a full share', () => {
    const open = withPerson(empty, 1, { places: 2 })
    const gone = must(removePerson(leave(open.state, NOW, open.person.id), at(NOW), open.person.id)).state
    expect(shareIn(gone, open.share.id).redeemCode).not.toBe(open.share.redeemCode)
    expect(shareIn(gone, open.share.id).knock).not.toBe(open.share.knock)

    const full = withPerson(empty, 1, { places: 1 })
    const removed = must(removePerson(leave(full.state, NOW, full.person.id), at(NOW), full.person.id)).state
    expect(shareIn(removed, full.share.id).redeemCode).not.toBe(full.share.redeemCode)
    expect(shareIn(removed, full.share.id).knock).not.toBe(full.share.knock)
  })

  it('lets who was taken off the list join again by a link made since, at a place of its own', () => {
    for (const before of [(state: ShareState) => state, (state: ShareState, id: string) => leave(state, NOW, id)]) {
      const { state, share, person } = withPerson(empty, 1, { places: 3 })
      const removed = must(removePerson(before(state, person.id), at(NOW), person.id)).state
      const again = redeemPlace(removed, at(NOW), share.id, deviceKeyText(1), { name: 'Mia' })
      expect(again.value).toMatchObject({ ok: true, credential: { status: 'active', hidden: false, ledger: null } })
      const id = again.value.ok ? again.value.credential.id : ''
      expect(id).not.toBe(person.id)
      expect(personIn(again.state, person.id)).toMatchObject({ hidden: true })
      expect(redeemPlace(again.state, at(NOW), share.id, deviceKeyText(1), { name: 'Mia' }).value).toMatchObject({ ok: true, credential: { id } })
    }
  })

  it('does not let who left back into a paused share', () => {
    const { state, share, person } = withPerson(empty)
    const paused = must(pauseShare(leave(state, NOW, person.id), share.id, true)).state
    expect(redeemPlace(paused, at(NOW), share.id, deviceKeyText(1), {}).value).toEqual({ ok: false, refusal: 'paused' })
  })

  it('refuses an unknown, a deleted and a lapsed one the same way', () => {
    const made = shared(empty)
    const key = deviceKeyText(1)
    const invalid = { ok: false, refusal: 'invite_invalid' }
    expect(redeemPlace(empty, at(NOW), made.value.id, key, {}).value).toEqual(invalid)
    const deleted = must(deleteShare(made.state, NOW, made.value.id)).state
    expect(redeemPlace(deleted, at(NOW), made.value.id, key, {}).value).toEqual(invalid)
    const last = NOW + INVITE_USE_BY_SECONDS
    expect(redeemPlace(made.state, at(last + 1), made.value.id, key, {}).value).toEqual(invalid)
    expect(redeemPlace(made.state, at(last), made.value.id, key, {}).value.ok).toBe(true)
  })

  it('says that a paused share is paused, and takes no place', () => {
    const made = shared(empty)
    const paused = must(pauseShare(made.state, made.value.id, true)).state
    const request = { name: 'Mia' }
    const refused = redeemPlace(paused, at(NOW), made.value.id, deviceKeyText(1), request)
    expect(refused).toEqual({ state: paused, value: { ok: false, refusal: 'paused' } })
    const again = must(pauseShare(paused, made.value.id, false)).state
    expect(redeemPlace(again, at(NOW), made.value.id, deviceKeyText(1), request).value.ok).toBe(true)
  })
})

describe('making a share', () => {
  it.each([
    [{ label: '' }], [{ label: 'x'.repeat(41) }], [{ label: 'a\u202eb' }], [{ places: 0 }], [{ places: 9 }], [{ places: 1.5 }],
    [{ dailyAllowance: -1 }], [{ dailyAllowance: 0.5 }], [{ sharingEnds: NOW }], [{ sharingEnds: Number.NaN }],
    [{ totalLimit: -1 }], [{ totalLimit: 1.5 }], [{ spotCount: 0 }], [{ spotCount: 9 }],
  ])('refuses %j', patch => {
    expect(createShare(empty, at(NOW), draft(patch), [sharedModel()])).toEqual({ ok: false, reason: 'bad_value' })
  })

  it('keeps its own models and limits, not paused and with nothing spent', () => {
    const [one, two] = [sharedModel(), sharedModel({ modelId: 'acme-small' })]
    const first = shared(empty, { totalLimit: 7, spotCount: 2 }, [one])
    const second = shared(first.state, { effortCapped: false }, [two])
    // Each person's balance begins anew every day, is served down to nothing, and only the sharer adds to it.
    const balance = { period: 'day', floor: 0, adders: 'creator' }
    // One shares, those invited learn nothing of each other, and the link lets them in.
    const space = {
      version: 1, epoch: 1, ledgerPeriod: 1, name: '', whoShares: 'creator', rosterSeenBy: 'sharers', ledgerSeenBy: 'pair', forwarding: 'none',
      join: 'linkSecret', approval: false,
    }
    expect(second.state.invites.map(({ rules }) => rules)).toEqual([
      { models: [one], asks: [], effortCapped: true, windowLimit: 400_000, totalLimit: 7, spotCount: 2, balance, space, paused: false, spent: 0, since: 0 },
      { models: [two], asks: [], effortCapped: false, windowLimit: 400_000, totalLimit: 500_000, spotCount: 8, balance, space, paused: false, spent: 0, since: 0 },
    ])
  })

  it('has a link that is not open for longer than the sharing', () => {
    expect(shared(empty, { sharingEnds: NOW + DAY }).value.useBy).toBe(NOW + DAY)
  })
})

describe('the limits on shares and people', () => {
  it('allows three shares, and another once one was deleted', () => {
    let state = empty
    for (const label of ['One', 'Two', 'Three']) state = shared(state, { label, places: PEOPLE_LIMIT_MAX }).state
    const fourth = (from: ShareState) => createShare(from, at(NOW), draft(), [sharedModel()])
    expect(fourth(state)).toEqual({ ok: false, reason: 'share_limit' })
    expect(fourth(must(pauseShare(state, state.invites[0]!.id, true)).state)).toEqual({ ok: false, reason: 'share_limit' })
    expect(fourth(must(deleteShare(state, NOW, state.invites[0]!.id)).state).ok).toBe(true)
  })

  it('does not count an invite for another computer as a share', () => {
    const { state, person } = withPerson(shared(empty).state)
    const again = must(replaceDevice(state, at(NOW), person.id)).state
    expect(createShare(again, at(NOW), draft(), [sharedModel()]).ok).toBe(true)
  })

  it('counts the people of a share and its free places, whatever the date, and those of no other', () => {
    const { state, share } = withPerson(shared(empty, { places: 8 }).state, 1, { places: 3, sharingEnds: NOW + DAY })
    expect(peopleIn(state, share.id, NOW)).toBe(3)
    expect(peopleIn(state, share.id, NOW + 30 * DAY)).toBe(3)
    expect(peopleIn(must(pauseShare(state, share.id, true)).state, share.id, NOW)).toBe(3)
    expect(peopleIn(must(deleteShare(state, NOW, share.id)).state, share.id, NOW)).toBe(0)
  })

  it('counts paused people, and not those who ended', () => {
    const { state, share, person } = withPerson(empty, 1, { places: 2 })
    const count = (next: ShareState) => peopleIn(next, share.id, NOW)
    expect(count(must(setPaused(state, person.id, true)).state)).toBe(2)
    expect(count(must(revoke(state, at(NOW), person.id)).state)).toBe(1)
    expect(count(leave(state, NOW, person.id))).toBe(1)
  })

  it('lets someone in a full share get another computer, and someone stopped back only while there is room', () => {
    const { state, value } = shared(empty, { places: PEOPLE_LIMIT_MAX })
    const all = crowd(state, value.id, PEOPLE_LIMIT_MAX)
    const [first, second] = [all.credentials[0]!, all.credentials[1]!]
    expect(replaceDevice(all, at(NOW), first.id).ok).toBe(true)
    const stopped = must(revoke(all, at(NOW), first.id)).state
    expect(peopleIn(stopped, value.id, NOW)).toBe(PEOPLE_LIMIT_MAX - 1)
    const back = must(replaceDevice(stopped, at(NOW), first.id)).state
    expect(peopleIn(back, value.id, NOW)).toBe(PEOPLE_LIMIT_MAX)
    const wider = must(changeShare(stopped, at(NOW), value.id, { places: PEOPLE_LIMIT_MAX + 1 })).state
    expect(replaceDevice(wider, at(NOW), first.id)).toEqual(full)
    expect(replaceDevice(wider, at(NOW), second.id).ok).toBe(true)
    expect(changeShare(wider, at(NOW), value.id, { places: PEOPLE_LIMIT_MAX + 2 })).toEqual(full)
  })
})

describe('changing a share', () => {
  it('holds at once for those who joined and for the next computer of one of them', () => {
    const { state, share, person } = withPerson(empty)
    const invited = must(replaceDevice(state, at(NOW), person.id))
    const edit = { tier: 'custom' as const, dailyAllowance: 12_345, sharingEnds: NOW + DAY }
    const kept = { tier: edit.tier, start: edit.dailyAllowance, sharingEnds: edit.sharingEnds }
    const changed = must(changeShare(invited.state, at(NOW), share.id, edit)).state
    expect(personIn(changed, person.id)).toMatchObject(kept)
    expect(shareIn(changed, invited.value.id)).toMatchObject({ ...kept, useBy: NOW + DAY })
    expect(join(changed, invited.value.id, 2).person).toMatchObject({ id: person.id, ...kept })
  })

  it('changes its title, models and limits, and nothing else', () => {
    const { state, share } = withPerson(empty, 1, { places: 2 })
    const other = withPerson(state, 2)
    const paused = must(pauseShare(other.state, share.id, true)).state
    const models = [sharedModel({ modelId: 'acme-small' })]
    const changed = must(changeShare(paused, at(NOW + 9), share.id, { label: 'Team', models, totalLimit: 9, spotCount: 1, effortCapped: false })).state
    const before = shareIn(paused, share.id)
    expect(shareIn(changed, share.id)).toEqual({
      ...before, label: 'Team', rules: { ...before.rules, models, totalLimit: 9, spotCount: 1, effortCapped: false },
    })
    expect(shareIn(changed, other.share.id)).toEqual(other.state.invites[1])
    expect(changed.credentials).toEqual(paused.credentials)
  })

  it('makes room for more people under the same link, and never for fewer than joined', () => {
    const { state, share } = withPerson(empty)
    const wider = must(changeShare(state, at(NOW), share.id, { places: 2 })).state
    expect(shareIn(wider, share.id)).toMatchObject({ places: 2, used: 1, redeemCode: share.redeemCode, knock: share.knock })
    const two = join(wider, share.id, 2).state
    expect(changeShare(two, at(NOW), share.id, { places: 1 })).toEqual({ ok: false, reason: 'bad_value' })
    expect(changeShare(two, at(NOW), share.id, { places: PEOPLE_LIMIT_MAX + 1 })).toEqual(full)
  })

  it('gives a new link with more places once someone was revoked who has the one of a full share', () => {
    const { state, share, person } = withPerson(empty)
    const without = must(revoke(state, at(NOW), person.id)).state
    const { redeemCode } = shareIn(without, share.id)
    expect(shareIn(must(changeShare(without, at(NOW), share.id, { label: 'Team' })).state, share.id).redeemCode).toBe(redeemCode)
    const wider = shareIn(must(changeShare(without, at(NOW + DAY), share.id, { places: 2 })).state, share.id)
    expect(wider.redeemCode).not.toBe(share.redeemCode)
    expect(wider.knock).not.toBe(share.knock)
    expect(wider.useBy).toBe(NOW + DAY + INVITE_USE_BY_SECONDS)
  })

  it('moves the last day of its link with its end date', () => {
    const { state, value } = shared(empty)
    const shorter = must(changeShare(state, at(NOW), value.id, { sharingEnds: NOW + DAY })).state
    expect(shorter.invites[0]).toMatchObject({ sharingEnds: NOW + DAY, useBy: NOW + DAY })
    expect(must(changeShare(shorter, at(NOW), value.id, { sharingEnds: 0 })).state.invites[0]!.useBy).toBe(NOW + INVITE_USE_BY_SECONDS)
  })

  it('brings those back whose time was over, and nobody who was stopped', () => {
    const first = withPerson(empty, 1, { places: 2, sharingEnds: NOW + DAY })
    const second = join(first.state, first.share.id, 2)
    const stopped = must(revoke(second.state, at(NOW), second.person.id)).state
    const later = NOW + 2 * DAY
    expect(standing(stopped, first.person.id, later)).toBe('expired')
    // Anything else about it can be changed without a new date.
    expect(changeShare(stopped, at(later), first.share.id, { label: 'Team' }).ok).toBe(true)
    const longer = must(changeShare(stopped, at(later), first.share.id, { sharingEnds: later + DAY })).state
    expect([first, second].map(({ person }) => standing(longer, person.id, later))).toEqual(['usable', 'revoked'])
  })

  it.each([
    [{ label: '' }], [{ places: 0 }], [{ dailyAllowance: -1 }], [{ totalLimit: 0.5 }], [{ spotCount: 9 }], [{ windowLimit: 123 }], [{ sharingEnds: NOW - 1 }],
  ])('refuses %j whole', patch => {
    const { state, value } = shared(empty)
    expect(changeShare(state, at(NOW), value.id, { effortCapped: false, ...patch })).toEqual({ ok: false, reason: 'bad_value' })
  })
})

describe('pausing and deleting a share', () => {
  it('stops everyone in it and nobody else, and gives all of it back', () => {
    const one = withPerson(empty, 1, { places: 2 })
    const two = withPerson(one.state, 2)
    const paused = must(pauseShare(two.state, one.share.id, true)).state
    expect([one, two].map(({ person }) => standing(paused, person.id))).toEqual(['paused', 'usable'])
    expect(must(pauseShare(paused, one.share.id, true)).state).toBe(paused)
    expect(must(pauseShare(paused, one.share.id, false)).state).toEqual(two.state)
  })

  it('does not undo a pause of one person', () => {
    const { state, share, person } = withPerson(empty)
    const both = must(pauseShare(must(setPaused(state, person.id, true)).state, share.id, true)).state
    expect(standing(must(pauseShare(both, share.id, false)).state, person.id)).toBe('paused')
  })

  it('deletes it for good, with everyone in it', () => {
    const one = withPerson(empty, 1, { places: 2 })
    const two = withPerson(one.state, 2)
    const deleted = must(deleteShare(two.state, NOW, one.share.id)).state
    expect(personIn(deleted, one.person.id)).toMatchObject({ status: 'revoked', endedAt: NOW, hidden: true })
    expect(standing(deleted, two.person.id)).toBe('usable')
    const { id } = one.share
    for (const result of [
      deleteShare(deleted, NOW, id), pauseShare(deleted, id, false), restartShare(deleted, NOW, id), changeShare(deleted, at(NOW), id, {}),
      invitedBy(deleted, at(NOW), id), replaceDevice(deleted, at(NOW), one.person.id),
    ]) expect(result).toEqual(missing)
  })

  it('counts its total from nothing again', () => {
    const { state, share, person } = withPerson(empty)
    const spent = addCost(state, NOW * 1000, `invite:${person.id}`, 500)
    expect(shareIn(spent, share.id).rules).toMatchObject({ spent: 500, since: NOW })
    expect(shareIn(must(restartShare(spent, NOW + 5, share.id)).state, share.id).rules).toMatchObject({ spent: 0, since: NOW + 5 })
  })
})

describe('the link of a share', () => {
  it('stays the same while it is open, and is a new one once it had lapsed', () => {
    const { state, value } = shared(empty, { places: 2 })
    expect(must(invitedBy(state, at(NOW + DAY), value.id))).toEqual({ ok: true, state, value })
    const { state: joined, person } = join(state, value.id, 1)
    const later = NOW + INVITE_USE_BY_SECONDS + 1
    const again = must(invitedBy(joined, at(later), value.id))
    expect(again.value).toMatchObject({ id: value.id, used: 1, useBy: later + INVITE_USE_BY_SECONDS })
    expect(again.value.redeemCode).not.toBe(value.redeemCode)
    expect(standing(again.state, person.id, later)).toBe('usable')
    expect(join(again.state, value.id, 2, 'P2', later).person.share).toBe(value.id)
  })

  it('is given with every place taken too, and a new one once it had lapsed', () => {
    const { state, share, person } = withPerson(empty)
    expect(must(invitedBy(state, at(NOW), share.id)).value).toMatchObject({ id: share.id, used: 1, redeemCode: share.redeemCode })
    const later = NOW + INVITE_USE_BY_SECONDS + 1
    const again = must(invitedBy(state, at(later), share.id))
    expect(again.value.redeemCode).not.toBe(share.redeemCode)
    expect(standing(again.state, person.id, later)).toBe('usable')
    expect(peopleIn(again.state, share.id, later)).toBe(1)
  })

  it('is not given once sharing ended', () => {
    const ended = shared(empty, { sharingEnds: NOW + DAY })
    expect(invitedBy(ended.state, at(NOW + DAY + 1), ended.value.id)).toEqual({ ok: false, reason: 'wrong_state' })
  })
})

describe('another computer for the same person', () => {
  it('ends the old device at once and keeps the person', () => {
    const { state, person } = withPerson(empty)
    const replaced = must(replaceDevice(must(rename(state, person.id, 'Ada L')).state, at(NOW), person.id))
    expect(personIn(replaced.state, person.id)).toMatchObject({ deviceKey: null, knock: null, name: 'Ada L' })
    const back = join(replaced.state, replaced.value.id, 2, null, NOW + 9)
    expect(back.person).toMatchObject({ id: person.id, name: 'Ada L', deviceKey: deviceKeyText(2), joinedAt: NOW, redeemedAt: NOW + 9, share: person.share })
    expect(back.state.credentials).toHaveLength(1)
    expect(peopleIn(back.state, person.share, NOW)).toBe(1)
  })

  it('begins a new bill and keeps what the old computer signed', () => {
    const { state, person } = withPerson(empty)
    const signed: Slip = { created: NOW, seq: 2, state: ACCEPTED, reason: 0, firstMs: 0, tookMs: 0, trace: NO_TRACE, line: 'L', at: NOW, consumer: deviceKeyText(1), sharer: 'S', place: person.id, space: person.share, signature: 'x' }
    const used = { ...state, credentials: state.credentials.map(row => ({ ...row, ledger: { created: NOW, signed, lines: [] } })) }
    const replaced = must(replaceDevice(used, at(NOW), person.id)).state
    expect(personIn(replaced, person.id)).toMatchObject({ ledger: null, billLost: false, closedBills: [signed] })
  })

  it('brings a revoked person back', () => {
    const { state, person } = withPerson(empty)
    const again = must(replaceDevice(must(revoke(state, at(NOW), person.id)).state, at(NOW), person.id))
    expect(peopleIn(again.state, person.share, NOW)).toBe(1)
    expect(join(again.state, again.value.id, 2).person).toMatchObject({ status: 'active', endedAt: 0 })
  })

  it('lets someone who was stopped go on, but not when they are stopped after it was made', () => {
    const { state, person } = withPerson(empty)
    const stopped = must(changePerson(state, at(NOW), person.id, { paused: true })).state
    const again = must(replaceDevice(stopped, at(NOW), person.id))
    expect(join(again.state, again.value.id, 2).person.paused).toBe(false)
    const once = must(changePerson(again.state, at(NOW), person.id, { paused: true })).state
    expect(join(once, again.value.id, 2).person.paused).toBe(true)
  })

  it('leaves one such invite open at a time, and none once the person is revoked', () => {
    const { state, person } = withPerson(empty)
    const first = must(replaceDevice(state, at(NOW), person.id))
    const second = must(replaceDevice(first.state, at(NOW), person.id))
    const open = (from: ShareState): ShareInvite[] => from.invites.filter(row => row.forCredential && !row.cancelled)
    expect(open(second.state).map(row => row.id)).toEqual([second.value.id])
    expect(open(must(revoke(second.state, at(NOW), person.id)).state)).toEqual([])
  })

  it('waits while the share is paused, and needs one that has not ended', () => {
    const { state, share, person } = withPerson(empty, 1, { sharingEnds: NOW + DAY })
    const moved = must(replaceDevice(must(pauseShare(state, share.id, true)).state, at(NOW), person.id))
    expect(redeemPlace(moved.state, at(NOW), moved.value.id, deviceKeyText(2), {}).value).toEqual({ ok: false, refusal: 'paused' })
    expect(replaceDevice(state, at(NOW + DAY + 1), person.id)).toEqual({ ok: false, reason: 'wrong_state' })
  })
})

describe('pausing and ending one person', () => {
  it('undoes a pause and never a revoke', () => {
    const { state, person } = withPerson(empty)
    const paused = must(setPaused(state, person.id, true)).state
    expect(standing(paused, person.id)).toBe('paused')
    expect(standing(must(setPaused(paused, person.id, false)).state, person.id)).toBe('usable')
    const revoked = must(revoke(paused, at(NOW), person.id)).state
    expect(setPaused(revoked, person.id, false)).toEqual({ ok: false, reason: 'wrong_state' })
  })

  it('replaces the link they know at once when they are revoked and it still lets people in', () => {
    const { state, share, person } = withPerson(empty, 1, { places: 2 })
    const without = must(revoke(state, at(NOW + 9), person.id)).state
    const link = shareIn(without, share.id)
    expect(link.redeemCode).not.toBe(share.redeemCode)
    expect(link.knock).not.toBe(share.knock)
    // It is the same invite otherwise, open for no longer.
    expect(link).toMatchObject({ createdAt: share.createdAt, useBy: share.useBy, used: 1, places: 2 })
  })

  it('replaces it too when they are stopped, but not again, nor when they go on', () => {
    const { state, share, person } = withPerson(empty, 1, { places: 2 })
    const stop = (from: ShareState, paused: boolean) => must(changePerson(from, at(NOW), person.id, { paused })).state
    const stopped = stop(state, true)
    const link = shareIn(stopped, share.id)
    expect([link.redeemCode, link.knock]).not.toContain(share.redeemCode)
    expect([link.redeemCode, link.knock]).not.toContain(share.knock)
    for (const later of [stop(stopped, true), stop(stopped, false)]) expect(shareIn(later, share.id)).toEqual(link)
    expect(shareIn(must(changePerson(state, at(NOW), person.id, { allowance: 5 })).state, share.id)).toEqual(shareIn(state, share.id))
  })

  it('gives a new link with more places while someone is stopped who came by the old one', () => {
    const { state, share, person } = withPerson(empty)
    const stopped = must(changePerson(state, at(NOW), person.id, { paused: true })).state
    expect(shareIn(stopped, share.id).redeemCode).toBe(share.redeemCode)
    const more = must(changeShare(stopped, at(NOW), share.id, { places: 3 })).state
    expect(shareIn(more, share.id).redeemCode).not.toBe(share.redeemCode)
  })

  it('keeps the link with more places once it is not the one that someone who was stopped knows', () => {
    const { state, share, person } = withPerson(empty, 1, { places: 2 })
    const wider = (from: ShareState) => shareIn(must(changeShare(from, at(NOW), share.id, { places: 3 })).state, share.id)
    for (const without of [
      must(changePerson(state, at(NOW), person.id, { paused: true })).state,
      must(revoke(state, at(NOW), person.id)).state,
      must(removePerson(state, at(NOW), person.id)).state,
    ]) {
      expect(linkKnownTo(without, shareIn(without, share.id))).toBeNull()
      expect(wider(without)).toMatchObject({ knock: shareIn(without, share.id).knock, redeemCode: shareIn(without, share.id).redeemCode })
    }
  })

  it('gives a new link with more places when someone who was stopped was in the share while it was made', () => {
    const { state, share, person: ann } = withPerson(empty, 1, { places: 2 })
    const two = join(state, share.id, 2)
    // The link changes for the other one, and Ann may be told the new one as well as anybody.
    const bob = two.state.credentials.find(({ id }) => id !== ann.id)!
    const wider = must(changeShare(two.state, at(NOW), share.id, { places: 3 })).state
    const relinked = must(revoke(wider, at(NOW + 1), bob.id)).state
    expect(linkKnownTo(relinked, shareIn(relinked, share.id))).toBeNull()
    // Full, so that stopping her changes no link.
    const filled = join(relinked, share.id, 3).state
    for (const stop of [must(revoke(filled, at(NOW + 2), ann.id)).state, must(changePerson(filled, at(NOW + 2), ann.id, { paused: true })).state]) {
      const stopped = readShareState(JSON.parse(JSON.stringify(stop)))!
      const { redeemCode } = shareIn(stopped, share.id)
      expect(linkKnownTo(stopped, shareIn(stopped, share.id))?.id).toBe(ann.id)
      const wider = must(changeShare(stopped, at(NOW + 3), share.id, { places: 4 })).state
      expect(shareIn(wider, share.id).redeemCode).not.toBe(redeemCode)
      expect(linkKnownTo(wider, shareIn(wider, share.id))).toBeNull()
    }
  })

  it('gives a new link with more places when someone who has another computer since was stopped', () => {
    const { state, share, person } = withPerson(empty)
    const replaced = must(replaceDevice(state, at(NOW), person.id))
    const moved = join(replaced.state, replaced.value.id, 2)
    // The old one knows the link.
    expect(linkKnownTo(moved.state, share)?.id).toBe(person.id)
    expect(shareIn(must(changeShare(moved.state, at(NOW), share.id, { places: 2 })).state, share.id).knock).not.toBe(share.knock)
    const stopped = must(revoke(moved.state, at(NOW), person.id)).state
    expect(linkKnownTo(stopped, share)?.id).toBe(person.id)
    const wider = shareIn(must(changeShare(stopped, at(NOW), share.id, { places: 2 })).state, share.id)
    expect([wider.knock, wider.redeemCode]).not.toContain(share.redeemCode)
    expect([wider.knock, wider.redeemCode]).not.toContain(share.knock)
  })

  it('replaces a link that has lapsed too, which a later end date would open again', () => {
    const ends = NOW + 2 * DAY
    const { state, share, person } = withPerson(empty, 1, { places: 2, sharingEnds: ends })
    const later = ends + DAY
    const without = must(revoke(state, at(later), person.id)).state
    const longer = shareIn(must(changeShare(without, at(later), share.id, { sharingEnds: later + 30 * DAY })).state, share.id)
    expect(longer.useBy).toBeGreaterThan(later)
    expect([longer.knock, longer.redeemCode]).not.toContain(share.knock)
    expect([longer.knock, longer.redeemCode]).not.toContain(share.redeemCode)
  })

  it('leaves the link alone when every place of it is taken', () => {
    const { state, share, person } = withPerson(empty)
    expect(shareIn(must(revoke(state, at(NOW), person.id)).state, share.id).redeemCode).toBe(share.redeemCode)
  })

  it('answers "not found" for a person or share there is none of', () => {
    for (const result of [
      revoke(empty, at(NOW), 'x'), removePerson(empty, at(NOW), 'x'), changePerson(empty, at(NOW), 'x', {}), setPaused(empty, 'x', true),
      rename(empty, 'x', 'A'), replaceDevice(empty, at(NOW), 'x'), changeShare(empty, at(NOW), 'x', {}), pauseShare(empty, 'x', true),
      restartShare(empty, NOW, 'x'), deleteShare(empty, NOW, 'x'), invitedBy(empty, at(NOW), 'x'),
    ]) expect(result).toEqual(missing)
  })

  it('does not take the invite for someone\u2019s next computer for a share', () => {
    const { state, person } = withPerson(empty)
    const moved = must(replaceDevice(state, at(NOW), person.id))
    for (const result of [
      changeShare(moved.state, at(NOW), moved.value.id, {}), pauseShare(moved.state, moved.value.id, true), deleteShare(moved.state, NOW, moved.value.id),
    ]) expect(result).toEqual(missing)
  })
})

describe('knock values', () => {
  it('admits a revoked person for a day more, and one who left not at all', () => {
    const { state, person, share } = withPerson(empty)
    expect(knocksOf(state, NOW)).toEqual({ admit: [person.knock, share.knock], paused: [] })
    const later = NOW + INVITE_USE_BY_SECONDS + 1
    const revoked = must(revoke(state, at(later), person.id)).state
    expect(knocksOf(revoked, later + ENDED_ANSWER_SECONDS)).toEqual({ admit: [person.knock], paused: [] })
    expect(knocksOf(revoked, later + ENDED_ANSWER_SECONDS + 1)).toEqual({ admit: [], paused: [] })
    expect(knocksOf(leave(state, later, person.id), later)).toEqual({ admit: [], paused: [] })
  })

  it('admits an invite until its use-by time, places left or not', () => {
    const { state, share } = withPerson(empty)
    expect(knocksOf(state, NOW + INVITE_USE_BY_SECONDS).admit).toContain(share.knock)
    expect(knocksOf(state, NOW + INVITE_USE_BY_SECONDS + 1).admit).not.toContain(share.knock)
  })

  it('names those of a paused share as paused, its link too, but not someone who was stopped', () => {
    const one = withPerson(empty, 1, { places: 3 })
    const gone = join(one.state, one.share.id, 2)
    const other = withPerson(must(revoke(gone.state, at(NOW), gone.person.id)).state, 3)
    const paused = must(pauseShare(other.state, one.share.id, true)).state
    const knocks = knocksOf(paused, NOW)
    expect(new Set(knocks.paused)).toEqual(new Set([one.person.knock, shareIn(paused, one.share.id).knock]))
    expect(new Set(knocks.admit)).toEqual(new Set([gone.person.knock, other.person.knock, other.share.knock]))
  })

  it('names one paused person, and their next computer\u2019s invite only when the share is paused', () => {
    const { state, person, share } = withPerson(empty)
    expect(knocksOf(must(setPaused(state, person.id, true)).state, NOW)).toEqual({ admit: [share.knock], paused: [person.knock] })
    const moved = must(replaceDevice(state, at(NOW), person.id))
    expect(knocksOf(moved.state, NOW).admit).toContain(moved.value.knock)
    expect(knocksOf(must(pauseShare(moved.state, share.id, true)).state, NOW)).toEqual({ admit: [], paused: [share.knock, moved.value.knock] })
  })

  it('names nothing of a deleted share as paused', () => {
    const { state, share, person } = withPerson(empty)
    const deleted = must(deleteShare(must(pauseShare(state, share.id, true)).state, NOW, share.id)).state
    expect(knocksOf(deleted, NOW)).toEqual({ admit: [person.knock], paused: [] })
  })

  it('stays within what the relay takes and keeps those who can use the models', () => {
    const { state, person } = withPerson(empty)
    const expired = Array.from({ length: 80 }, (_, index) => ({ ...person, id: `old${index}`, knock: `old${index}`, sharingEnds: NOW - 1 }))
    const { admit } = knocksOf({ ...state, credentials: [...expired, person] }, NOW)
    expect(admit).toHaveLength(KNOCKS_MAX)
    expect(admit[0]).toBe(person.knock)
  })
})

describe('the next deadline', () => {
  it('is the first moment something changes by itself', () => {
    expect(nextDeadline(empty, NOW)).toBeNull()
    const { state, share } = withPerson(empty, 1, { sharingEnds: NOW + DAY })
    expect(nextDeadline(state, NOW)).toBe(NOW + DAY + 1)
    expect(nextDeadline(state, NOW + DAY + 1)).toBeNull()
    const deleted = must(deleteShare(state, NOW + 5, share.id)).state
    expect(nextDeadline(deleted, NOW + 5)).toBe(NOW + 5 + ENDED_ANSWER_SECONDS + 1)
  })
})

describe('what the list keeps of a person', () => {
  const team = (patch = {}) => shared(empty, { places: 3, label: 'Team', ...patch })

  it('is who typed the name, whether they are new, and when they came', () => {
    const made = team()
    const { state, person } = join(made.state, made.value.id, 1, 'Mia')
    expect(person).toMatchObject({ nameTyped: true, isNew: true, share: made.value.id, redeemedAt: NOW, lastUsedAt: 0 })
    expect(personIn(markSeen(state), person.id).isNew).toBe(false)
    expect(personIn(must(rename(state, person.id, 'Mia R')).state, person.id)).toMatchObject({ name: 'Mia R', nameTyped: false })
    const single = shared(empty, { label: 'Dana' })
    expect(join(single.state, single.value.id, 1, null).person.nameTyped).toBe(false)
  })

  it('is what they call themselves and their computer, also under a name the sharer gave', () => {
    const system = { os: 'Windows 11 Pro 10.0.26200', arch: 'x86_64' }
    const made = shared(empty, { asks: ['system'] })
    const { state, value } = redeemPlace(made.state, at(NOW), made.value.id, deviceKeyText(1), { name: 'dana77', system })
    if (!value.ok) throw new Error(value.refusal)
    const named = must(rename(state, value.credential.id, 'Dana')).state
    expect(personIn(named, value.credential.id)).toMatchObject({ name: 'Dana', ownName: 'dana77', info: { system } })
    const moved = must(replaceDevice(named, at(NOW), value.credential.id))
    // The computer is another one; the person is the same.
    const other = { os: 'Ubuntu 26.04' }
    const again = redeemPlace(moved.state, at(NOW), moved.value.id, deviceKeyText(2), { system: other })
    expect(personIn(again.state, value.credential.id)).toMatchObject({ name: 'Dana', ownName: 'dana77', info: { system: other } })
  })

  describe('what a share asks for', () => {
    const device = { code: 'A'.repeat(43), source: 'tpm' as const }
    const all = { system: { os: 'Ubuntu 26.04' }, device, country: 'NZ', ip: '203.0.113.7' }
    const redeem = (state: ShareState, invite: string, given: object, key = 1) =>
      redeemPlace(state, at(NOW), invite, deviceKeyText(key), { name: 'Mia', ...given })
    const joined = (asks: readonly ShareAsk[]) => {
      const made = shared(empty, { places: 3, asks })
      const { state, value } = redeem(made.state, made.value.id, all)
      if (!value.ok) throw new Error(value.refusal)
      return { state, share: made.value.id, id: value.credential.id }
    }

    it('is all that is kept, and nobody joins without it', () => {
      const { state, share, id } = joined(['country', 'ip'])
      expect(personIn(state, id).info).toEqual({ system: null, device: null, country: 'NZ', ip: '203.0.113.7' })
      const { ip: _ip, ...partial } = all
      const turnedAway = redeem(state, share, partial, 2)
      expect(turnedAway.value).toEqual({ ok: false, refusal: 'info_needed' })
      expect(turnedAway.state).toBe(state)
      // Whoever holds a place gets the same answer again without it.
      expect(redeem(state, share, {}).value).toMatchObject({ ok: true })
      expect(joined([]).state.credentials[0]!.info).toEqual(NO_SHARE_INFO)
    })

    it('is deleted when the person asks, leaves or is taken off the list', () => {
      const { state, share, id } = joined(['device'])
      const kept = (after: ShareState) => personIn(after, id).info.device
      expect(kept(state)).toEqual(device)
      expect(personIn(forgetInfo(state, id), id)).toMatchObject({ info: NO_SHARE_INFO, infoTakenBack: true, status: 'active' })
      expect(kept(leave(state, NOW, id))).toBeNull()
      const stopped = must(revoke(state, at(NOW), id)).state
      expect(kept(stopped)).toEqual(device)
      expect(kept(leave(stopped, NOW, id))).toBeNull()
      expect(kept(must(removePerson(stopped, at(NOW), id)).state)).toBeNull()
      expect(kept(must(deleteShare(state, NOW, share)).state)).toBeNull()
    })

    it('is replaced by what the person tells later, and only where it is held', () => {
      const { state, id } = joined(['system', 'device', 'country'])
      const now = { system: { os: 'Ubuntu 26.10' }, device: { ...device, code: 'B'.repeat(43) }, country: 'CA', ip: '198.51.100.4' }
      const renewed = renewInfo(state, id, now)
      expect(personIn(renewed, id).info).toEqual({ system: now.system, device, country: 'CA', ip: null })
      expect(renewInfo(renewed, id, now)).toBe(renewed)
      expect(personIn(renewInfo(renewed, id, { country: 'XX' }), id).info).toMatchObject({ system: now.system, country: 'XX' })
      expect(renewInfo(renewed, id, { country: 'ca', system: 'Ubuntu' })).toBe(renewed)
      const forgotten = forgetInfo(state, id)
      expect(renewInfo(forgotten, id, now)).toBe(forgotten)
      const stopped = must(revoke(state, at(NOW), id)).state
      expect(renewInfo(stopped, id, now)).toBe(stopped)
    })

    it('holds for who joins after a change, and deletes what is asked for no more', () => {
      const { state, share, id } = joined(['system', 'device'])
      const changed = must(changeShare(state, at(NOW), share, { asks: ['system', 'country'] })).state
      expect(personIn(changed, id).info).toEqual({ ...NO_SHARE_INFO, system: all.system })
      expect(redeem(changed, share, { system: all.system }, 2).value).toEqual({ ok: false, refusal: 'info_needed' })
      expect(redeem(changed, share, all, 2).value).toMatchObject({ ok: true })
      expect(redeem(changed, share, { ...all, country: 'XX' }, 3).value).toMatchObject({ ok: true, credential: { info: { country: 'XX' } } })
      expect(changeShare(state, at(NOW), share, { asks: ['ip', 'system'] })).toMatchObject({ ok: false, reason: 'bad_value' })
    })
  })

  it('numbers a name someone on the list already has, within the longest a name may be', () => {
    const made = team()
    const long = 'x'.repeat(40)
    const first = join(made.state, made.value.id, 1, long)
    const second = join(first.state, made.value.id, 2, long)
    expect(second.person.name).toBe(`${'x'.repeat(38)} 2`)
    expect(join(second.state, made.value.id, 3, long).person.name).toBe(`${'x'.repeat(38)} 3`)
  })
})

describe('taking someone off the list', () => {
  it('gives the place back to somebody new, by another link, also when every place was taken', () => {
    for (const end of [(state: ShareState) => state, (state: ShareState, id: string) => leave(state, NOW, id)]) {
      const { state, share, person } = withPerson(empty, 1, { places: 2 })
      const full = end(join(state, share.id, 2).state, person.id)
      const removed = must(removePerson(full, at(NOW), person.id)).state
      const free = shareIn(removed, share.id)
      expect(free).toMatchObject({ places: 2, used: 1 })
      expect([free.knock, free.redeemCode]).not.toContain(share.knock)
      expect([free.knock, free.redeemCode]).not.toContain(share.redeemCode)
      expect(peopleIn(removed, share.id, NOW)).toBe(2)
      expect(shareIn(join(removed, share.id, 3).state, share.id).used).toBe(2)
      // Once: whoever is off the list already has no place to give.
      expect(shareIn(must(removePerson(removed, at(NOW), person.id)).state, share.id).used).toBe(1)
    }
  })

  it('lets nobody be sent a link of their own any more, which would take no place', () => {
    const { state, person } = withPerson(empty, 1, { places: 2 })
    const removed = must(removePerson(state, at(NOW), person.id)).state
    expect(replaceDevice(removed, at(NOW), person.id)).toEqual(missing)
  })

  it('leaves no more places than a share can have, after some were added for those who had ended', () => {
    const { state, value } = shared(empty, { places: PEOPLE_LIMIT_MAX })
    const all = crowd(state, value.id, PEOPLE_LIMIT_MAX)
    const [gone, next] = all.credentials
    const wider = must(changeShare(leave(all, NOW, gone!.id), at(NOW), value.id, { places: PEOPLE_LIMIT_MAX + 1 })).state
    const removed = must(removePerson(wider, at(NOW), gone!.id)).state
    expect(shareIn(removed, value.id)).toMatchObject({ places: PEOPLE_LIMIT_MAX, used: PEOPLE_LIMIT_MAX - 1 })
    const again = must(removePerson(removed, at(NOW), next!.id)).state
    expect(shareIn(again, value.id)).toMatchObject({ places: PEOPLE_LIMIT_MAX, used: PEOPLE_LIMIT_MAX - 2 })
    expect(peopleIn(again, value.id, NOW)).toBe(PEOPLE_LIMIT_MAX)
  })

  it('frees the places of those an earlier version took off the list, once', () => {
    const { state, value } = shared(empty, { places: 6 })
    const all = crowd(state, value.id, 6)
    // As that version left it: two are off the list, places were added in their stead, and all eight count as taken.
    const old = {
      ...all,
      placesBack: undefined,
      invites: all.invites.map(invite => ({ ...invite, places: 10, used: 8 })),
      credentials: [
        ...all.credentials,
        ...[7, 8].map(seed => ({ ...all.credentials[0]!, id: at(NOW).random(16), deviceKey: deviceKeyText(seed), status: 'revoked', endedAt: NOW, hidden: true }))
          .map(row => ({ ...row, person: row.id, user: null })),
      ],
    }
    const read = readShareState(JSON.parse(JSON.stringify(old)))!
    expect(read.placesBack).toBe(false)
    const freed = withPlacesBack(read, at(NOW))
    expect(shareIn(freed, value.id)).toMatchObject({ places: 8, used: 6 })
    expect(shareIn(freed, value.id).knock).not.toBe(value.knock)
    expect(peopleIn(freed, value.id, NOW)).toBe(8)
    expect(withPlacesBack(freed, at(NOW))).toBe(freed)
    expect(readShareState(JSON.parse(JSON.stringify(freed)))!.placesBack).toBe(true)
  })

  it('ends what they may use at once, keeps their name, and changes the link they knew', () => {
    const { state, share, person: { id } } = withPerson(empty, 1, { places: 2 })
    const hidden = must(removePerson(state, at(NOW), id)).state
    expect(personIn(hidden, id)).toMatchObject({ hidden: true, status: 'revoked', name: 'P1' })
    expect(shareIn(hidden, share.id).redeemCode).not.toBe(share.redeemCode)
    expect(changePerson(hidden, at(NOW), id, { paused: false })).toEqual(missing)
  })

  it('ends an expired person for good, and withdraws a new invite for them', () => {
    const { state, share, person } = withPerson(empty, 1, { sharingEnds: NOW + DAY })
    const later = NOW + 2 * DAY
    const hidden = must(removePerson(state, at(later), person.id)).state
    expect(personIn(hidden, person.id)).toMatchObject({ hidden: true, status: 'revoked', endedAt: later })
    const longer = must(changeShare(state, at(later), share.id, { sharingEnds: later + DAY })).state
    const invited = must(replaceDevice(must(revoke(longer, at(later), person.id)).state, at(later), person.id))
    const gone = must(removePerson(invited.state, at(later), person.id)).state
    expect(redeemPlace(gone, at(later), invited.value.id, deviceKeyText(2), {}).value).toEqual({ ok: false, refusal: 'invite_invalid' })
  })
})

describe('what one person may use', () => {
  const allowed = (state: ShareState, id: string, now = NOW) => hadOn(state, personIn(state, id), now * 1000)
  const edit = (state: ShareState, id: string, change: Parameters<typeof changePerson>[3], now = NOW) =>
    must(changePerson(state, at(now), id, change)).state

  it('is what the share gives, until they have their own, which no change of the share touches', () => {
    const { state, share, person: { id } } = withPerson(empty, 1, { places: 3 })
    const other = join(state, share.id, 2)
    const own = edit(other.state, id, { allowance: 100_000 })
    const lower = must(changeShare(own, at(NOW), share.id, { dailyAllowance: 10_000, tier: 'light', label: 'Team' })).state
    expect([allowed(lower, id), allowed(lower, other.person.id)]).toEqual([100_000, 10_000])
    // Taken back, it is what the share gives now and not what it gave then.
    expect(allowed(edit(lower, id, { allowance: null }), id)).toBe(10_000)
    // Also when it was the same amount as the share's.
    const same = edit(state, id, { allowance: 30_000 })
    expect(allowed(must(changeShare(same, at(NOW), share.id, { dailyAllowance: 5 })).state, id)).toBe(30_000)
  })

  it('goes with them to another computer', () => {
    const { state, person: { id } } = withPerson(empty)
    const moved = must(replaceDevice(edit(state, id, { allowance: 7, extraToday: 5 }), at(NOW), id))
    expect(allowed(join(moved.state, moved.value.id, 2).state, id)).toBe(12)
  })

  it('is more for one day: what is given last holds, it ends at midnight, and is not there on another day', () => {
    const { state, share, person: { id } } = withPerson(empty)
    const more = edit(edit(state, id, { extraToday: 10_000 }), id, { extraToday: 60_000 })
    // Sent once more, after an answer that did not arrive, it is no more than that.
    expect(edit(more, id, { extraToday: 60_000 })).toEqual(more)
    expect(allowed(more, id)).toBe(90_000)
    const midnight = midnightAfter(NOW)
    expect([midnight - 1, midnight, midnight + DAY, NOW - 3 * DAY].map(now => allowed(more, id, now))).toEqual([90_000, 30_000, 30_000, 30_000])
    // The next day's begins from nothing, not from what was added the day before.
    expect(allowed(edit(more, id, { extraToday: 1 }, midnight), id, midnight)).toBe(30_001)
    // On top of either allowance, whichever is changed later.
    const lower = must(changeShare(more, at(NOW), share.id, { dailyAllowance: 1 })).state
    expect(allowed(lower, id)).toBe(60_001)
    expect(allowed(edit(lower, id, { allowance: 0 }), id)).toBe(60_000)
    expect(personIn(edit(more, id, { extraToday: 0 }), id).added).toBeNull()
  })

  it('has its midnight among the deadlines while something is added, and only then', () => {
    const { state, person: { id } } = withPerson(empty)
    const without = nextDeadline(state, NOW)
    const more = edit(state, id, { extraToday: 1 })
    expect(nextDeadline(more, NOW)).toBe(midnightAfter(NOW))
    expect(nextDeadline(more, midnightAfter(NOW))).toBe(without)
  })

  it('changes all at once or not at all', () => {
    const { state, person: { id } } = withPerson(empty)
    for (const bad of [
      { allowance: -1 }, { allowance: 0.5 }, { allowance: 100_000_001 }, { extraToday: -5 }, { extraToday: 1.5 },
      { extraToday: Number.NaN }, { extraToday: 100_000_001 }, { name: '' }, { name: 'a\nb', allowance: 5 },
    ]) expect(changePerson(state, at(NOW), id, { paused: true, ...bad }), JSON.stringify(bad)).toEqual({ ok: false, reason: 'bad_value' })
    expect(allowed(edit(state, id, { extraToday: 100_000_000 }), id)).toBe(100_000_000)
    expect(personIn(edit(state, id, { name: 'Ada', allowance: 5, extraToday: 2, paused: true }), id)).toMatchObject({
      name: 'Ada', nameTyped: false, ownStart: 5, added: { amount: 2 }, paused: true,
    })
  })

  it('is nothing to change once their access is over, but their name', () => {
    const { state, person: { id } } = withPerson(empty)
    const over = must(revoke(state, at(NOW), id)).state
    for (const change of [{ allowance: 5 }, { allowance: null }, { extraToday: 5 }, { paused: false }]) {
      expect(changePerson(over, at(NOW), id, change)).toEqual({ ok: false, reason: 'wrong_state' })
    }
    expect(changePerson(over, at(NOW), id, { name: 'Ada' }).ok).toBe(true)
  })
})
