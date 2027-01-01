import { beforeAll, describe, expect, it } from 'vitest'

import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import { MICROS_PER_UNIT } from '../../../browser/modelShare/bill/price'
import { mayKnowOf, maySee, unknownRules, type Audience } from '../../../browser/modelShare/space/audience'
import { writeGrant, writeSettings, writeTotal, type Grant, type ToldSettings, type Total } from '../../../browser/modelShare/space/bodies'
import { KINDS, signItem } from '../../../browser/modelShare/space/item'
import { EMPTY_STORE, putItems, type ItemStore } from '../../../browser/modelShare/space/itemStore'
import { accountIn, balanceTold, totalToTell } from '../../../browser/modelShare/space/ledger'
import { rulesIn } from '../../../browser/modelShare/space/rules'
import { newDeviceKey } from '../../deviceKey/memoryKeys'

const SPACE = 'AAAAAAAAAAAAAAAAAAAAAA'
const NOW = Date.UTC(2027, 0, 1, 12)
const TODAY = { period: 20270101, ends: Date.UTC(2027, 0, 2) / 1000 }

let creator: DeviceKey
let admin: DeviceKey
let ada: DeviceKey
beforeAll(async () => {
  creator = await newDeviceKey()
  admin = await newDeviceKey()
  ada = await newDeviceKey()
})
const rules = (patch: Partial<ToldSettings> = {}, balance: Partial<ToldSettings['balance']> = {}): ToldSettings => ({
  version: 1, epoch: 1, ledgerPeriod: 1, name: '', whoShares: 'members', rosterSeenBy: 'members', ledgerSeenBy: 'members', forwarding: 'members',
  join: 'password', approval: false, admins: [creator.fingerprint, admin.fingerprint], kept: null, secretId: '', ...patch,
  balance: { period: 'utcDay', floor: 0, adders: 'creator', start: 1000, ...balance },
})
type Said = [key: DeviceKey, kind: number, about: string, body: Uint8Array]
/** One store with what each of them says, in order. */
const said = async (...rows: Said[]): Promise<ItemStore> => {
  let store = EMPTY_STORE
  let n = 0
  for (const [key, kind, about, body] of rows) {
    n += 1
    const item = await signItem(key, { space: SPACE, kind, peer: null, n, prev: n - 1, key: about, keep: 0, at: NOW, body })
    store = putItems(store, { by: key.fingerprint, peer: null }, [item], true, '').store
  }
  return store
}
const settings = (by: DeviceKey, told: ToldSettings): Said => [by, KINDS.settings, '', writeSettings(told)]
const grant = (by: DeviceKey, patch: Partial<Grant> = {}): Said =>
  [by, KINDS.grant, ada.fingerprint, writeGrant({ ledgerPeriod: 1, ...TODAY, start: null, added: 0, ...patch })]
const total = (by: DeviceKey, patch: Partial<Total> = {}): Said =>
  [by, KINDS.total, ada.fingerprint, writeTotal({ ledgerPeriod: 1, period: TODAY.period, earned: 0, spent: 0, ...patch })]
const accountOf = (store: ItemStore) => accountIn(store, creator.fingerprint, ada.fingerprint, NOW)?.account

describe('the rules that hold', () => {
  const held = (store: ItemStore) => rulesIn(store, creator.fingerprint)
  it('are the highest of the creator and of those the creator names', async () => {
    const mine = settings(creator, rules({ name: 'one' }))
    expect(held(await said(mine))).toMatchObject({ name: 'one' })
    expect(held(await said(mine, settings(admin, rules({ version: 2, name: 'two', admins: [admin.fingerprint] })))))
      .toMatchObject({ name: 'two', admins: [creator.fingerprint, admin.fingerprint] })
    expect(held(await said(mine, settings(ada, rules({ version: 9, name: 'mine now' }))))).toMatchObject({ name: 'one' })
    expect(held(await said(settings(admin, rules())))).toBeNull()
    // No longer named.
    const over = settings(creator, rules({ admins: [creator.fingerprint] }))
    expect(held(await said(settings(admin, rules({ version: 5, name: 'old' })), over))).toMatchObject({ name: '' })
  })

  it('are the same for all when two were changed at once', async () => {
    const store = await said(settings(creator, rules({ version: 2, name: 'a' })), settings(admin, rules({ version: 2, name: 'b' })))
    expect(held(new Map(Array.from(store).reverse()))).toEqual(held(store))
  })

  it('serve nobody when they are newer than this version', async () => {
    const newer = writeSettings(rules())
    newer[0] = 2
    const store = await said([creator, KINDS.settings, '', newer], grant(creator))
    expect(held(store)).toBe('newer')
    expect(balanceTold(store, creator.fingerprint, ada.fingerprint, NOW)).toBeNull()
  })
})

