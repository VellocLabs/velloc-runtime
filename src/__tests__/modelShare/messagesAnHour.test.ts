/**
 * What the two sides send through the relay, which counts every message: in an hour in which nothing
 * happens, for a reply, and when what somebody may use changes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { changePerson } from '../../browser/modelShare/sharer/people'
import { MODEL_ROW, addShared, consumerRig, sharerRig, type ConsumerRig, type SharerRig } from './consumer/rig'
import { fakeHours, type Hours } from './hours'
import { textDelta, usageDelta } from './sharer/fixtures'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

let hours: Hours
let sharer: SharerRig
let consumer: ConsumerRig
let id: string
/** The tokens a reply says it took. */
let tokens: number

beforeEach(async () => {
  hours = fakeHours()
  // A new day gives a new allowance, which is a message more.
  vi.setSystemTime(new Date().setHours(1, 0, 0, 0))
  tokens = 1
  sharer = await sharerRig()
  Object.defineProperty(sharer.clock, 'ms', { get: () => Date.now() })
  const { calls } = sharer.provider
  calls.push = (...made) => {
    for (const call of made) queueMicrotask(() => call.push([textDelta('Hi'), usageDelta(tokens, tokens)], true))
    return Array.prototype.push.apply(calls, made)
  }
  consumer = await consumerRig(sharer, { timeouts: {}, now: () => Date.now() })
})
afterEach(async () => {
  consumer.service.dispose()
  await sharer.dispose()
  hours.end()
})

/** What reached the relay; it answers a beat itself and does not count it. */
const sent = (): number =>
  sharer.relay.links.reduce((sum, link) => sum + [...link.sent.consumer, ...link.sent.sharer].filter(message => message !== 'ping').length, 0)
const during = async (work: () => void | Promise<unknown>, forMs = MINUTE): Promise<number> => {
  const before = sent()
  await work()
  await hours.pass(forMs)
  return sent() - before
}
const ask = (): void => void consumer.service.source.run({ providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content: 'Hi' }] }, MODEL_ROW, {
  signal: new AbortController().signal, checkOutgoing: () => undefined, answered: () => undefined, push: () => undefined,
})
const given = (amount: number): Promise<unknown> =>
  sharer.hub.change((state, ctx) => changePerson(state, ctx, state.credentials[0]!.id, { extraToday: amount }))

describe('one person who uses shared models through the relay', () => {
  it('costs so many messages and no more', async () => {
    const cost: Record<string, number> = {}
    cost.joins = await during(async () => void (id = await addShared(sharer, consumer)), 10 * MINUTE)
    cost.reply = await during(ask)
    cost.idleHour = await during(() => undefined, HOUR)
    tokens = 100_000
    cost.replyThatShows = await during(ask)
    cost.added = await during(() => given(10_000))
    cost.addedMore = await during(() => given(20_000))
    for (const link of sharer.relay.links) link.cut(1006)
    cost.connectsAgain = await during(() => undefined, 10 * MINUTE)
    for (const link of sharer.relay.links) link.cut(1006)
    await given(30_000)
    cost.connectsAgainToMore = await during(() => undefined, 10 * MINUTE)
    expect(cost).toEqual({ joins: 21, reply: 7, idleHour: 0, replyThatShows: 8, added: 1, addedMore: 1, connectsAgain: 12, connectsAgainToMore: 14 })
    expect(consumer.store.get(id)!.offer!.balance.added).toBe(30_000)
  }, 60_000)
})
