import { describe, expect, it } from 'vitest'

import { TRAFFIC_MS, modelUsers } from '../../../browser/modelShare/sharer/modelUsers'
import { emptyShareState, type ShareCredential, type ShareRules, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { MICROS_PER_UNIT, addCost } from '../../../browser/modelShare/sharer/spending'
import { REPLY_KEPT_SECONDS, markReplying } from '../../../browser/modelShare/sharer/people'
import { NOW, credential, deviceKeyText, mint, shared } from './fixtures'

const NOW_MS = NOW * 1000
const MINUTE = 60

const person = (share: string, minutesAgo: number, patch: Partial<ShareCredential> = {}): ShareCredential =>
  credential(share, { deviceKey: deviceKeyText(1), knock: mint(16), lastUsedAt: NOW - minutesAgo * MINUTE, ...patch })

/** One share with one person, whose last reply ended `minutesAgo`. */
const one = (minutesAgo: number, patch: Partial<ShareCredential> = {}, rules: Partial<ShareRules> = {}) => {
  const { state, value } = shared(emptyShareState({ hostToken: mint(32), keyFingerprint: mint(32) }))
  const somebody = person(value.id, minutesAgo, patch)
  const invites = state.invites.map(invite => ({ ...invite, rules: { ...invite.rules!, ...rules } }))
  return { state: { ...state, invites, credentials: [somebody] } satisfies ShareState, id: somebody.id, share: value.id }
}
const users = ({ state }: { state: ShareState }, nowMs = NOW_MS, replying: string[] = []) => modelUsers(state, new Set(replying), nowMs)

describe('who is using the shared models', () => {
  it('is somebody whose last reply ended within 30 minutes, to the millisecond', () => {
    const given = one(0)
    const until = NOW_MS + 1_800_000
    expect(TRAFFIC_MS).toBe(1_800_000)
    expect(users(given)).toEqual([{ id: given.id, until, shares: [given.share] }])
    expect(users(given, until - 1)).toEqual([{ id: given.id, until, shares: [given.share] }])
    expect(users(given, until)).toEqual([])
  })

  it('is somebody with a reply in progress, whenever the last one ended, and nobody who only connected', () => {
    const given = one(0, { lastUsedAt: 0 })
    expect(users(given)).toEqual([])
    expect(users(given, NOW_MS, [given.id])).toEqual([{ id: given.id, until: NOW_MS + TRAFFIC_MS, shares: [given.share] }])
  })

  it('is nobody whose share is stopped or not there, not even during a reply', () => {
    const paused = one(1, {}, { paused: true })
    expect(users(paused, NOW_MS, [paused.id])).toEqual([])
    const given = one(1)
    expect(users({ state: { ...given.state, invites: [] } }, NOW_MS, [given.id])).toEqual([])
  })

  it('is nobody who is stopped, removed, gone, past the end or without a computer, not even during a reply', () => {
    for (const patch of [
      { paused: true }, { status: 'revoked', endedAt: NOW }, { status: 'left', endedAt: NOW }, { sharingEnds: NOW - 1 },
      { deviceKey: null, knock: null },
    ] satisfies Partial<ShareCredential>[]) {
      const given = one(1, patch)
      expect(users(given, NOW_MS, [given.id]), JSON.stringify(patch)).toEqual([])
    }
  })

  it('is nobody at a limit, once the reply that reached it has ended', () => {
    const atTotal = one(1, {}, { totalLimit: 5, spent: 5 * MICROS_PER_UNIT })
    expect([users(atTotal).length, users(atTotal, NOW_MS, [atTotal.id]).length]).toEqual([0, 1])
    const { state, id } = one(1, { ownAllowance: 5 })
    const used = (units: number) => ({ state: addCost(state, NOW_MS, `invite:${id}`, units * MICROS_PER_UNIT) })
    expect(users(used(4))).toHaveLength(1)
    expect([users(used(5)).length, users(used(5), NOW_MS, [id]).length]).toEqual([0, 1])
  })

  it('ends with the share when that is sooner', () => {
    const end = (NOW + MINUTE) * 1000
    const given = one(0, { sharingEnds: NOW + MINUTE })
    expect(users(given)).toEqual([{ id: given.id, until: end, shares: [given.share] }])
    expect(users(given, end)).toEqual([])
  })

  it('still counts somebody whose reply was cut, by a time kept now and then while it ran', () => {
    const { state, id } = one(0, { lastUsedAt: 0 })
    const kept = markReplying(state, NOW, new Set([id]))
    expect(users({ state: kept })).toHaveLength(1)
    expect(markReplying(kept, NOW + REPLY_KEPT_SECONDS - 1, new Set([id]))).toBe(kept)
    expect(markReplying(kept, NOW + REPLY_KEPT_SECONDS, new Set([id])).credentials[0]!.lastUsedAt).toBe(NOW + REPLY_KEPT_SECONDS)
    expect(markReplying(state, NOW, new Set())).toBe(state)
    const ahead = one(-120)
    expect(markReplying(ahead.state, NOW, new Set([ahead.id])).credentials[0]!.lastUsedAt, 'the clock was set back').toBe(NOW)
  })

  it('bounds a time that lies ahead after the clock was set back', () => {
    const { state, value } = shared(emptyShareState({ hostToken: mint(32), keyFingerprint: mint(32) }))
    const other = shared(state)
    const until = NOW_MS + TRAFFIC_MS
    const ahead = person(value.id, -10)
    expect(users({ state: { ...state, credentials: [ahead] } })).toEqual([{ id: ahead.id, until, shares: [value.id] }])
    const far = person(value.id, -31)
    expect(users({ state: { ...state, credentials: [far] } })).toEqual([])
    const replying = person(other.value.id, 45)
    expect(users({ state: { ...other.state, credentials: [far, replying] } }, NOW_MS, [replying.id]))
      .toEqual([{ id: replying.id, until, shares: [other.value.id] }])
  })

  it('says every share one computer counts in, and only those', () => {
    const first = shared(emptyShareState({ hostToken: mint(32), keyFingerprint: mint(32) }))
    const second = shared(first.state)
    const third = shared(second.state)
    const [a, b, c] = [first, second, third].map(({ value }) => value.id) as [string, string, string]
    const later = person(b, 2)
    const state = { ...third.state, credentials: [person(a, 20), later, person(c, 45)] }
    expect(users({ state })).toEqual([{ id: later.id, until: NOW_MS - 2 * MINUTE * 1000 + TRAFFIC_MS, shares: [a, b] }])
  })

  it('counts all computers of one account once, also in several shares and with one that is not known there', () => {
    const { state, share } = one(29)
    const mia = { id: 'mia', checkedAt: NOW }
    const known = person(share, 9, { user: mia })
    const laptop = person(share, 5, { user: mia, deviceKey: deviceKeyText(2) })
    const elsewhere = person(share, 7, { user: null, deviceKey: deviceKeyText(2) })
    const eve = person(share, 3, { user: { id: 'eve', checkedAt: NOW }, deviceKey: deviceKeyText(3) })
    expect(users({ state: { ...state, credentials: [elsewhere, known, laptop, eve] } }).map(({ id }) => id)).toEqual([laptop.id, eve.id])
  })

  it('counts one computer once, by what counts longest, and tells computers apart', () => {
    const { state, share, id } = one(29)
    const again = person(share, 5)
    const other = person(share, 10, { deviceKey: deviceKeyText(2) })
    const old = person(share, 30, { deviceKey: deviceKeyText(3) })
    const count = (credentials: ShareCredential[]) => users({ state: { ...state, credentials } }).map(user => [user.id, user.until])
    const until = (minutesAgo: number): number => NOW_MS - minutesAgo * MINUTE * 1000 + TRAFFIC_MS
    for (const credentials of [[...state.credentials, again, other, old], [old, again, ...state.credentials, other]]) {
      expect(count(credentials)).toEqual([[again.id, until(5)], [other.id, until(10)]])
    }
    expect(count([...state.credentials])).toEqual([[id, until(29)]])
  })
})
