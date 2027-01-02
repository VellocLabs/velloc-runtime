import { beforeEach, describe, expect, it } from 'vitest'

import { changePerson, changeShare, identify, knocksOf, leave, redeemPlace, replaceDevice, standingOf } from '../../../browser/modelShare/sharer/people'
import { readShareState, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { sharerView } from '../../../browser/modelShare/sharer/sharerView'
import { NOW, at, deviceKeyText, freshState, must, shared } from './fixtures'

let empty: ShareState
beforeEach(async () => {
  empty = await freshState()
})

function join(state: ShareState, share: string, seed: number, user: string | null = null) {
  const redeemed = redeemPlace(state, at(NOW + seed), share, deviceKeyText(seed), { name: `P${seed}` }, user)
  if (!redeemed.value.ok) throw new Error(redeemed.value.refusal)
  return { state: redeemed.state, id: redeemed.value.credential.id }
}
const row = (state: ShareState, id: string) => state.credentials.find(one => one.id === id)!
const standing = (state: ShareState, id: string) => standingOf(state, row(state, id), NOW)
const approve = (state: ShareState, id: string) => must(changePerson(state, at(NOW), row(state, id).person, { approved: true })).state
const look = (state: ShareState) => sharerView({
  state, nowMs: NOW * 1000, serving: true, relay: 'online', running: [], lastModel: () => null, refusing: [], offered: () => 1,
})

describe('a share that wants approval', () => {
  it('gives somebody new a place and nothing to use until they are approved', () => {
    const made = shared(empty, { places: 3, approval: true })
    const { state, id } = join(made.state, made.value.id, 1)
    expect(state.invites[0]!.used).toBe(1)
    expect(standing(state, id)).toBe('paused')
    expect(knocksOf(state, NOW).paused).toEqual([row(state, id).knock])
    expect(look(state)).toMatchObject({ roster: [{ awaiting: true, paused: false }], attention: [{ kind: 'waiting', people: 1, name: 'P1' }] })

    const approved = approve(state, id)
    expect(standing(approved, id)).toBe('usable')
    expect(look(approved)).toMatchObject({ roster: [{ awaiting: false }], attention: [] })
  })

  it('is not got around by joining again, or by being let go on after a pause', () => {
    const made = shared(empty, { places: 3, approval: true })
    const { state, id } = join(made.state, made.value.id, 1)
    expect(standing(join(state, made.value.id, 1).state, id)).toBe('paused')
    expect(standing(must(changePerson(state, at(NOW), id, { paused: false })).state, id)).toBe('paused')
    expect(changePerson(state, at(NOW), id, { approved: false })).toEqual({ ok: false, reason: 'bad_value' })
  })

  it('can be made one later: the link and who is in stay, and who joins then waits, also after it is switched off', () => {
    const made = shared(empty, { places: 3 })
    const first = join(made.state, made.value.id, 1)
    const on = must(changeShare(first.state, at(NOW), made.value.id, { approval: true })).state
    expect(on.invites[0]!.knock).toBe(made.value.knock)
    expect(standing(on, first.id)).toBe('usable')
    const second = join(on, made.value.id, 2)
    expect(standing(second.state, second.id)).toBe('paused')
    const off = must(changeShare(second.state, at(NOW), made.value.id, { approval: false })).state
    expect(standing(off, second.id)).toBe('paused')
    const third = join(off, made.value.id, 3)
    expect(standing(third.state, third.id)).toBe('usable')
    expect(must(changeShare(on, at(NOW), made.value.id, { label: 'Kim' })).state.invites[0]!.rules!.space.approval).toBe(true)
  })

  it('treats a further computer as its person, whether they are known when they join or later', () => {
    const made = shared(empty, { places: 3, approval: true })
    const first = join(made.state, made.value.id, 1, 'mia')
    const waiting = join(first.state, made.value.id, 2, 'mia')
    expect(standing(waiting.state, waiting.id)).toBe('paused')
    const both = approve(waiting.state, first.id)
    expect([standing(both, first.id), standing(both, waiting.id)]).toEqual(['usable', 'usable'])

    const unknown = join(approve(first.state, first.id), made.value.id, 3)
    expect(standing(unknown.state, unknown.id)).toBe('paused')
    expect(standing(identify(unknown.state, at(NOW), unknown.id, 'mia'), unknown.id)).toBe('usable')
  })

  it('has who left wait when they come back, whenever they left and on whatever computer', () => {
    const made = shared(empty, { places: 3 })
    const first = join(made.state, made.value.id, 1, 'mia')
    const gone = leave(first.state, NOW, first.id)
    const on = must(changeShare(gone, at(NOW), made.value.id, { approval: true })).state
    const back = join(on, made.value.id, 1, 'mia')
    expect(back.id).toBe(first.id)
    expect(standing(back.state, back.id)).toBe('paused')
    expect(standing(approve(back.state, back.id), back.id)).toBe('usable')
    const other = join(on, made.value.id, 2, 'mia')
    expect(standing(other.state, other.id)).toBe('paused')
    const unknown = join(on, made.value.id, 3)
    expect(standing(identify(unknown.state, at(NOW), unknown.id, 'mia'), unknown.id)).toBe('paused')

    const waited = must(changeShare(leave(back.state, NOW, back.id), at(NOW), made.value.id, { approval: false })).state
    expect(standing(join(waited, made.value.id, 1, 'mia').state, first.id)).toBe('paused')
  })

  it('lets in with an approval who was paused while they waited', () => {
    const made = shared(empty, { approval: true })
    const { state, id } = join(made.state, made.value.id, 1)
    expect(standing(approve(must(changePerson(state, at(NOW), id, { paused: true })).state, id), id)).toBe('usable')
  })

  it('lets in who comes by a new invite the sharer made for them', () => {
    const made = shared(empty, { places: 3, approval: true })
    const { state, id } = join(made.state, made.value.id, 1)
    const again = must(replaceDevice(state, at(NOW), id))
    expect(standing(join(again.state, again.value.id, 2).state, id)).toBe('usable')
  })

  it('keeps who waits over a restart', () => {
    const made = shared(empty, { places: 3, approval: true })
    const { state, id } = join(made.state, made.value.id, 1)
    const read = readShareState(JSON.parse(JSON.stringify(state)))!
    expect(read.invites[0]!.rules!.space.approval).toBe(true)
    expect(standing(read, id)).toBe('paused')
  })
})
