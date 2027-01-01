import { describe, expect, it } from 'vitest'

import { reserve } from '../../../browser/modelShare/sharer/spending'
import type { ShareRules } from '../../../browser/modelShare/sharer/shareState'
import { UNLIMITED_ROOM, balanceOf, hadOf, roomLeft, usedPercent, type Account } from '../../../browser/modelShare/space/balance'
import { INVITE_SPACE, inviteTerms } from '../../../browser/modelShare/space/settings'
import { sharedModel } from '../sharer/fixtures'

const account = (patch: Partial<Account> = {}): Account => ({ start: 0, added: 0, earned: 0, spent: 0, ...patch })

describe('a member\u2019s balance', () => {
  it('is what they began with, were given and earned, less what they spent', () => {
    expect(balanceOf(account())).toBe(0)
    expect(balanceOf(account({ start: 700, added: 50, earned: 20, spent: 300 }))).toBe(470)
    expect(balanceOf(account({ earned: 5, spent: 9 }))).toBe(-4)
    expect(hadOf(account({ start: 700, added: 50, earned: 20, spent: 300 }))).toBe(770)
  })

  it('leaves what is above the floor, which can be below nothing', () => {
    const spent = account({ start: 1000, spent: 1000 })
    expect(roomLeft({ floor: 0 }, account({ start: 1000, added: 500, spent: 600 }))).toBe(900)
    expect(roomLeft({ floor: 0 }, spent)).toBe(0)
    expect(roomLeft({ floor: 0 }, account({ start: 1000, spent: 1001 }))).toBe(-1)
    // A floor is in hundredths of a cent, an account in millionths of a dollar.
    expect(roomLeft({ floor: -5 }, spent)).toBe(500)
    expect(roomLeft({ floor: -5 }, account({ start: 1000, spent: 1500 }))).toBe(0)
  })

  it('leaves room without end where there is no floor', () => {
    expect(roomLeft({ floor: null }, account())).toBe(UNLIMITED_ROOM)
    expect(roomLeft({ floor: null }, account({ spent: 9_000_000_000 }))).toBe(UNLIMITED_ROOM)
    expect(Number.isSafeInteger(UNLIMITED_ROOM)).toBe(true)
  })

  it('shows 100 percent only once all of it is spent, also of what was given or earned', () => {
    expect(usedPercent(account({ start: 10_000 }))).toBe(0)
    expect(usedPercent(account({ start: 10_000, spent: 9_999 }))).toBe(99)
    expect(usedPercent(account({ start: 10_000, spent: 10_000 }))).toBe(100)
    expect(usedPercent(account({ start: 10_000, spent: 12_000 }))).toBe(100)
    expect(usedPercent(account({ start: 6_000, added: 3_000, earned: 1_000, spent: 5_000 }))).toBe(50)
    // With nothing to spend, all of it is spent.
    expect(usedPercent(account())).toBe(100)
  })
})

describe('a request against a balance', () => {
  const share: ShareRules = { models: [sharedModel()], asks: [], effortCapped: true, windowLimit: 400_000, totalLimit: 500_000, spotCount: 8, balance: INVITE_SPACE.balance, space: inviteTerms(), paused: false, spent: 0, since: 0 }
  const request = { share, price: { input: 3, output: 15, cacheRead: 0.3 }, inputTokens: 100, maxOutputTokens: 8000 }
  const none = { person: 0, share: 0 }

  it('is served whole where there is no floor, however much was spent', () => {
    const room = roomLeft({ floor: null }, account({ spent: 9_000_000_000 }))
    expect(reserve(none, { ...request, room })).toEqual({ ok: true, micros: 120_300, maxOutputTokens: 8000 })
    // The share's own limit holds all the same.
    expect(reserve(none, { ...request, room, share: { ...share, totalLimit: 1 } })).toEqual({ ok: false, refusal: 'paused' })
  })

  it('is refused at the floor, and served down to a floor below nothing', () => {
    const used = account({ start: 100_000, spent: 100_000 })
    expect(reserve(none, { ...request, room: roomLeft({ floor: 0 }, used) })).toEqual({ ok: false, refusal: 'allowance_used' })
    // $0.10 below nothing, less the input, leaves 6646 output tokens.
    expect(reserve(none, { ...request, room: roomLeft({ floor: -1000 }, used) })).toMatchObject({ ok: true, maxOutputTokens: 6646 })
  })
})
