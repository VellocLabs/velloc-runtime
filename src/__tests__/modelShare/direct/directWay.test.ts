import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { DriverStreamEvent } from '../../../models/drivers/driverTypes'
import { openDirect, reachDirectly } from '../../../browser/modelShare/direct/directSocket'
import { revoke } from '../../../browser/modelShare/sharer/people'
import { classifyProviderConnectivityIssue, ProviderApiError } from '../../../utils/providerConnectivity'
import { quiet, until } from '../channel/harness'
import { MODEL_ROW, RELAY_BASE, addShared, consumerRig, sharerRig, type ConsumerRig, type SharerRig } from '../consumer/rig'
import { textDelta, usageDelta } from '../sharer/fixtures'
import { PeerNet } from './fakePeers'

let net: PeerNet
let sharer: SharerRig
let consumer: ConsumerRig
let id: string

const start = async (headStartMs = 1000, directRetryMs = 60_000): Promise<void> => {
  consumer = await consumerRig(sharer, {
    openDirect: () => reachDirectly(RELAY_BASE, net.open),
    timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, headStartMs, directRetryMs },
  })
}

beforeEach(async () => {
  net = new PeerNet()
  sharer = await sharerRig({}, offer => openDirect([], offer, net.open))
  await start()
})
afterEach(async () => {
  consumer.service.dispose()
  await sharer.dispose()
})

type Run = { events: DriverStreamEvent[]; ended: Promise<void> }
const ask = (content: string): Run => {
  const events: DriverStreamEvent[] = []
  const ended = consumer.service.source.run({ providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content }] }, MODEL_ROW, {
    signal: new AbortController().signal,
    checkOutgoing: () => undefined,
    answered: () => undefined,
    push: more => void events.push(...more),
  })
  return { events, ended }
}
const call = async (index: number) => {
  await until(() => expect(sharer.provider.calls.length).toBeGreaterThan(index))
  return sharer.provider.calls[index]!
}
const answered = async (content: string, index: number): Promise<void> => {
  const run = ask(content)
  ;(await call(index)).push([textDelta('Hi'), usageDelta(1, 1)], true)
  await run.ended
  expect(run.events.at(-1)?.type).toBe('finish')
}
const person = () => consumer.store.get(id)!.credentialId!
const relayLink = () => sharer.relay.links.at(-1)!

describe('the way between two computers', () => {
  it('is direct from the first request on, and the relay is let go', async () => {
    id = await addShared(sharer, consumer)
    await until(() => expect(relayLink().consumer.readyState).toBe(3))
    const carried = relayLink().sent.consumer.length
    await answered('Hello', 0)
    expect(consumer.service.wayOf(id)).toBe('direct')
    expect(sharer.hub.connected('direct')).toEqual([person()])
    expect(sharer.hub.wayOf(person())).toBe('direct')
    expect(sharer.hub.connected('relay')).toEqual([])
    expect(relayLink().sent.consumer).toHaveLength(carried)
  })

  it('is the relay when the computers cannot reach each other, without a second try soon', async () => {
    net.reachable = false
    await start(20)
    id = await addShared(sharer, consumer)
    await answered('Hello', 0)
    expect(consumer.service.wayOf(id)).toBe('relay')
    const tried = net.requests.length
    net.cut()
    await quiet(20)
    relayLink().cut()
    await until(() => expect(consumer.service.wayOf(id)).toBeNull())
    net.reachable = true
    await answered('Again', 1)
    expect(consumer.service.wayOf(id)).toBe('relay')
    expect(net.requests).toHaveLength(tried)
  })

  it('is tried again beside the relay while that is in use, and nobody waits for it', async () => {
    net.reachable = false
    // Whatever waited for a second try would wait past the end of this test.
    await start(1_000_000, 1)
    const adding = addShared(sharer, consumer)
    await until(() => expect(net.waiting).toHaveLength(1))
    net.cut()
    id = await adding
    await quiet(20)
    await answered('Hello', 0)
    expect(consumer.service.wayOf(id)).toBe('relay')
    await until(() => expect(net.waiting).toHaveLength(1))

    relayLink().cut()
    net.cut()
    await until(() => expect(consumer.service.wayOf(id)).toBeNull())
    await quiet(20)
    await answered('Again', 1)
    expect(consumer.service.wayOf(id)).toBe('relay')
    await until(() => expect(net.waiting).toHaveLength(1))
    net.release()
    await until(() => expect(consumer.service.wayOf(id)).toBe('direct'))
    await answered('Next', 2)
  })

  it('changes while a reply comes, which stays where it began', async () => {
    net.reachable = false
    await start(0)
    id = await addShared(sharer, consumer)
    await until(() => expect(net.waiting).toHaveLength(1))
    const run = ask('Long')
    const upstream = await call(0)
    expect(consumer.service.wayOf(id)).toBe('relay')
    expect(sharer.hub.wayOf(person())).toBe('relay')
    expect(sharer.hub.wayOf('nobody')).toBeNull()
    net.release()
    await until(() => expect(consumer.service.wayOf(id)).toBe('direct'))
    upstream.push([textDelta('Still here'), usageDelta(1, 1)], true)
    await run.ended
    expect(run.events.at(-1)?.type).toBe('finish')
    await until(() => expect(sharer.hub.connected('relay')).toEqual([]))
    await answered('Next', 1)
  })

  it('goes back to the relay when it is lost, and the engine asks again', async () => {
    id = await addShared(sharer, consumer)
    const run = ask('Hello')
    ;(await call(0)).push([textDelta('Half')])
    await until(() => expect(run.events.length).toBeGreaterThan(0))
    net.cut()
    await run.ended
    const last = run.events.at(-1)!
    if (last.type !== 'error') throw new Error('it ended without an error')
    const issue = classifyProviderConnectivityIssue(new ProviderApiError(last.message, { httpStatus: last.httpStatus }))
    expect(issue?.retryable).toBe(true)
    expect(consumer.store.get(id)!.status).toBe('online')
    await answered('Hello', 1)
    expect(consumer.service.wayOf(id)).toBe('relay')
  })
})

