import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { DriverStreamEvent } from '../../../models/drivers/driverTypes'
import { openDirect, reachDirectly } from '../../../browser/modelShare/direct/directSocket'
import { createDeviceKeys } from '../../../browser/modelShare/consumer/deviceKeys'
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

const start = async (directRetryMs = 60_000, ...steps: number[]): Promise<void> => {
  consumer = await consumerRig(sharer, {
    openDirect: () => reachDirectly(RELAY_BASE, net.open),
    timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, directRetryMs, keep: { soon: 5, steps: steps.length > 0 ? steps : [60_000] } },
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

const isDirect = () => until(() => expect(consumer.service.wayOf(id)).toBe('direct'))

describe('the way between two computers', () => {
  it('is direct before the first request, and the relay is let go', async () => {
    id = await addShared(sharer, consumer)
    await isDirect()
    await until(() => expect(relayLink().consumer.readyState).toBe(3))
    const carried = relayLink().sent.consumer.length
    await answered('Hello', 0)
    expect(consumer.service.wayOf(id)).toBe('direct')
    expect(sharer.hub.connected('direct')).toEqual([person()])
    expect(sharer.hub.wayOf(person())).toBe('direct')
    expect(sharer.hub.connected('relay')).toEqual([])
    expect(relayLink().sent.consumer).toHaveLength(carried)
  })

  it('takes the signature for a reply at once when it is direct', async () => {
    const ledger = () => sharer.store.state.credentials[0]!.ledger
    id = await addShared(sharer, consumer)
    await isDirect()
    await answered('Hello', 0)
    await until(() => expect(ledger()).toMatchObject({ signed: { seq: 1 }, lines: [] }))
    expect(consumer.store.get(id)!.bills.total.seq).toBe(1)
  })

  it('is the relay when the computers cannot reach each other, without a second try soon', async () => {
    net.reachable = false
    id = await addShared(sharer, consumer)
    await answered('Hello', 0)
    expect(consumer.service.wayOf(id)).toBe('relay')
    await until(() => expect(net.waiting).toHaveLength(1))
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
    await start(1)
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
    await isDirect()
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
    timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, directAnswerMs: 30 },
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
    await isDirect()
    const run = ask('Long')
    const upstream = await call(1)
    await consumer.service.setDirect(id, false)
    expect(consumer.service.wayOf(id)).toBeNull()
    upstream.push([textDelta('Still here'), usageDelta(1, 1)], true)
    await run.ended
    expect(run.events.at(-1)?.type).toBe('finish')
    await until(() => expect(sharer.hub.connected('direct')).toEqual([]))
    await answered('Again', 2)
    expect(consumer.service.wayOf(id)).toBe('relay')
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

describe('a direct connection that is held', () => {
  const nothingAsked = () => expect(sharer.provider.calls).toHaveLength(0)
  const goesOn = async (run: ReturnType<typeof ask>, upstream: Awaited<ReturnType<typeof call>>): Promise<void> => {
    upstream.push([textDelta('Still here'), usageDelta(1, 1)], true)
    await run.ended
    expect(run.events.at(-1)?.type).toBe('finish')
  }

  it('leaves a reply alone that still comes through the relay when it is lost', async () => {
    net.reachable = false
    await start(60_000, 20)
    id = await addShared(sharer, consumer)
    await until(() => expect(net.waiting).toHaveLength(1))
    const run = ask('Long')
    const upstream = await call(0)
    net.release()
    await isDirect()
    net.cut()
    await until(() => expect(consumer.service.wayOf(id)).toBe('relay'))
    await quiet(100)
    await goesOn(run, upstream)
    expect(sharer.relay.links.filter(link => link.consumer.readyState === 1).length).toBeLessThan(2)
  })

  it('goes on with its reply when the switch is turned off and on again', async () => {
    id = await addShared(sharer, consumer)
    await isDirect()
    const run = ask('Long')
    const upstream = await call(0)
    await consumer.service.setDirect(id, false)
    await consumer.service.setDirect(id, true)
    expect(consumer.service.wayOf(id)).toBe('direct')
    await quiet(40)
    await goesOn(run, upstream)
    expect(consumer.service.wayOf(id)).toBe('direct')
  })

  it('is tried less often each time it fails', async () => {
    await start(60_000, 5, 1_000_000)
    id = await addShared(sharer, consumer)
    await isDirect()
    sharer.relay.sharerThere = false
    const before = sharer.relay.links.length
    net.cut()
    await until(() => expect(sharer.relay.links).toHaveLength(before + 1))
    await quiet(60)
    expect(sharer.relay.links).toHaveLength(before + 1)
  })

  it('is tried without keeping the unused connection through the relay for ever', async () => {
    net.reachable = false
    consumer.service.dispose()
    consumer = await consumerRig(sharer, {
      openDirect: () => reachDirectly(RELAY_BASE, net.open),
      timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, idleMs: 150, keep: { soon: 5, steps: [20] } },
    })
    id = await addShared(sharer, consumer)
    const link = relayLink()
    const failing = setInterval(() => net.cut(), 5)
    try {
      await until(() => expect(net.requests.length).toBeGreaterThan(2))
      await until(() => expect(link.consumer.readyState).toBe(3))
    } finally {
      clearInterval(failing)
    }
  })

  it('is made again without a request when it is lost', async () => {
    await start(60_000, 20)
    id = await addShared(sharer, consumer)
    await isDirect()
    const tried = net.requests.length
    net.cut()
    await until(() => expect(net.requests.length).toBeGreaterThan(tried))
    await isDirect()
    await until(() => expect(sharer.hub.connected('relay')).toEqual([]))
    nothingAsked()
  })

  it('is made again when the sharer is back', async () => {
    await start(60_000, 20)
    id = await addShared(sharer, consumer)
    await isDirect()
    sharer.relay.sharerThere = false
    net.cut()
    await until(() => expect(consumer.store.get(id)!.status).toBe('offline'))
    sharer.relay.sharerThere = true
    await isDirect()
    expect(consumer.store.get(id)!.status).toBe('online')
    nothingAsked()
  })

  it('is there once a page can hold it, and at once when the network is back', async () => {
    id = await addShared(sharer, consumer)
    await isDirect()
    consumer.service.dispose()
    await until(() => expect(sharer.hub.connected()).toEqual([]))
    let back = (): void => undefined
    let page = false
    const { store, entries, keyRecords } = consumer
    consumer = {
      ...(await consumerRig(sharer, {
        store,
        entries: () => entries,
        keys: createDeviceKeys(keyRecords),
        openDirect: () => (page ? reachDirectly(RELAY_BASE, net.open) : null),
        timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, keep: { soon: 5, steps: [60_000] } },
        onWayBack: heard => {
          back = heard
          return () => undefined
        },
      })),
      store,
    }
    await quiet(20)
    expect(consumer.service.wayOf(id)).toBeNull()
    page = true
    back()
    await isDirect()
    net.cut()
    await until(() => expect(consumer.service.wayOf(id)).toBeNull())
    back()
    await isDirect()
    nothingAsked()
  })

  it('is let go while the person is away, and made again when they are back', async () => {
    let active = (): void => undefined
    consumer = await consumerRig(sharer, {
      openDirect: () => reachDirectly(RELAY_BASE, net.open),
      timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, directIdleMs: 30, keep: { soon: 5, steps: [20] } },
      onPersonActive: heard => {
        active = heard
        return () => undefined
      },
    })
    id = await addShared(sharer, consumer)
    await isDirect()
    await quiet(100)
    expect(consumer.service.wayOf(id)).toBe('direct')
    sharer.clock.ms += 11 * 60_000
    await until(() => expect(sharer.hub.connected()).toEqual([]))
    await quiet(60)
    expect(consumer.service.wayOf(id)).toBeNull()
    active()
    await isDirect()
    nothingAsked()
  })

  it('is let go when nothing was used for a week', async () => {
    await start(60_000, 20)
    id = await addShared(sharer, consumer)
    await isDirect()
    await consumer.store.update(id, { usedAt: sharer.clock.ms - 8 * 24 * 60 * 60_000 })
    net.cut()
    await until(() => expect(consumer.service.wayOf(id)).toBeNull())
    await quiet(60)
    expect(consumer.service.wayOf(id)).toBeNull()
    await answered('Hello', 0)
    expect(consumer.store.get(id)!.usedAt).toBe(sharer.clock.ms)
  })
})

describe('the sharer', () => {
  it('ends a direct connection by keeping to the relay', async () => {
    id = await addShared(sharer, consumer)
    await isDirect()
    await sharer.store.change(state => ({ state: { ...state, direct: false }, value: null }))
    await until(() => expect(sharer.hub.connected('direct')).toEqual([]))
    await until(() => expect(consumer.service.wayOf(id)).toBeNull())
    await answered('Hello', 0)
    expect(consumer.service.wayOf(id)).toBe('relay')
  })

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
