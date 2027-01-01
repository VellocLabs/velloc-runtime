import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SharedModelExchange } from '../../../models/drivers/sharedModelStream'
import type { DriverStreamEvent } from '../../../models/drivers/driverTypes'
import { failureEvent, type SharedFailure } from '../../../browser/modelShare/consumer/failures'
import type { ShareHistory, SlipNote } from '../../../browser/modelShare/bill/history'
import { RELAY_BEAT_MS } from '../../../browser/modelShare/relayBeat'
import { KEY_FAILURES } from '../../../browser/modelShare/consumer/sharedProvidersState'
import { SHARE_REFUSALS, SHARE_STREAM_FAILURES } from '../../../browser/modelShare/wire'
import { TopicBroker } from '../../../browser/runtimeHub/TopicBroker'
import { revoke } from '../../../browser/modelShare/sharer/people'
import { classifyProviderConnectivityIssue, ProviderApiError } from '../../../utils/providerConnectivity'
import { isSharedFailureTitle } from '../../../utils/sharedProviderIssue'
import { sharedFailureOf } from '../../../utils/sharedProviderFailure'
import { quiet, until } from '../channel/harness'
import { setPaused, textDelta, usageDelta } from '../sharer/fixtures'
import { MODEL_ROW, addShared, consumerRig, sharerRig, type ConsumerRig, type SharerRig } from './rig'

let sharer: SharerRig
let consumer: ConsumerRig
let id: string

beforeEach(async () => {
  sharer = await sharerRig()
  consumer = await consumerRig(sharer)
  id = await addShared(sharer, consumer)
})
afterEach(async () => {
  consumer.service.dispose()
  await sharer.dispose()
})

/** With a sharer who keeps no reply once its connection ended. */
const meetOneWhoKeepsNone = async (): Promise<void> => {
  consumer.service.dispose()
  await sharer.dispose()
  sharer = await sharerRig({ holdMs: 0 })
  consumer = await consumerRig(sharer)
  id = await addShared(sharer, consumer)
}

type Run = { answered: boolean; events: DriverStreamEvent[]; ended: Promise<void>; abort: AbortController; sent: string[] }
const ask = (row = MODEL_ROW, content = 'Hello', check?: SharedModelExchange['checkOutgoing']): Run => {
  const abort = new AbortController()
  const run: Run = { answered: false, events: [], abort, sent: [], ended: Promise.resolve() }
  run.ended = consumer.service.source.run({ providerId: id, model: row, messages: [{ role: 'user', content }] }, row, {
    signal: abort.signal,
    checkOutgoing: body => {
      run.sent.push(new TextDecoder().decode(body))
      check?.(body)
    },
    answered: () => { run.answered = true },
    push: events => void run.events.push(...events),
  })
  return run
}
const call = async (index = 0) => {
  await until(() => expect(sharer.provider.calls.length).toBeGreaterThan(index))
  return sharer.provider.calls[index]!
}
const failureOf = (run: Run) => {
  const last = run.events.at(-1)
  return last?.type === 'error' ? sharedFailureOf(last.message) : undefined
}
const status = () => consumer.store.get(id)!.status

