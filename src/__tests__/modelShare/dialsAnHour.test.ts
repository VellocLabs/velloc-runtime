/**
 * What the two sides dial in an hour of each state that lasts. The numbers are a promise to the
 * relay, whose day is counted in connections: a change that raises one of them is a decision.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DriverStreamEvent } from '../../models/drivers/driverTypes'
import { createDialBudget } from '../../browser/modelShare/dialBudget'
import { openDirect, reachDirectly } from '../../browser/modelShare/direct/directSocket'
import { onReturn } from '../../browser/modelShare/networkReturn'
import { createRelayLink, type RelayLink } from '../../browser/modelShare/sharer/relayLink'
import { revoke } from '../../browser/modelShare/sharer/people'
import type { SocketSurface } from '../../browser/runtimeTransport'
import type { Link } from './channel/harness'
import { PeerNet } from './direct/fakePeers'
import { MODEL_ROW, RELAY_BASE, addShared, consumerRig, sharerRig, type ConsumerRig, type SharerRig } from './consumer/rig'
import { fakeHours, type Hours } from './hours'
import { mint, textDelta, usageDelta } from './sharer/fixtures'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

let hours: Hours
beforeEach(() => {
  hours = fakeHours()
})
afterEach(() => {
  vi.unstubAllGlobals()
  hours.end()
})
const offline = (): void => void vi.stubGlobal('navigator', { onLine: false })

describe('the one who uses shared models', () => {
  let net: PeerNet
  let sharer: SharerRig
  let consumer: ConsumerRig
  let id: string
  let back: () => void

  const start = (over?: ConsumerRig): Promise<ConsumerRig> => consumerRig(sharer, {
    openDirect: () => reachDirectly(RELAY_BASE, net.open),
    timeouts: {},
    now: () => Date.now(),
    onReturn: heard => {
      back = heard
      return onReturn(heard)
    },
    ...(over ? { store: over.store, keys: over.keys, entries: () => over.entries } : {}),
  })
  beforeEach(async () => {
    net = new PeerNet()
    sharer = await sharerRig({}, offer => openDirect([], offer, net.open))
    Object.defineProperty(sharer.clock, 'ms', { get: () => Date.now() })
    const { calls } = sharer.provider
    calls.push = (...made) => {
      for (const call of made) queueMicrotask(() => call.push([textDelta('Hi'), usageDelta(1, 1)], true))
      return Array.prototype.push.apply(calls, made)
    }
    consumer = await start()
  })
  afterEach(async () => {
    consumer.service.dispose()
    await sharer.dispose()
  })
  /** Added, and connected for a while. */
  const connected = async (): Promise<void> => {
    id = await addShared(sharer, consumer)
    await hours.pass(11 * MINUTE)
  }
  const dialsOf = async (work: () => Promise<void>): Promise<number> => {
    const before = sharer.relay.urls.length
    await work()
    return sharer.relay.urls.length - before
  }
  const every = async (ms: number, forMs: number, step: () => void): Promise<void> => {
    for (let at = 0; at < forMs; at += ms) {
      step()
      await hours.pass(ms)
    }
  }
  const openLinks = (): Link[] => sharer.relay.links.filter(link => link.consumer.readyState === 1)
  const cutRelay = (): void => {
    for (const link of sharer.relay.links) link.cut(1006)
  }
  const ends: (string | undefined)[] = []
  /** A request, which the provider answers at once if it gets through. */
  const ask = (): void => {
    const events: DriverStreamEvent[] = []
    void consumer.service.source.run({ providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content: 'Hi' }] }, MODEL_ROW, {
      signal: new AbortController().signal, checkOutgoing: () => undefined, answered: () => undefined,
      push: more => void events.push(...more),
    }).then(() => ends.push(events.at(-1)?.type))
  }
  beforeEach(() => void (ends.length = 0))

  it('dials nothing while a direct connection stands, used or not, and keeps the relay beside it', async () => {
    await connected()
    expect(consumer.service.wayOf(id)).toBe('direct')
    expect(await dialsOf(() => hours.pass(HOUR))).toBe(0)
    expect(await dialsOf(() => every(2 * MINUTE, HOUR, ask))).toBe(0)
    expect(ends).toEqual(Array(30).fill('finish'))
    expect(openLinks()).toHaveLength(1)
  }, 60_000)

  it('dials nothing when no direct connection comes about, and asks for one ever less often', async () => {
    net.reachable = false
    await connected()
    const asked = net.requests.length
    const failing = setInterval(() => net.cut(), SECOND)
    expect(await dialsOf(() => hours.pass(HOUR))).toBe(0)
    clearInterval(failing)
    expect(consumer.service.wayOf(id)).toBe('relay')
    expect(net.requests.length - asked).toBeLessThanOrEqual(12)
    expect(await dialsOf(() => every(2 * MINUTE, HOUR, ask))).toBe(0)
    expect(ends).toEqual(Array(30).fill('finish'))
  }, 60_000)

  it('asks for a direct connection again within seconds when the first try came to nothing', async () => {
    net.reachable = false
    id = await addShared(sharer, consumer)
    await hours.pass(2 * SECOND)
    net.cut()
    net.reachable = true
    expect(await dialsOf(() => hours.pass(7 * SECOND))).toBe(0)
    expect(consumer.service.wayOf(id)).toBe('direct')
  }, 60_000)

  it('dials nothing on no network, whatever is asked', async () => {
    await connected()
    offline()
    sharer.relay.up = false
    cutRelay()
    net.cut()
    expect(await dialsOf(() => hours.pass(HOUR))).toBe(0)
    expect(await dialsOf(() => every(20 * SECOND, 10 * MINUTE, ask))).toBe(0)
    expect(consumer.store.get(id)!.status).toBe('relay_unreachable')
  }, 60_000)

  it.each(['the relay fails', 'the sharer is gone'])('dials at most 10 times when %s', async what => {
    await connected()
    if (what === 'the relay fails') sharer.relay.up = false
    else sharer.relay.sharerThere = false
    cutRelay()
    net.cut()
    const first = await dialsOf(() => hours.pass(HOUR))
    expect(first).toBeGreaterThanOrEqual(5)
    expect(first).toBeLessThanOrEqual(10)
    expect(await dialsOf(() => hours.pass(HOUR))).toBeLessThanOrEqual(4)
  }, 60_000)

  it('dials about once a minute while somebody goes on asking for a sharer who is gone', async () => {
    await connected()
    sharer.relay.sharerThere = false
    cutRelay()
    net.cut()
    const dials = await dialsOf(() => every(20 * SECOND, HOUR, ask))
    expect(dials).toBeGreaterThan(50)
    expect(dials).toBeLessThanOrEqual(66)
  }, 60_000)

  it.each([20, 5])('dials about once a minute when each connection is cut at once, asked every %i s', async seconds => {
    await connected()
    sharer.relay.onLink = link => link.cut(1006)
    cutRelay()
    net.cut()
    const step = seconds === 5 ? () => void consumer.service.check(id) : ask
    const dials = await dialsOf(() => every(seconds * SECOND, HOUR, step))
    expect(dials).toBeGreaterThan(50)
    expect(dials).toBeLessThanOrEqual(66)
  }, 60_000)

  it('does not loop when each connection is accepted, paired and then closed', async () => {
    await connected()
    sharer.relay.onLink = link => {
      setTimeout(() => link.cut(1006), 5 * SECOND)
    }
    net.reachable = false
    cutRelay()
    net.cut()
    expect(await dialsOf(() => hours.pass(HOUR))).toBeLessThanOrEqual(10)
    expect(await dialsOf(() => every(20 * SECOND, HOUR, ask))).toBeLessThanOrEqual(66)
  }, 60_000)

  it('dials at most 37 times when the network comes and goes every 5 s', async () => {
    await connected()
    sharer.relay.sharerThere = false
    cutRelay()
    net.cut()
    const dials = await dialsOf(() => every(5 * SECOND, HOUR, () => back()))
    expect(dials).toBeGreaterThan(10)
    expect(dials).toBeLessThanOrEqual(37)
  }, 60_000)

  it('makes a direct connection again without a dial however often it breaks', async () => {
    await connected()
    let wasDirect = 0
    const dials = await dialsOf(() => every(61 * SECOND, HOUR, () => {
      if (consumer.service.wayOf(id) === 'direct') wasDirect += 1
      net.cut()
    }))
    expect(dials).toBe(0)
    // Each time within half a minute.
    expect(wasDirect).toBeGreaterThan(55)
  }, 60_000)

  it('dials at most 10 times when both connections break every 61 s', async () => {
    await connected()
    const dials = await dialsOf(() => every(61 * SECOND, HOUR, () => {
      cutRelay()
      net.cut()
    }))
    expect(dials).toBeLessThanOrEqual(10)
  }, 60_000)

  it('dials for the relay when the person wants no direct connection any more and none is left', async () => {
    await connected()
    cutRelay()
    expect(await dialsOf(() => hours.pass(20 * MINUTE))).toBe(0)
    expect(consumer.service.wayOf(id)).toBe('direct')
    expect(await dialsOf(async () => {
      await consumer.service.setDirect(id, false)
      await hours.pass(HOUR)
    })).toBe(1)
    expect(consumer.service.wayOf(id)).toBe('relay')
  }, 60_000)

  it('dials once after a relay that started again, once the sharer had time to be there', async () => {
    await connected()
    net.reachable = false
    net.cut()
    sharer.relay.sharerThere = false
    cutRelay()
    setTimeout(() => (sharer.relay.sharerThere = true), 2 * SECOND)
    expect(await dialsOf(() => hours.pass(3.9 * SECOND))).toBe(0)
    expect(await dialsOf(() => hours.pass(HOUR))).toBe(1)
    expect(consumer.service.wayOf(id)).toBe('relay')
  }, 60_000)

  it('is told of a word of the sharer that ends it, and dials no more', async () => {
    await connected()
    await sharer.hub.change((state, ctx) => revoke(state, ctx, consumer.store.get(id)!.credentialId!))
    expect(await dialsOf(() => hours.pass(2 * HOUR))).toBe(0)
    expect(consumer.store.get(id)!.status).toBe('stopped')
  }, 60_000)

  it('finds out after a sleep that the connection is dead, and dials once', async () => {
    net.reachable = false
    await connected()
    for (const link of sharer.relay.links) link.tamper = () => []
    vi.setSystemTime(Date.now() + 3 * HOUR)
    expect(await dialsOf(() => hours.pass(2 * MINUTE))).toBe(1)
    expect(consumer.service.wayOf(id)).toBe('relay')
    expect(await dialsOf(() => hours.pass(HOUR))).toBe(0)
  }, 60_000)

  it('shares one connection between windows that ask at the same time', async () => {
    await connected()
    cutRelay()
    net.cut()
    await hours.settle()
    const dials = await dialsOf(async () => {
      for (let window = 0; window < 2; window += 1) {
        ask()
        void consumer.service.check(id)
      }
      await hours.pass(MINUTE)
    })
    expect(dials).toBe(1)
    expect(ends).toEqual(['finish', 'finish'])
  }, 60_000)

  it('dials once after a start of its own', async () => {
    await connected()
    const dials = await dialsOf(async () => {
      consumer.service.dispose()
      const next = await start(consumer)
      consumer = { ...next, store: consumer.store, entries: consumer.entries, keys: consumer.keys }
      await hours.pass(HOUR)
    })
    expect(dials).toBe(1)
    expect(consumer.service.wayOf(id)).toBe('direct')
  }, 60_000)

  it('is there within half an hour when an absent sharer is back, and at a request within a minute', async () => {
    await connected()
    const leave = (): void => {
      sharer.relay.sharerThere = false
      cutRelay()
      net.cut()
    }
    leave()
    await hours.pass(3 * HOUR)
    sharer.relay.sharerThere = true
    await hours.pass(36 * MINUTE)
    expect(consumer.store.get(id)!.status).toBe('online')
    leave()
    await every(20 * SECOND, 10 * MINUTE, ask)
    sharer.relay.sharerThere = true
    ends.length = 0
    await every(5 * SECOND, MINUTE + 5 * SECOND, ask)
    expect(ends).toContain('finish')
  }, 60_000)

  it('is there within two minutes of a network that came back just after a request had failed', async () => {
    await connected()
    sharer.relay.sharerThere = false
    cutRelay()
    net.cut()
    await hours.pass(3 * HOUR)
    ask()
    await hours.pass(5 * SECOND)
    sharer.relay.sharerThere = true
    back()
    await hours.pass(2 * MINUTE)
    expect(consumer.store.get(id)!.status).toBe('online')
  }, 60_000)

  it('dials nothing while the person is away, and once when they are back', async () => {
    consumer.service.dispose()
    let active = (): void => undefined
    consumer = await consumerRig(sharer, {
      openDirect: () => reachDirectly(RELAY_BASE, net.open),
      timeouts: {},
      now: () => Date.now(),
      onPersonActive: heard => {
        active = heard
        return () => undefined
      },
    })
    await connected()
    await hours.pass(20 * MINUTE)
    expect(sharer.hub.connected('direct')).toEqual([])
    expect(consumer.service.wayOf(id)).toBe('relay')
    expect(await dialsOf(async () => {
      active()
      await hours.pass(5 * SECOND)
    })).toBe(0)
    expect(consumer.service.wayOf(id)).toBe('direct')
    await hours.pass(20 * MINUTE)
    cutRelay()
    expect(await dialsOf(() => hours.pass(5 * HOUR))).toBe(0)
    expect(await dialsOf(async () => {
      active()
      await hours.pass(MINUTE)
    })).toBe(1)
    expect(consumer.service.wayOf(id)).toBe('direct')
  }, 60_000)
})

