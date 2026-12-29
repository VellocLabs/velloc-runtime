import { describe, expect, it } from 'vitest'

import type { SharedUsageRow } from '../../../browser/modelShare/sharer/usageRows'
import { createTranslate } from '../../../browser/webview/i18n/translate'
import { nameProblem } from '../../../browser/webview/modelSharing/ShareDialog'
import { ago, columnMoney, day, dayAndClock, listed, money, unitsOf } from '../../../browser/webview/modelSharing/sharingFormat'
import { usageByPerson } from '../../../browser/webview/modelSharing/UsageDetails'
import { DAY, NOW } from './rig'

const t = createTranslate('en')

it('names stand apart in every language', () => {
  expect(listed(['Acme Large', 'Acme Small'], createTranslate('de'))).toBe('Acme Large, Acme Small')
  expect(listed(['Acme Large', 'Acme Small'], createTranslate('zh'))).toBe('Acme Large、Acme Small')
})

describe('amounts', () => {
  it('reads a typed amount, and refuses what is not one', () => {
    expect([unitsOf('2.5'), unitsOf(' 2,50 '), unitsOf('0.01')]).toEqual([25_000, 25_000, 100])
    for (const typed of ['', '0', '-1', 'ten', '1e3', '1,000', '1.000', '0.001', '100000']) expect(unitsOf(typed)).toBeNull()
    expect(money(25_000, 'en')).toBe('$2.50')
    expect(columnMoney(90, 'en')).toBe('$0.0090')
  })
})

describe('dates', () => {
  it('says how long ago, and the date once that is more than a week', () => {
    expect(ago(NOW - 7_300, NOW, 'en')).toBe('2 hours ago')
    expect(ago(NOW + 5, NOW, 'en')).toBe('now')
    expect(ago(NOW - 20 * DAY, NOW, 'en')).toBe(day(NOW - 20 * DAY, NOW, 'en'))
  })

  it('says a day with its time, and the year only when it is another one', () => {
    const at = (...parts: [number, number, number, number, number]) => new Date(...parts).getTime() / 1000
    expect(dayAndClock(at(2031, 11, 20, 14, 32), at(2031, 11, 28, 0, 0), 'en')).toBe('Dec 20 14:32')
    expect(dayAndClock(at(2030, 11, 20, 0, 5), at(2031, 11, 28, 0, 0), 'en')).toBe('Dec 20, 2030 00:05')
  })
})

describe('names', () => {
  it('refuses one that is taken, too long or not plain text', () => {
    const taken = ['Dana']
    expect(nameProblem('', taken, t, 'modelSharing.invite.nameTaken')).toBeNull()
    expect(nameProblem('Kim', taken, t, 'modelSharing.invite.nameTaken')).toBeNull()
    expect(nameProblem('Dana', taken, t, 'modelSharing.invite.nameTaken')).toContain('Dana')
    expect(nameProblem('x'.repeat(41), taken, t, 'modelSharing.invite.nameTaken')).toContain('40')
  })
})

describe('the usage table', () => {
  const row = (patch: Partial<SharedUsageRow>): SharedUsageRow => ({
    person: 'p1', name: 'Dana', removed: false, day: NOW * 1000, lastMs: NOW * 1000, modelName: 'Acme Large', requests: 1,
    tokens: { input: 10, output: 1, cacheRead: 5, cacheWrite: 0 }, cost: 100, rate: null, ...patch,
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

  it('keeps the prices of one model together, the first price first', () => {
    const at = (above: number, modelName: string, cost: number) =>
      row({ modelName, cost, rate: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1, above } })
    const [dana] = usageByPerson([at(9, 'Acme Large', 300), at(0, 'Acme Small', 200), at(0, 'Acme Large', 100)])
    expect(dana!.rows.map(({ modelName, rate }) => [modelName, rate!.above])).toEqual([['Acme Large', 0], ['Acme Large', 9], ['Acme Small', 0]])
  })

  it('puts requests of people no longer known in one row', () => {
    expect(usageByPerson([row({ person: null, name: null }), row({ person: null, name: null })])).toHaveLength(1)
  })
})