describe('a request to a shared model', () => {
  it('is served by the sharer\u2019s provider and streams back', async () => {
    const run = ask()
    const upstream = await call()
    expect(upstream.payload).toMatchObject({ providerId: 'acme', messages: [{ role: 'user', content: 'Hello' }] })
    upstream.push([textDelta('Hi ')])
    await until(() => expect(run.events).toContainEqual({ type: 'text_delta', text: 'Hi ' }))
    upstream.push([textDelta('there'), usageDelta(10, 2)], true)
    await run.ended
    expect(run.events.filter(event => event.type === 'text_delta').map(event => (event as { text: string }).text).join('')).toBe('Hi there')
    expect(run.events.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 2 } })
    expect(status()).toBe('online')
  })

  it('is asked for once while its parts arrive', async () => {
    const run = ask()
    const upstream = await call()
    const words = ['One ', 'two ', 'three ', 'four ']
    upstream.push([textDelta(words[0]!)])
    const text = () => run.events.map(event => (event.type === 'text_delta' ? event.text : '')).join('')
    await until(() => expect(text()).toBe(words[0]))
    const sent = { consumer: 0, sharer: 0 }
    const link = sharer.relay.links.at(-1)!
    const pass = link.tamper
    link.tamper = (from, message, index) => {
      sent[from] += 1
      return pass ? pass(from, message, index) : [message]
    }
    for (const [index, word] of words.slice(1).entries()) {
      upstream.push([textDelta(word)])
      await until(() => expect(text()).toBe(words.slice(0, index + 2).join('')))
    }
    expect(sent).toEqual({ consumer: 0, sharer: 3 })
    upstream.push([usageDelta(10, 2)], true)
    await run.ended
    expect(run.events.at(-1)).toMatchObject({ type: 'finish' })
    expect(text()).toBe(words.join(''))
  })

  it('takes few messages however many pieces the provider writes', async () => {
    await sharer.dispose()
    consumer.service.dispose()
    sharer = await sharerRig({ relayedPartMs: 30_000, firstWordsMs: 30_000 })
    consumer = await consumerRig(sharer)
    id = await addShared(sharer, consumer)
    const run = ask()
    const upstream = await call()
    const sent = { consumer: 0, sharer: 0 }
    const link = sharer.relay.links.at(-1)!
    const pass = link.tamper
    link.tamper = (from, message, index) => {
      sent[from] += 1
      return pass ? pass(from, message, index) : [message]
    }
    for (let pieces = 0; pieces < 40; pieces += 1) {
      upstream.push([textDelta('x')])
      await quiet(10)
    }
    expect(sent).toEqual({ consumer: 0, sharer: 0 })
    upstream.push([usageDelta(10, 2)], true)
    await run.ended
    expect(run.events.map(event => (event.type === 'text_delta' ? event.text : '')).join('')).toBe('x'.repeat(40))
    await quiet(50)
    // The signature.
    expect(sent.consumer).toBe(1)
    // The reply, what is left of the allowance, and the answer to the signature.
    expect(sent.sharer).toBeLessThanOrEqual(3)
  })

  it('goes on however long the model is silent, and nothing but the relay is asked meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await sharer.dispose()
      consumer.service.dispose()
      sharer = await sharerRig()
      consumer = await consumerRig(sharer)
      id = await addShared(sharer, consumer)
      const run = ask()
      const upstream = await call()
      await until(() => expect(run.answered).toBe(true))
      const link = sharer.relay.links.at(-1)!
      const pass = link.tamper!
      const sent = { asked: 0, forwarded: 0 }
      link.tamper = (from, message, index) => {
        sent[message === 'ping' ? 'asked' : 'forwarded'] += 1
        return pass(from, message, index)
      }
      for (let beat = 0; beat < 7; beat += 1) {
        sharer.clock.ms += RELAY_BEAT_MS
        vi.advanceTimersByTime(RELAY_BEAT_MS)
        await quiet(5)
      }
      expect(sent.forwarded).toBe(0)
      expect(sent.asked).toBeGreaterThanOrEqual(6)
      upstream.push([textDelta('Done'), usageDelta(1, 1)], true)
      await run.ended
      expect(run.events.at(-1)?.type).toBe('finish')
    } finally {
      vi.useRealTimers()
    }
  })

  it('is whole once its text is, also when the provider closes later or the connection ends first', async () => {
    const run = ask()
    const upstream = await call()
    upstream.push([textDelta('Hi'), usageDelta(1, 1)])
    await until(() => expect(run.events.at(-1)?.type).toBe('finish'))
    upstream.push([], true)
    await run.ended
    expect(status()).toBe('online')

    const second = ask()
    ;(await call(1)).push([textDelta('Hi'), usageDelta(1, 1)])
    await until(() => expect(second.events.at(-1)?.type).toBe('finish'))
    sharer.relay.links.at(-1)!.cut()
    await second.ended
    expect(second.events.at(-1)?.type).toBe('finish')
  })

  it('fails at once when a part cannot be passed on', async () => {
    const ended = consumer.service.source.run({ providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content: 'Hello' }] }, MODEL_ROW, {
      signal: new AbortController().signal,
      checkOutgoing: () => undefined,
      answered: () => undefined,
      push: events => { if (events.some(event => event.type === 'text_delta')) throw new Error('cannot be restored') },
    })
    const upstream = await call()
    upstream.push([textDelta('Hi')])
    await ended
    await until(() => expect(upstream.cancelled).toBe(true))
  })

  it('is given up when nothing comes for very long, and the sharer is told', async () => {
    consumer.service.dispose()
    consumer = await consumerRig(sharer, { timeouts: { silentMs: 60 } })
    id = await addShared(sharer, consumer)
    const run = ask()
    const upstream = await call()
    await run.ended
    expect(failureOf(run)?.kind).toBe('sharer_offline')
    await until(() => expect(upstream.cancelled).toBe(true))
  })

  it('is given up as soon when all that comes is empty', async () => {
    consumer.service.dispose()
    consumer = await consumerRig(sharer, { timeouts: { silentMs: 400 } })
    id = await addShared(sharer, consumer)
    const publish = vi.spyOn(TopicBroker.prototype, 'publish')
    const run = ask()
    ;(await call()).push([textDelta('One')])
    await until(() => expect(run.events).toHaveLength(1))
    const at = publish.mock.calls.findIndex(([topic]) => topic.startsWith('modelShare/reply/'))
    const [topic, part] = publish.mock.calls[at]! as [string, { seq: number }]
    const broker = publish.mock.contexts[at] as TopicBroker
    let { seq } = part
    const empties = setInterval(() => broker.publish(topic, { ...part, seq: (seq += 1), chunks: [] }), 100)
    try {
      await run.ended
      expect(seq).toBeGreaterThan(part.seq)
      expect(failureOf(run)?.kind).toBe('sharer_offline')
    } finally {
      clearInterval(empties)
      publish.mockRestore()
    }
  })

  it('fails when a part of it was lost, and is never shown as whole', async () => {
    await meetOneWhoKeepsNone()
    const run = ask()
    const upstream = await call()
    upstream.push([textDelta('One')])
    await until(() => expect(run.events).toHaveLength(1))
    const publish = vi.spyOn(TopicBroker.prototype, 'publish').mockReturnValueOnce(0)
    upstream.push([textDelta('lost')])
    await until(() => expect(publish.mock.results.length).toBeGreaterThan(0))
    publish.mockRestore()
    upstream.push([usageDelta(10, 2)], true)
    await run.ended
    expect(failureOf(run)?.kind).toBe('sharer_offline')
    expect(run.events.some(event => event.type === 'finish')).toBe(false)
  })

  it('says nothing of this machine\u2019s provider, session or context', async () => {
    const run = ask()
    const upstream = await call()
    expect(Object.keys(JSON.parse(run.sent[0]!) as object).sort()).toEqual(['messages', 'row'])
    expect(run.sent[0]).not.toContain(id)
    upstream.push([usageDelta(1, 1)], true)
    await run.ended
  })

  it('is not sent when the check of what leaves refuses it', async () => {
    const run = ask(MODEL_ROW, 'secret', () => { throw new Error('still masked') })
    await expect(run.ended).rejects.toThrow('still masked')
    expect(sharer.provider.calls).toEqual([])
  })

  it('stops the sharer\u2019s request when it is cancelled', async () => {
    const run = ask()
    const upstream = await call()
    run.abort.abort()
    await run.ended
    await until(() => expect(upstream.cancelled).toBe(true))
    expect(run.events.some(event => event.type === 'error')).toBe(false)
  })
})

