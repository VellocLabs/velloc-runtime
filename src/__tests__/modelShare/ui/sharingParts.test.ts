import { describe, expect, it } from 'vitest'

import type { SharedUsageRow } from '../../../browser/modelShare/sharer/usageRows'
import { createTranslate } from '../../../browser/webview/i18n/translate'
import { allowanceDraft, allowanceUnits, endsAt, endsDraft, nameProblem, shareTextOf } from '../../../browser/webview/modelSharing/InviteDialogs'
import { ago, dayOrClock, listed, money, unitsOf } from '../../../browser/webview/modelSharing/sharingFormat'
import { usageByPerson } from '../../../browser/webview/modelSharing/UsageGroup'
import { DAY, DOLLAR, NOW } from './rig'

const t = createTranslate('en')

it('names stand apart in every language', () => {
  expect(listed(['Acme Large', 'Acme Small'], 'de')).toBe('Acme Large, Acme Small')
  expect(listed(['Acme Large', 'Acme Small'], 'zh-CN')).toBe('Acme Large、Acme Small')
})

describe('amounts', () => {
  it('reads a typed amount, and refuses what is not one', () => {
    expect([unitsOf('2.5'), unitsOf(' 2,50 '), unitsOf('0.01')]).toEqual([25_000, 25_000, 100])
    for (const typed of ['', '0', '-1', 'ten', '1e3', '1,000', '1.000', '0.001', '100000']) expect(unitsOf(typed)).toBeNull()
    expect(money(25_000, 'en')).toBe('$2.50')
  })

  it('keeps an allowance under its tier only while the amounts agree', () => {
    expect(allowanceDraft('regular', 3 * DOLLAR).tier).toBe('regular')
    const other = allowanceDraft('regular', 4 * DOLLAR)
    expect(other).toEqual({ tier: 'custom', custom: '4.00' })
    expect(allowanceUnits(other)).toBe(4 * DOLLAR)
    expect(allowanceUnits({ tier: 'light', custom: 'nonsense' })).toBe(DOLLAR)
    expect(allowanceUnits({ tier: 'custom', custom: 'nonsense' })).toBeNull()
  })
})

describe('dates', () => {
  it('keeps an end date still to come and offers a new one for a passed or missing one', () => {
    expect([endsDraft(NOW + DAY, NOW), endsDraft(NOW - DAY, NOW), endsDraft(0, NOW)]).toEqual(['keep', '30', '30'])
    expect(endsAt('keep')).toBeUndefined()
    expect(Math.abs(endsAt('7')! - (NOW + 7 * DAY))).toBeLessThan(120)
  })

  it('says how long ago, and the date once that is more than a week', () => {
    expect(ago(NOW - 7_300, NOW, 'en')).toBe('2 hours ago')
    expect(ago(NOW + 5, NOW, 'en')).toBe('now')
    expect(ago(NOW - 20 * DAY, NOW, 'en')).toBe(dayOrClock(NOW - 20 * DAY, NOW, 'en'))
  })
})

describe('names', () => {
  it('refuses one that is taken, too long or not plain text', () => {
    const taken = new Set(['Dana'])
    expect(nameProblem('', taken, t, 'modelSharing.invite.nameTaken')).toBeNull()
    expect(nameProblem('Kim', taken, t, 'modelSharing.invite.nameTaken')).toBeNull()
    expect(nameProblem('Dana', taken, t, 'modelSharing.invite.nameTaken')).toContain('Dana')
    expect(nameProblem('x'.repeat(41), taken, t, 'modelSharing.invite.nameTaken')).toContain('40')
  })
})

describe('what is copied', () => {
  it('is one sentence and the link alone on the next line', () => {
    const lines = shareTextOf('https://share.example/s#vshare1.abc', 'Sam', t).split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('Sam')
    expect(lines[1]).toBe('https://share.example/s#vshare1.abc')
  })
})

describe('the usage table', () => {
  const row = (patch: Partial<SharedUsageRow>): SharedUsageRow => ({
    person: 'p1', name: 'Dana', day: NOW * 1000, lastMs: NOW * 1000, modelName: 'Acme Large', requests: 1,
    tokens: { input: 10, output: 1, cacheRead: 5, cacheWrite: 0 }, cost: 100, ...patch,
  })

  it('adds up each person, the dearest first, and lists their days newest first', () => {
    const people = usageByPerson([
      row({ day: 1_000, lastMs: 1_500 }),
      row({ person: 'p2', name: 'Lee', cost: 900 }),
      row({ day: 9_000, lastMs: 9_500, requests: 4 }),
    ])
    expect(people.map(person => [person.name, person.requests, person.cost])).toEqual([['Lee', 1, 900], ['Dana', 5, 200]])
    expect(people[1]).toMatchObject({ lastMs: 9_500, tokens: { input: 20, output: 2, cacheRead: 10, cacheWrite: 0 } })
    expect(people[1]!.rows.map(({ day }) => day)).toEqual([9_000, 1_000])
  })

  it('puts requests of people no longer known in one row', () => {
    expect(usageByPerson([row({ person: null, name: null }), row({ person: null, name: null })])).toHaveLength(1)
  })
})