it('a check whose direct connection is lost at once asks through the relay', async () => {
  id = await addShared(sharer, consumer)
  await until(() => expect(consumer.service.wayOf(id)).toBe('direct'))
  net.cut()
  await until(() => expect(consumer.service.wayOf(id)).toBeNull())
  expect(await consumer.service.check(id)).toEqual({ status: 'online' })
  expect(consumer.service.wayOf(id)).toBe('relay')
})

it('a sharer who never answers the question leaves what the relay carries alone', async () => {
  await sharer.dispose()
  consumer.service.dispose()
  sharer = await sharerRig({}, () => ({ socket: openDirect([], undefined, net.open)!.socket, description: new Promise(() => {}) }))
  consumer = await consumerRig(sharer, {
    openDirect: () => reachDirectly(RELAY_BASE, net.open),
    timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, headStartMs: 0, directAnswerMs: 30 },
  })
  id = await addShared(sharer, consumer)
  const run = ask('Long')
  const upstream = await call(0)
  await quiet(100)
  upstream.push([textDelta('Still here'), usageDelta(1, 1)], true)
  await run.ended
  expect(run.events.at(-1)?.type).toBe('finish')
  expect(sharer.relay.links.at(-1)!.consumer.readyState).toBe(1)
})

describe('either side', () => {
  it('can keep to the relay: the one who uses the models', async () => {
    const { link } = await sharer.invite()
    const added = await consumer.service.add(link, 'Ada', undefined, true, false, false)
    if (!added.ok) throw new Error(added.refusal)
    id = added.id
    await answered('Hello', 0)
    expect(consumer.service.wayOf(id)).toBe('relay')
    expect(net.requests).toHaveLength(0)
    await consumer.service.setDirect(id, true)
    relayLink().cut()
    await until(() => expect(consumer.service.wayOf(id)).toBeNull())
    await answered('Again', 1)
    expect(consumer.service.wayOf(id)).toBe('direct')
  })

  it('can keep to the relay: the one who shares them', async () => {
    await sharer.store.change(state => ({ state: { ...state, direct: false }, value: null }))
    id = await addShared(sharer, consumer)
    await answered('Hello', 0)
    expect(consumer.service.wayOf(id)).toBe('relay')
    // This person's addresses are not even gathered.
    expect(net.requests).toHaveLength(0)
  })
})

describe('the sharer', () => {
  it('ends a direct connection with the access', async () => {
    id = await addShared(sharer, consumer)
    await until(() => expect(sharer.hub.connected('direct')).toEqual([person()]))
    await sharer.hub.change((state, ctx) => revoke(state, ctx.now, person()))
    await until(() => expect(sharer.hub.connected()).toEqual([]))
    await until(() => expect(consumer.service.wayOf(id)).toBeNull())
    await consumer.service.check(id)
    expect(consumer.store.get(id)!.status).toBe('stopped')
  })
})