describe('a second request', () => {
  const answered = async (messages: object[], index: number): Promise<number> => {
    let bytes = 0
    const link = sharer.relay.links.at(-1)!
    const pass = link.tamper ?? ((_from, message) => [message])
    link.tamper = (from, message, at) => {
      if (from === 'consumer') bytes += typeof message === 'string' ? message.length : message.byteLength
      return pass(from, message, at)
    }
    const ended = consumer.service.source.run({ providerId: id, model: MODEL_ROW, messages } as never, MODEL_ROW, {
      signal: new AbortController().signal, checkOutgoing: () => undefined, answered: () => undefined, push: () => undefined,
    })
    const upstream = await call(index)
    expect(upstream.payload.messages).toEqual(messages)
    upstream.push([usageDelta(1, 1)], true)
    await ended
    link.tamper = pass
    return bytes
  }

  it('sends what changed through the channel, and the provider gets all of it', async () => {
    const first = [{ role: 'user', content: crypto.getRandomValues(new Uint8Array(20_000)).join() }]
    const whole = await answered(first, 0)
    const change = await answered([...first, { role: 'user', content: 'And now?' }], 1)
    expect(whole).toBeGreaterThan(20_000)
    expect(change).toBeLessThan(3_000)
  })

  it('is wanted whole by a sharer who took the access away in between', async () => {
    const first = [{ role: 'user', content: crypto.getRandomValues(new Uint8Array(20_000)).join() }]
    await answered(first, 0)
    const before = sharer.store.state
    await sharer.hub.change((state, ctx) => revoke(state, ctx, consumer.store.get(id)!.credentialId!))
    await until(() => expect(sharer.relay.links.at(-1)!.consumer.readyState).toBe(3))
    await sharer.store.change(() => ({ state: before, value: null }))

    let bytes = 0
    sharer.relay.onLink = link => {
      link.tamper = (from, message) => {
        if (from === 'consumer') bytes += typeof message === 'string' ? message.length : message.byteLength
        return [message]
      }
    }
    await answered([...first, { role: 'user', content: 'And now?' }], 1)
    expect(bytes).toBeGreaterThan(20_000)
  })
})