describe('an account', () => {
  it('is what everyone who shares says was used, and what those who may add gave, in this period alone', async () => {
    const store = await said(
      settings(creator, rules({}, { adders: 'admins' })),
      grant(creator, { added: 200 }), grant(admin, { added: 50 }), grant(ada, { added: 9_000 }),
      total(creator, { earned: 3_000_000 }), total(admin, { earned: 500 }),
    )
    expect(accountOf(store)).toEqual({ start: 1000 * MICROS_PER_UNIT, added: 250 * MICROS_PER_UNIT, earned: 0, spent: 3_000_500 })
    const other = await said(
      settings(creator, rules()), grant(creator, { added: 200, period: 20261231 }), grant(admin, { added: 50 }),
      total(creator, { earned: 7, period: 20261231 }), total(admin, { earned: 7, ledgerPeriod: 2 }),
    )
    expect(accountOf(other)).toEqual({ start: 1000 * MICROS_PER_UNIT, added: 0, earned: 0, spent: 0 })
  })

  it('counts nobody who may not share', async () => {
    const store = await said(settings(creator, rules({ whoShares: 'creator' })), total(creator, { earned: 5 }), total(admin, { earned: 70 }))
    expect(accountOf(store)?.spent).toBe(5)
  })

  it('goes by the day of the sharer as they say it is, and is not known before', async () => {
    const day = { period: 20270102, ends: 1_800_000_000 }
    const rule = settings(creator, rules({}, { period: 'day', start: null }))
    expect(accountOf(await said(rule))).toBeUndefined()
    const store = await said(rule, grant(creator, { ...day, start: 400, added: 100 }), total(creator, { period: day.period, earned: 250 * MICROS_PER_UNIT }))
    expect(balanceTold(store, creator.fingerprint, ada.fingerprint, NOW))
      .toEqual({ period: 'day', start: 400, added: 100, floor: 0, usedPercent: 50, used: 250, usedUp: false, resetsAt: day.ends })
  })

  it('that never begins anew has no end', async () => {
    const store = await said(
      settings(creator, rules({}, { period: 'none' })), grant(creator, { period: 0, ends: 0, start: 100 }),
      total(creator, { period: 0, earned: 100 * MICROS_PER_UNIT }),
    )
    expect(balanceTold(store, creator.fingerprint, ada.fingerprint, NOW)).toMatchObject({ period: 'none', start: 100, usedPercent: 100, used: 100, usedUp: true, resetsAt: 0 })
  })

  it('says what was used to the amount, where the percentage is a whole one', async () => {
    const store = await said(settings(creator, rules({}, { period: 'none' })), grant(creator, { period: 0, ends: 0, start: 50_000 }), total(creator, { period: 0, earned: 457_899 }))
    expect(balanceTold(store, creator.fingerprint, ada.fingerprint, NOW)).toMatchObject({ usedPercent: 9, used: 4_578 })
  })
})

describe('a total', () => {
  it('is told again only when somebody can see that it moved', async () => {
    const store = await said(settings(creator, rules()), total(creator, { earned: 1_000 }))
    const next = (earned: number, start = 1000, floor: number | null = 0): number =>
      totalToTell(store, creator.fingerprint, null, { ledgerPeriod: 1, period: TODAY.period, earned, spent: 0 }, ada.fingerprint, { floor },
        { start: start * MICROS_PER_UNIT, added: 0, earned: 0, spent: earned }).earned
    // One percent was told.
    const percent = 10 * MICROS_PER_UNIT
    expect(next(2 * percent - 1)).toBe(percent)
    expect(next(2 * percent)).toBe(2 * percent)
    expect(next(100 * percent)).toBe(100 * percent)
    // Without an amount there is no percentage.
    expect(next(10_999, 0, null)).toBe(1_000)
    expect(next(11_000, 0, null)).toBe(11_000)
  })
})

describe('who may know of whom', () => {
  const rule = (patch: Partial<Audience>): Audience => ({ ...unknownRules('sharer'), ...patch })
  it('is asked of the rules alone', () => {
    const invited = rule({})
    expect(mayKnowOf(invited, 'ada', 'bob')).toBe(false)
    for (const [who, other] of [['ada', 'sharer'], ['sharer', 'bob'], ['ada', 'ada']] as const) expect(mayKnowOf(invited, who, other)).toBe(true)
    expect(mayKnowOf(rule({ rosterSeenBy: 'members' }), 'ada', 'bob')).toBe(true)
    expect(mayKnowOf(rule({ whoShares: 'members' }), 'ada', 'bob')).toBe(true)
  })

  it('is never told what is for another member, whatever the rules', () => {
    const open = rule({ rosterSeenBy: 'members', whoShares: 'members', ledgerSeenBy: 'members', forwarding: 'members' })
    expect(maySee(open, 'ada', { by: 'sharer', peer: 'bob' })).toBe(false)
    expect(maySee(open, 'ada', { by: 'sharer', peer: 'ada' })).toBe(true)
    expect(maySee(open, 'bob', { by: 'bob', peer: 'sharer' })).toBe(true)
  })
})
