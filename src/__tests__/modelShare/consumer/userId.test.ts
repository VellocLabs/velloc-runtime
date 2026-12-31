import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { removeComputer } from '../../../browser/modelShare/sharer/people'
import { spentToday } from '../../../browser/modelShare/sharer/spending'
import type { UserIssuer } from '../../../browser/modelShare/userStatement'
import { newDeviceKey } from '../../deviceKey/memoryKeys'
import { until } from '../channel/harness'
import { must, textDelta, usageDelta } from '../sharer/fixtures'
import { testIssuer } from '../statements'
import { MODEL_ROW, addShared, consumerRig, sharerRig, type ConsumerRig, type SharerRig } from './rig'

const PER_DAY = 30_000
let service: Awaited<ReturnType<typeof testIssuer>>
let sharer: SharerRig
let consumers: ConsumerRig[]
/** What the sharer's side wrote down. */
let logged: string[]
/** The user id each computer shows, or the text it shows instead of a statement. */
type Shown = { sub?: string; text?: string | null }

const begin = async (issuer: UserIssuer) => { sharer = await sharerRig({}, undefined, undefined, {}, { userIssuer: issuer, log: line => void (line.includes('user id') && logged.push(line)) }) }
beforeEach(async () => {
  service = await testIssuer()
  consumers = []
  logged = []
  await begin(service.issuer)
})
afterEach(async () => {
  for (const { service: running } of consumers) running.dispose()
  await sharer.dispose()
})

const computer = async (shown: Shown = {}) => {
  const seen = { asked: 0 }
  const rig: ConsumerRig = await consumerRig(sharer, {
    userStatement: async () => {
      seen.asked += 1
      if (shown.text !== undefined) return shown.text
      const key = await rig.keys.current()
      return shown.sub && key ? service.sign({ sub: shown.sub, key: key.publicText, iat: sharer.clock.ms / 1000 }) : null
    },
  })
  consumers.push(rig)
  return Object.assign(rig, { shown, seen })
}
type Computer = Awaited<ReturnType<typeof computer>>
const add = async (rig: Computer, link: string, name = 'Mia') => {
  const added = await rig.service.add(link, name)
  if (!added.ok) throw new Error(added.refusal)
  return added.id
}
const start = (rig: Computer, id: string, content = 'Hello') => {
  const events: unknown[] = []
  const ended = rig.service.source.run({ providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content }] }, MODEL_ROW, {
    signal: new AbortController().signal, checkOutgoing: () => undefined, answered: () => undefined, push: (...some) => void events.push(...some.flat()),
  })
  return { events, ended }
}
/** One request that is answered. */
const use = async (rig: Computer, id: string) => {
  const nth = sharer.provider.calls.length
  const run = start(rig, id)
  await until(() => expect(sharer.provider.calls.length).toBe(nth + 1))
  sharer.provider.calls[nth]!.push([textDelta('Hi'), usageDelta(10, 2)], true)
  await run.ended
}
const rows = () => sharer.hub.state().credentials
const perDay = (rig: Computer, id: string) => rig.store.get(id)!.offer!.dailyAllowance

describe('accepting an invite', () => {
  it('gives half to who is not signed in, and the whole with a user id that is proven', async () => {
    const { link } = await sharer.invite({ places: 3 })
    const [out, signedIn] = [await computer(), await computer({ sub: 'mia' })]
    const [a, b] = [await add(out, link), await add(signedIn, link)]
    expect(rows().map(({ user }) => user?.id ?? null)).toEqual([null, 'mia'])
    await until(() => expect([perDay(out, a), perDay(signedIn, b)]).toEqual([PER_DAY / 2, PER_DAY]))
  })

  it('leaves the sharer with the id and nothing else of the account', async () => {
    const rig = await computer({ sub: 'mia' })
    await add(rig, (await sharer.invite()).link)
    expect(rows()[0]!.user).toEqual({ id: 'mia', checkedAt: sharer.clock.ms / 1000 })
    expect(JSON.stringify(rows())).not.toMatch(/velloc-user-v1|email|login|picture/)
  })

  const cases: Array<[string, () => Promise<string>]> = [
    ['is made up', async () => 'mia'],
    ['belongs to the key of somebody else', async () => service.sign({ sub: 'mia', key: (await newDeviceKey()).publicText, iat: sharer.clock.ms / 1000 })],
    ['is from another service', async () => {
      const other = await testIssuer('https://other.test')
      return other.sign({ sub: 'mia', key: (await consumers[0]!.keys.obtain()).publicText, iat: sharer.clock.ms / 1000 })
    }],
    ['is too old', async () => service.sign({ sub: 'mia', key: (await consumers[0]!.keys.obtain()).publicText, iat: sharer.clock.ms / 1000 - 2 * 86_400 })],
  ]
  it.each(cases)('gives a place at half, and no error, when the statement %s', async (_what, text) => {
    const rig = await computer({ text: null })
    rig.shown.text = await text()
    const id = await add(rig, (await sharer.invite()).link)
    expect(rows()).toMatchObject([{ user: null, status: 'active' }])
    await until(() => expect(perDay(rig, id)).toBe(PER_DAY / 2))
    await use(rig, id)
    expect(rows()[0]!.user).toBeNull()
  })

  it('takes no id from a sharer\u2019s app that knows no key of the service', async () => {
    await sharer.dispose()
    await begin({ origin: service.issuer.origin, keys: [] })
    const rig = await computer({ sub: 'mia' })
    await add(rig, (await sharer.invite()).link)
    expect(rows()[0]!.user).toBeNull()
  })

  it('does not let a stranger into somebody\u2019s allowance with the statement they were shown', async () => {
    const { link } = await sharer.invite({ places: 3 })
    const mia = await computer({ sub: 'mia' })
    await add(mia, link)
    const shownToMe = await service.sign({ sub: 'mia', key: mia.keys.key!.publicText, iat: sharer.clock.ms / 1000 })
    const eve = await computer({ text: shownToMe })
    const id = await add(eve, link, 'Eve')
    await use(eve, id)
    expect(rows().map(({ person, user }) => [person, user?.id ?? null])).toEqual([[rows()[0]!.id, 'mia'], [rows()[1]!.id, null]])
    expect(spentToday(sharer.hub.state(), sharer.clock.ms)(`invite:${rows()[0]!.id}`)).toBe(0)
  })
})