describe('requests of several conversations', () => {
  it('go out one after the other, while replies run side by side', async () => {
    await meetOneWhoKeepsNone()
    const link = sharer.relay.links.at(-1)!
    const pass = link.tamper ?? ((_from, message) => [message])
    link.tamper = (from, message, index) => (from === 'sharer' ? [] : pass(from, message, index))
    const [first, second] = [ask(MODEL_ROW, 'One'), ask(MODEL_ROW, 'Two')]
    await call(0)
    await quiet(30)
    expect(sharer.provider.calls).toHaveLength(1)
    link.cut()
    await first!.ended
    // The first got no answer; the second had not been sent and goes on a new connection.
    const upstream = await call(1)
    await until(() => expect(second!.answered).toBe(true))
    const third = ask(MODEL_ROW, 'Three')
    ;(await call(2)).push([textDelta('3'), usageDelta(1, 1)], true)
    await third.ended
    expect(third.events.at(-1)?.type).toBe('finish')
    upstream.push([textDelta('2'), usageDelta(1, 1)], true)
    await second!.ended
    expect(second!.events.at(-1)?.type).toBe('finish')
  })
})

describe('a reply that breaks off', () => {
  it('is an error, never a short answer', async () => {
    await meetOneWhoKeepsNone()
    const run = ask()
    const upstream = await call()
    upstream.push([textDelta('Half')])
    await until(() => expect(run.events.length).toBeGreaterThan(0))
    sharer.relay.links.at(-1)!.cut()
    await run.ended
    expect(failureOf(run)).toMatchObject({ kind: 'sharer_offline', sharer: 'Sam' })
    expect(run.events.some(event => event.type === 'finish')).toBe(false)
  })

  it('is not sent a second time', async () => {
    await meetOneWhoKeepsNone()
    const run = ask()
    await call()
    sharer.relay.links.at(-1)!.cut()
    await run.ended
    expect(sharer.provider.calls).toHaveLength(1)
  })
})