describe('the sharer', () => {
  type Fire = (event: object) => void
  class Control {
    readyState = 0
    sent: string[] = []
    private readonly listeners = new Map<string, Fire[]>()
    constructor(readonly at: number) {}
    send(message: string): void {
      this.sent.push(message)
      if (message === 'ping' && this.answers) this.fire('message', { data: 'pong' })
    }
    answers = true
    close(): void {
      this.readyState = 3
    }
    addEventListener(type: string, listener: Fire): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
    }
    removeEventListener(): void {}
    fire(type: string, event: object = {}): void {
      for (const listener of this.listeners.get(type) ?? []) listener(event)
    }
    accept(): void {
      this.readyState = 1
      this.fire('open')
      this.fire('message', { data: '{"t":"ready"}' })
    }
    end(code = 1006, reason = ''): void {
      if (this.readyState === 3) return
      this.readyState = 3
      this.fire('close', { code, reason })
    }
  }
  let controls: Control[]
  let relay: (control: Control) => void
  let links: RelayLink[]
  let budget: ReturnType<typeof createDialBudget>
  let online: () => void

  const start = async (): Promise<RelayLink> => {
    const link = createRelayLink({
      base: 'ws://relay', hostToken: mint(32), pace: budget.control, acceptLeg: () => undefined,
      createSocket: () => {
        const control = new Control(Date.now())
        controls.push(control)
        setTimeout(() => relay(control), 50)
        return control as unknown as SocketSurface
      },
    })
    links.push(link)
    await link.start()
    return link
  }
  beforeEach(() => {
    controls = []
    links = []
    budget = createDialBudget()
    relay = control => control.accept()
    vi.stubGlobal('addEventListener', (_type: string, listener: () => void) => (online = listener))
    vi.stubGlobal('removeEventListener', () => undefined)
  })
  afterEach(() => {
    for (const link of links) link.stop()
  })
  const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  const dialsOf = async (work: () => Promise<unknown>): Promise<number> => {
    const before = controls.length
    await work()
    return controls.length - before
  }

  it('dials once for a day that nothing disturbs', async () => {
    const link = await start()
    await pass(24 * HOUR)
    expect([controls.length, link.state]).toEqual([1, 'online'])
  })

  it.each([
    ['the relay fails', (control: Control) => control.end()],
    ['each connection is accepted and closed at once', (control: Control) => { control.accept(); control.end() }],
    ['each connection is cut after 30 s', (control: Control) => { control.accept(); setTimeout(() => control.end(), 30 * SECOND) }],
    ['the relay never answers', () => undefined],
  ])('dials at most 22 times in the first hour and 16 in each later one when %s', async (_what, does) => {
    relay = does
    await start()
    const first = await dialsOf(() => pass(HOUR))
    expect(first).toBeGreaterThan(12)
    expect(first).toBeLessThanOrEqual(22)
    expect(await dialsOf(() => pass(HOUR))).toBeLessThanOrEqual(16)
  })

  it('dials nothing on no network, and soon when it is back', async () => {
    await start()
    await pass(MINUTE)
    offline()
    controls[0]!.end()
    expect(await dialsOf(() => pass(10 * HOUR))).toBe(0)
    vi.unstubAllGlobals()
    online()
    expect(await dialsOf(() => pass(3 * SECOND))).toBe(1)
    expect(links[0]!.state).toBe('online')
  })

  it('dials at most 60 times when the network comes and goes every 5 s', async () => {
    relay = control => control.end()
    await start()
    const dials = await dialsOf(async () => {
      for (let at = 0; at < HOUR; at += 5 * SECOND) {
        online()
        await pass(5 * SECOND)
      }
    })
    expect(dials).toBeGreaterThan(20)
    expect(dials).toBeLessThanOrEqual(60)
  })

  it('waits as long as the relay asks, also when it is pressed or the network is back', async () => {
    relay = control => { control.fire('open'); control.end(4005, 'retry=400') }
    const link = await start()
    await pass(50)
    expect(await dialsOf(async () => {
      for (let at = 0; at < 395; at += 5) {
        link.retry()
        online()
        await pass(5 * SECOND)
      }
    })).toBe(0)
    expect(link.state).toBe('unreachable')
    relay = control => control.accept()
    await pass(30 * SECOND)
    expect([controls.length, link.state]).toEqual([2, 'online'])
  })

  it.each(['', 'retry=0', 'retry=601', 'retry=9999', 'later'])('waits five minutes for a reason it cannot read: "%s"', async reason => {
    relay = control => { control.fire('open'); control.end(4005, reason) }
    await start()
    await pass(299 * SECOND)
    expect(controls).toHaveLength(1)
    await pass(2 * SECOND)
    expect(controls).toHaveLength(2)
  })

  it('begins anew only after one that stood for a minute', async () => {
    relay = control => control.end()
    await start()
    await pass(10 * MINUTE)
    relay = control => control.accept()
    await pass(6 * MINUTE)
    controls.at(-1)!.end()
    expect(await dialsOf(() => pass(1_300))).toBe(1)
  })

  it('is back after a relay that started again, not all of them at once', async () => {
    for (let index = 0; index < 20; index += 1) {
      budget = createDialBudget()
      await start()
    }
    await pass(2 * MINUTE)
    const from = Date.now()
    for (const control of controls) control.end()
    expect(await dialsOf(() => pass(2 * MINUTE))).toBe(20)
    const waits = controls.slice(20).map(({ at }) => at - from)
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(800)
    expect(Math.max(...waits)).toBeLessThanOrEqual(1_200)
    expect(new Set(waits).size).toBeGreaterThan(10)
  })

  it('finds out after a sleep that the connection is dead, and dials once', async () => {
    const link = await start()
    await pass(2 * MINUTE)
    controls[0]!.answers = false
    vi.setSystemTime(Date.now() + 5 * HOUR)
    expect(await dialsOf(() => pass(MINUTE))).toBe(1)
    expect(link.state).toBe('online')
  })

  it('leaves one that answers after a sleep alone', async () => {
    await start()
    await pass(2 * MINUTE)
    vi.setSystemTime(Date.now() + 5 * HOUR)
    expect(await dialsOf(() => pass(10 * MINUTE))).toBe(0)
  })

  it('dials for somebody who presses all the time at most 10 times in 10 minutes, and not twice in 5 s', async () => {
    relay = control => control.end()
    const link = await start()
    await pass(10 * MINUTE)
    const before = controls.length
    for (let at = 0; at < 10 * MINUTE; at += SECOND) {
      link.retry()
      await pass(SECOND)
    }
    const times = controls.slice(before).map(({ at }) => at)
    // Ten, and those that come by themselves.
    expect(times.length).toBeLessThanOrEqual(14)
    expect(Math.min(...times.slice(1).map((at, index) => at - times[index]!))).toBeGreaterThanOrEqual(5 * SECOND)
  })

  it('that is turned off and on again and again dials at most once a minute', async () => {
    const dials = await dialsOf(async () => {
      for (let at = 0; at < HOUR; at += 10 * SECOND) {
        const link = await start()
        await pass(10 * SECOND)
        link.stop()
      }
    })
    expect(dials).toBeLessThanOrEqual(66)
  })
})