it('asks for a renewal when an invite is accepted, before the sharer is reached, and not for a request', async () => {
  const asked: Array<[renews: boolean, dialled: number]> = []
  const dialled = () => sharer.relay.urls.length
  const rig = await consumerRig(sharer, { userStatement: async (renews = false) => { asked.push([renews, dialled()]); return null } })
  consumers.push(rig)
  const { link } = await sharer.invite()
  const before = dialled()
  const added = await rig.service.add(link, 'Mia')
  if (!added.ok) throw new Error(added.refusal)
  expect(asked).toEqual([[true, before]])
  await use(Object.assign(rig, { shown: {}, seen: { asked: 0 } }), added.id)
  expect(asked.slice(1).every(([renews]) => !renews)).toBe(true)
})

it('takes no place when sharing stops here while the statement is awaited', async () => {
  const rig: ConsumerRig = await consumerRig(sharer, { userStatement: async () => { rig.service.dispose(); return null } })
  const { link } = await sharer.invite()
  const before = sharer.relay.urls.length
  await expect(rig.service.add(link, 'Mia')).rejects.toThrow()
  expect(sharer.relay.urls.length).toBe(before)
  expect(rows()).toEqual([])
})

describe('somebody who signs in later', () => {
  it('gets the whole with their next request, over the connection they have, and is asked for nothing again', async () => {
    const rig = await computer()
    const id = await add(rig, (await sharer.invite()).link)
    await use(rig, id)
    await until(() => expect(perDay(rig, id)).toBe(PER_DAY / 2))
    const dialled = sharer.relay.urls.length
    rig.shown.sub = 'mia'
    await use(rig, id)
    expect(rows()[0]!.user).toMatchObject({ id: 'mia' })
    await until(() => expect(perDay(rig, id)).toBe(PER_DAY))
    const asked = rig.seen.asked
    await use(rig, id)
    expect(rig.seen.asked).toBe(asked)
    expect(sharer.relay.urls.length).toBe(dialled)
  })

  it('shows a statement that did not count once on a connection, not with every request', async () => {
    const rig = await computer({ text: 'made.up' })
    const id = await add(rig, (await sharer.invite()).link)
    expect(logged).toHaveLength(1)
    for (let n = 0; n < 3; n += 1) await use(rig, id)
    expect(logged).toHaveLength(2)
    expect(rows()[0]!.user).toBeNull()
  })

  it('becomes one person with their other computer, with what both used', async () => {
    const { link } = await sharer.invite({ places: 3 })
    const [one, two] = [await computer({ sub: 'mia' }), await computer()]
    const [a, b] = [await add(one, link), await add(two, link, 'Laptop')]
    await use(one, a)
    await use(two, b)
    const spent = spentToday(sharer.hub.state(), sharer.clock.ms)
    const both = rows().reduce((sum, row) => sum + spent(`invite:${row.id}`), 0)
    expect(both).toBeGreaterThan(0)
    two.shown.sub = 'mia'
    await use(two, b)
    expect(new Set(rows().map(({ person }) => person))).toEqual(new Set([rows()[0]!.id]))
    expect(sharer.hub.state().invites[0]!.used).toBe(1)
    expect(spentToday(sharer.hub.state(), sharer.clock.ms)(`invite:${rows()[0]!.id}`)).toBeGreaterThanOrEqual(both)
  })
})

describe('two computers of one person', () => {
  const both = async () => {
    const { link } = await sharer.invite({ places: 1 })
    const [one, two] = [await computer({ sub: 'mia' }), await computer({ sub: 'mia' })]
    const [a, b] = [await add(one, link), await add(two, link)]
    return { one, two, a, b }
  }

  it('are stopped one by one', async () => {
    const { one, two, a, b } = await both()
    must(await sharer.hub.change((state, ctx) => removeComputer(state, ctx, rows()[0]!.id)))
    await until(() => expect(one.service.wayOf(a)).toBeNull())
    expect(await one.service.check(a)).toEqual({ status: 'stopped' })
    await use(two, b)
    expect(two.store.get(b)!.status).toBe('online')
  })
})

it('goes on as before with an app that shows nothing', async () => {
  const rig = await consumerRig(sharer)
  consumers.push(rig)
  const id = await addShared(sharer, rig)
  await until(() => expect(rig.store.get(id)!.offer!.dailyAllowance).toBe(PER_DAY / 2))
})