describe('a reply that breaks off at a sharer who keeps it for a while', () => {
  /** What the sharer noted of each slip it took: null when its own count says the same. */
  let notes: SlipNote[]
  const textOf = (run: Run): string => run.events.filter(event => event.type === 'text_delta').map(event => (event as { text: string }).text).join('')
  const begin = async (limits: Parameters<typeof sharerRig>[0] = {}): Promise<void> => {
    consumer.service.dispose()
    await sharer.dispose()
    notes = []
    const history: ShareHistory = {
      add: () => undefined, addUnsigned: () => undefined, settled: async () => undefined, close: async () => undefined,
      put: async (_created, rows) => (notes.push(...rows.map(({ note }) => note)), rows.length),
    }
    sharer = await sharerRig(limits, undefined, undefined, {}, { history })
    consumer = await consumerRig(sharer, { timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, resumeAgainMs: 10 } })
    id = await addShared(sharer, consumer)
    await until(() => expect(consumer.store.get(id)!.offer?.resumeSeconds).toBe((limits.holdMs ?? 60_000) / 1000))
  }
  beforeEach(() => begin())

  it('goes on over a new connection: nothing is asked of the provider again, and the one line gets its slip', async () => {
    const run = ask()
    const upstream = await call()
    upstream.push([textDelta('Half ')])
    await until(() => expect(textOf(run)).toBe('Half '))
    const dials = sharer.relay.urls.length
    sharer.relay.links.at(-1)!.cut()
    upstream.push([textDelta('and half'), usageDelta(10, 2)], true)
    await run.ended
    expect(textOf(run)).toBe('Half and half')
    expect(run.events.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 2 } })
    expect(run.events.some(event => event.type === 'error')).toBe(false)
    expect(sharer.provider.calls).toHaveLength(1)
    expect(upstream.cancelled).toBe(false)
    expect(sharer.relay.urls).toHaveLength(dials + 1)
    expect(status()).toBe('online')
    // What both sides counted of the reply is the same, though it came over two connections.
    await until(() => expect(notes).toEqual([null]))
    expect(consumer.store.get(id)!.bills.dispute ?? null).toBeNull()
  })

  it('goes on when the connection ends before the answer to its start came', async () => {
    const link = sharer.relay.links.at(-1)!
    const pass = link.tamper ?? ((_from, message) => [message])
    link.tamper = (from, message, index) => (from === 'sharer' ? [] : pass(from, message, index))
    const run = ask()
    const upstream = await call()
    link.cut()
    upstream.push([textDelta('Hi'), usageDelta(10, 2)], true)
    await run.ended
    expect(textOf(run)).toBe('Hi')
    expect(run.events.at(-1)?.type).toBe('finish')
    expect(sharer.provider.calls).toHaveLength(1)
  })

  it('has a part that was lost on its way sent again', async () => {
    const run = ask()
    const upstream = await call()
    upstream.push([textDelta('One')])
    await until(() => expect(run.events).toHaveLength(1))
    const publish = vi.spyOn(TopicBroker.prototype, 'publish').mockReturnValueOnce(0)
    upstream.push([textDelta(' lost')])
    await until(() => expect(publish.mock.results.length).toBeGreaterThan(0))
    publish.mockRestore()
    upstream.push([textDelta(' and found'), usageDelta(10, 2)], true)
    await run.ended
    expect(textOf(run)).toBe('One lost and found')
    expect(run.events.at(-1)?.type).toBe('finish')
    expect(sharer.provider.calls).toHaveLength(1)
  })

  it('is the error it was before when the sharer has the missing part no more, and the sharer stops', async () => {
    await begin({ keptBytes: 1 })
    const run = ask()
    const upstream = await call()
    upstream.push([textDelta('One')])
    await until(() => expect(run.events).toHaveLength(1))
    const publish = vi.spyOn(TopicBroker.prototype, 'publish').mockReturnValueOnce(0)
    upstream.push([textDelta(' lost')])
    await until(() => expect(publish.mock.results.length).toBeGreaterThan(0))
    publish.mockRestore()
    upstream.push([textDelta(' for good')])
    await run.ended
    expect(failureOf(run)?.kind).toBe('sharer_offline')
    expect(run.events.some(event => event.type === 'finish')).toBe(false)
    await until(() => expect(upstream.cancelled).toBe(true))
    expect(sharer.provider.calls).toHaveLength(1)
  })

  it('is that error, too, when the sharer is not reached again, without a wait for a try that would come too late', async () => {
    // The relay is not dialled for longer than that after a failure.
    await begin({ holdMs: 5_000 })
    const run = ask()
    const upstream = await call()
    upstream.push([textDelta('Half')])
    await until(() => expect(run.events.length).toBeGreaterThan(0))
    sharer.relay.sharerThere = false
    sharer.relay.links.at(-1)!.cut()
    await run.ended
    expect(failureOf(run)).toMatchObject({ kind: 'sharer_offline', sharer: 'Sam' })
    expect(run.events.some(event => event.type === 'finish')).toBe(false)
    expect(sharer.provider.calls).toHaveLength(1)
  })

  it('stops the sharer\u2019s request when it is cancelled after it went on', async () => {
    const run = ask()
    const upstream = await call()
    upstream.push([textDelta('Half')])
    await until(() => expect(textOf(run)).toBe('Half'))
    sharer.relay.links.at(-1)!.cut()
    upstream.push([textDelta(' more')])
    await until(() => expect(textOf(run)).toBe('Half more'))
    run.abort.abort()
    await run.ended
    await until(() => expect(upstream.cancelled).toBe(true))
    expect(run.events.some(event => event.type === 'error')).toBe(false)
  })

  it('stops the sharer\u2019s request when it is cancelled as its connection ends', async () => {
    const run = ask()
    const upstream = await call()
    upstream.push([textDelta('Half')])
    await until(() => expect(textOf(run)).toBe('Half'))
    run.abort.abort()
    sharer.relay.links.at(-1)!.cut()
    await run.ended
    await until(() => expect(upstream.cancelled).toBe(true))
    expect(run.events.some(event => event.type === 'error')).toBe(false)
  })

  it('is not asked for again when the sharer went silent: that is given up, and the sharer is told', async () => {
    consumer.service.dispose()
    consumer = await consumerRig(sharer, { timeouts: { silentMs: 60 } })
    id = await addShared(sharer, consumer)
    await until(() => expect(consumer.store.get(id)!.offer?.resumeSeconds).toBe(60))
    const run = ask()
    const upstream = await call()
    await run.ended
    expect(failureOf(run)?.kind).toBe('sharer_offline')
    await until(() => expect(upstream.cancelled).toBe(true))
  })
})

describe('a connection used again', () => {
  it('is asked for no second run when the answer to the start is lost', async () => {
    await meetOneWhoKeepsNone()
    const link = sharer.relay.links.at(-1)!
    const pass = link.tamper ?? ((_from, message) => [message])
    link.tamper = (from, message, index) => (from === 'sharer' ? [] : pass(from, message, index))
    const run = ask()
    await call()
    link.cut()
    await run.ended
    expect(failureOf(run)?.kind).toBe('sharer_offline')
    expect(sharer.provider.calls).toHaveLength(1)
  })

  it('is tried first when it has been quiet, and replaced when it is dead', async () => {
    consumer.service.dispose()
    consumer = await consumerRig(sharer, { timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, aliveMs: 0 } })
    id = await addShared(sharer, consumer)
    const link = sharer.relay.links.at(-1)!
    link.tamper = from => {
      if (from === 'consumer') link.cut()
      return []
    }
    const run = ask()
    ;(await call()).push([textDelta('Hi'), usageDelta(1, 1)], true)
    await run.ended
    expect(run.events.at(-1)?.type).toBe('finish')
    expect(sharer.relay.links.at(-1)).not.toBe(link)
    expect(sharer.provider.calls).toHaveLength(1)
  })

  it('is replaced for every request that starts at the same time', async () => {
    consumer.service.dispose()
    consumer = await consumerRig(sharer, { timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, aliveMs: 0 } })
    id = await addShared(sharer, consumer)
    const link = sharer.relay.links.at(-1)!
    link.tamper = from => {
      if (from === 'consumer') link.cut()
      return []
    }
    const runs = [ask(), ask()]
    for (const index of [0, 1]) (await call(index)).push([textDelta('Hi'), usageDelta(1, 1)], true)
    await Promise.all(runs.map(run => run.ended))
    expect(runs.map(run => run.events.at(-1)?.type)).toEqual(['finish', 'finish'])
    expect(sharer.provider.calls).toHaveLength(2)
  })

  it('is not tried while another request is under way on it', async () => {
    await meetOneWhoKeepsNone()
    consumer.service.dispose()
    consumer = await consumerRig(sharer, { timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, aliveMs: 0 } })
    id = await addShared(sharer, consumer)
    const link = sharer.relay.links.at(-1)!
    const pass = link.tamper ?? ((_from, message) => [message])
    const runs = [ask()]
    await until(() => expect(runs[0]!.answered).toBe(true))
    let asked = 0
    link.tamper = (from, message, index) => {
      if (message === 'ping') asked += 1
      return from === 'sharer' ? [] : pass(from, message, index)
    }
    runs.push(ask())
    await call(1)
    link.cut()
    await Promise.all(runs.map(run => run.ended))
    expect(asked).toBe(0)
    expect(sharer.relay.links.at(-1)).toBe(link)
  })

  it('is not said to be there by a check that could ask nobody', async () => {
    const run = ask()
    await until(() => expect(run.answered).toBe(true))
    const before = consumer.store.get(id)!
    sharer.clock.ms += 60_000
    await consumer.service.check(id)
    expect(consumer.store.get(id)).toMatchObject({ checkedAt: before.checkedAt, onlineAt: before.onlineAt })
    run.abort.abort()
    await run.ended
    await consumer.service.check(id)
    expect(consumer.store.get(id)!.checkedAt).toBe(sharer.clock.ms)
  })
})

describe('a refusal', () => {
  it('names the sharer the way this person calls them', async () => {
    consumer.entries.set(id, 'My friend')
    await sharer.hub.change(state => setPaused(state, consumer.store.get(id)!.credentialId!, true))
    const run = ask()
    await run.ended
    expect(failureOf(run)).toMatchObject({ kind: 'paused', sharer: 'My friend', model: 'Acme Large' })
    expect(status()).toBe('paused')
  })

  it('is told when the access was taken away', async () => {
    await sharer.hub.change((state, ctx) => revoke(state, ctx, consumer.store.get(id)!.credentialId!))
    const run = ask()
    await run.ended
    expect(failureOf(run)?.kind).toBe('stopped')
    expect(status()).toBe('stopped')
  })

  it('is told when the model is not shared any more, and leaves the provider online', async () => {
    const run = ask('A'.repeat(22))
    await run.ended
    expect(failureOf(run)?.kind).toBe('model_withdrawn')
    expect(status()).toBe('online')
  })

  it('is told when nobody answers', async () => {
    sharer.relay.links.at(-1)!.cut()
    await until(() => expect(sharer.hub.connected()).toEqual([]))
    sharer.relay.sharerThere = false
    const run = ask()
    await run.ended
    expect(failureOf(run)?.kind).toBe('sharer_offline')
    expect(status()).toBe('offline')
  })

  it('is not asked for when the request is larger than any sharer takes', async () => {
    const run = ask(MODEL_ROW, 'x'.repeat(12 * 1024 * 1024))
    await run.ended
    expect(failureOf(run)?.kind).toBe('too_large')
    expect(sharer.provider.calls).toEqual([])
  })

  it('replaces a connection that turns out to be dead, once', async () => {
    sharer.relay.links.at(-1)!.cut()
    await until(() => expect(sharer.hub.connected()).toEqual([]))
    const run = ask()
    ;(await call()).push([textDelta('Hi'), usageDelta(1, 1)], true)
    await run.ended
    expect(run.events.at(-1)?.type).toBe('finish')
  })
})

/** The sharer's side answers `action` with `handle` instead. */
const answering = (action: string, handle: () => Promise<unknown>): void => {
  const { registry } = sharer.hub
  const resolve = registry.resolve.bind(registry)
  vi.spyOn(registry, 'resolve').mockImplementation((cap, act) => {
    const entry = resolve(cap, act)
    return entry && act === action ? { ...entry, handle } : entry
  })
}

it('takes a sharer whose side came to grief over one request for busy, and still there', async () => {
  answering('streamStart', async () => { throw new Error('the disk is full') })
  const run = ask()
  await run.ended
  expect(failureOf(run)?.kind).toBe('busy')
  expect(status()).toBe('online')
})

it('keeps the connection of other conversations when a cancel is not answered in time', async () => {
  const other = ask(MODEL_ROW, 'Other')
  const upstream = await call()
  upstream.push([textDelta('One ')])
  await until(() => expect(other.events.length).toBeGreaterThan(0))
  answering('streamCancel', () => new Promise(() => undefined))
  const run = ask()
  ;(await call(1)).push([textDelta('Hi')])
  await until(() => expect(run.events.length).toBeGreaterThan(0))
  run.abort.abort()
  await run.ended
  await quiet(5_300)
  upstream.push([textDelta('two'), usageDelta(1, 1)], true)
  await other.ended
  expect(other.events.at(-1)?.type).toBe('finish')
  expect(sharer.relay.links.at(-1)!.consumer.readyState).toBe(1)
}, 15_000)

describe('every way a request can fail', () => {
  const failures = [
    ...SHARE_REFUSALS, ...SHARE_STREAM_FAILURES, 'relay_unreachable', 'sharer_offline', 'version_mismatch', 'direct_lost', ...KEY_FAILURES,
  ] as SharedFailure[]
  const issueOf = (failure: SharedFailure) => {
    const { message, httpStatus, verdict } = failureEvent(failure, { sharer: 'Sam_429 quota exceeded', offer: null })
    return { message, issue: classifyProviderConnectivityIssue(new ProviderApiError(message, { httpStatus, declared: verdict })) }
  }

  it.each(failures.filter(failure => failure !== 'context_too_long'))('%s reads back as a kind of its own words', failure => {
    const { message, issue } = issueOf(failure)
    const kind = sharedFailureOf(message)?.kind
    expect(kind).toBeDefined()
    expect(issue?.retryable).toBe(kind === 'busy' || kind === 'sharer_provider_failed')
    expect([issue?.code, isSharedFailureTitle(issue?.titleKey)]).toEqual(['shared_model_failed', true])
  })

  it('is not read from the text of another provider', () => {
    const { message } = failureEvent('revoked', { sharer: 'Sam', offer: null })
    const issue = classifyProviderConnectivityIssue(new ProviderApiError(message, { httpStatus: 503 }))
    expect(issue).toMatchObject({ kind: 'service', retryable: true })
    expect([issue?.code, isSharedFailureTitle(issue?.titleKey)]).toEqual([undefined, false])
  })

  it('has the engine compact a conversation that is too long', () => {
    expect(issueOf('context_too_long').message).toContain('context_length_exceeded')
  })
})
