import { beforeAll, describe, expect, it, vi } from 'vitest'

import { createWebSocketTransport } from '../../../browser/runtimeTransport/webSocketTransport'
import type { Frame } from '../../../browser/runtimeProtocol'
import { fill, makeParty, openSession, quiet, startSession, until, type Party } from './harness'

let party: Party
beforeAll(async () => {
  party = await makeParty()
})

describe('channel handshake', () => {
  it.each(['credential', 'redeem'] as const)('opens both ends with a %s proof and tells the sharer who it is', async kind => {
    const session = startSession(party, { kind })
    expect(session.consumer.readyState).toBe(0)
    expect(session.sharer.readyState).toBe(0)
    const proven = await session.sharerHandshake
    await session.consumerHandshake
    expect(proven.mode).toBe(kind === 'credential' ? 0 : 1)
    expect(proven.id).toEqual(kind === 'credential' ? party.credentialId : party.inviteId)
    expect(proven.publicKey).toEqual(party.consumer.publicKey)
    expect(session.consumer.readyState).toBe(1)
    expect(session.sharer.readyState).toBe(1)
    expect(session.consumerSeen.opens).toBe(1)
    expect(session.sharerSeen.opens).toBe(1)
  })

  it('carries text and binary both ways, unchanged', async () => {
    const session = await openSession(party)
    const bytes = fill(300, 9)
    session.consumer.send('hello')
    session.consumer.send(bytes)
    session.sharer.send('')
    session.sharer.send(bytes.buffer.slice(0) as ArrayBuffer)
    await until(() => {
      expect(session.sharerSeen.messages).toHaveLength(2)
      expect(session.consumerSeen.messages).toHaveLength(2)
    })
    expect(session.sharerSeen.messages[0]).toBe('hello')
    expect(new Uint8Array(session.sharerSeen.messages[1] as ArrayBuffer)).toEqual(bytes)
    expect(session.consumerSeen.messages[0]).toBe('')
    expect(new Uint8Array(session.consumerSeen.messages[1] as ArrayBuffer)).toEqual(bytes)
  })

  it('puts nothing readable on the path', async () => {
    const session = await openSession(party)
    session.consumer.send('a secret that must not be seen')
    await until(() => expect(session.sharerSeen.messages).toHaveLength(1))
    const onPath = session.link.sent.consumer.map(message => Buffer.from(message as Uint8Array).toString('latin1')).join('')
    expect(onPath).not.toContain('secret')
    expect(session.link.sent.consumer.every(message => typeof message !== 'string')).toBe(true)
  })

  it.each(['credential', 'redeem'] as const)('shows neither computer\u2019s key on the path of a %s handshake', async kind => {
    const session = await openSession(party, { kind })
    const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
    const onPath = [...session.link.sent.consumer, ...session.link.sent.sharer].map(message => hex(message as Uint8Array)).join('|')
    expect(onPath).toContain(hex(kind === 'credential' ? party.credentialId : party.inviteId))
    for (const { publicKey } of [party.sharer, party.consumer]) {
      expect(onPath).not.toContain(hex(publicKey.slice(1, 33)))
      expect(onPath).not.toContain(hex(publicKey.slice(33)))
    }
    expect(onPath).not.toContain(hex(party.fingerprint))
  })

  it('refuses to send before it is open', () => {
    const session = startSession(party)
    expect(() => session.consumer.send('early')).toThrow()
  })

  it('closes with the handshake code when the other side stays silent', async () => {
    const session = startSession(party, {
      options: { handshakeTimeoutMs: 40 },
      tamper: () => [],
    })
    await until(() => {
      expect(session.consumerSeen.closes).toEqual([{ code: 4410, reason: '', wasClean: false }])
      expect(session.sharerSeen.closes).toEqual([{ code: 4410, reason: '', wasClean: false }])
    })
    await expect(session.consumerHandshake).rejects.toMatchObject({ code: 4410 })
    await expect(session.sharerHandshake).rejects.toMatchObject({ code: 4410 })
    expect(session.consumerSeen.opens).toBe(0)
  })

  it.each([1, 3])('answers a hello of version %i with the version code', async version => {
    const session = startSession(party, {
      tamper: (from, message, index) => {
        if (from !== 'consumer' || index !== 0) return [message]
        const changed = (message as Uint8Array).slice()
        changed[1] = version
        return [changed]
      },
    })
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(session.sharerSeen.closes[0].code).toBe(4413)
    await until(() => expect(session.consumerSeen.closes).toHaveLength(1))
    expect(session.consumerSeen.closes[0].code).toBe(4413)
    expect(session.link.sent.sharer).toHaveLength(0)
  })

  it('ignores the heartbeat answer at any time and refuses every other text', async () => {
    const session = startSession(party)
    session.link.inject('consumer', 'pong')
    session.link.inject('sharer', 'pong')
    await Promise.all([session.consumerHandshake, session.sharerHandshake])
    session.link.inject('consumer', 'pong')
    session.sharer.send('still here')
    await until(() => expect(session.consumerSeen.messages).toEqual(['still here']))
    session.link.inject('consumer', 'ping')
    await until(() => expect(session.consumerSeen.closes).toHaveLength(1))
    expect(session.consumerSeen.closes[0]).toMatchObject({ code: 4411, wasClean: false })
  })

  it('refuses a text message during the handshake with the handshake code', async () => {
    const session = startSession(party, { tamper: () => [] })
    session.link.inject('sharer', 'paired')
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(session.sharerSeen.closes[0].code).toBe(4410)
  })
})

describe('channel as a socket for the frame transport', () => {
  it('carries a frame queued before the handshake finished', async () => {
    const session = startSession(party)
    const fromConsumer = createWebSocketTransport(session.consumer)
    const atSharer = createWebSocketTransport(session.sharer)
    const frames: Frame[] = []
    atSharer.onFrame(frame => frames.push(frame))
    const frame: Frame = { kind: 'cancel', id: 'r1' }
    fromConsumer.send(frame)
    await until(() => expect(frames).toEqual([frame]))
    const closed: string[] = []
    atSharer.onClosed(reason => closed.push(reason))
    fromConsumer.close()
    await until(() => expect(closed).toEqual(['ws-1000']))
  })
})

describe('channel sending and closing', () => {
  it('delivers many sends in the order they were called, large and small mixed', async () => {
    const session = await openSession(party)
    const expected: string[] = []
    for (let index = 0; index < 60; index += 1) {
      const value = index % 3 === 0 ? `${index}:${'compressible '.repeat(4000)}` : `${index}:small`
      expected.push(value)
      session.consumer.send(value)
    }
    await until(() => expect(session.sharerSeen.messages).toHaveLength(60))
    expect(session.sharerSeen.messages).toEqual(expected)
  })

  it('compresses what shrinks and leaves the rest', async () => {
    const session = await openSession(party)
    const before = session.link.sent.consumer.length
    session.consumer.send('z'.repeat(50_000))
    session.consumer.send(crypto.getRandomValues(new Uint8Array(5000)))
    await until(() => expect(session.sharerSeen.messages).toHaveLength(2))
    const [packed, random] = session.link.sent.consumer.slice(before) as Uint8Array[]
    expect(packed.byteLength).toBeLessThan(2000)
    expect(random.byteLength).toBe(5000 + 18)
  })

  it('counts bytes still queued as buffered', async () => {
    const session = await openSession(party)
    session.consumer.send('q'.repeat(200_000))
    expect(session.consumer.bufferedAmount).toBe(200_000)
    await until(() => expect(session.sharerSeen.messages).toHaveLength(1))
    expect(session.consumer.bufferedAmount).toBe(0)
  })

  it('still delivers a send that is followed at once by a close, and reports a complete end', async () => {
    const session = await openSession(party)
    session.consumer.send('last words '.repeat(3000))
    session.consumer.close(1000, 'finished')
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(session.sharerSeen.messages).toEqual(['last words '.repeat(3000)])
    expect(session.sharerSeen.closes[0]).toEqual({ code: 1000, reason: 'finished', wasClean: true })
    expect(session.consumerSeen.closes).toHaveLength(1)
    expect(session.consumerSeen.closes[0].code).toBe(1000)
  })

  it('never hands the reason of a close to the socket underneath', async () => {
    const session = await openSession(party)
    session.consumer.close(4420, 'quota used up')
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(session.sharerSeen.closes[0]).toEqual({ code: 4420, reason: 'quota used up', wasClean: true })
    expect(session.link.consumer.closeCode).toBe(4420)
    expect(session.link.consumer.closeExtra).toEqual([])
  })

  it('reports a connection that ends without a final record as cut off, whatever the code', async () => {
    const session = await openSession(party)
    session.sharer.send('part one')
    await until(() => expect(session.consumerSeen.messages).toHaveLength(1))
    session.link.cut(1000)
    await until(() => expect(session.consumerSeen.closes).toHaveLength(1))
    expect(session.consumerSeen.closes[0]).toEqual({ code: 1000, reason: '', wasClean: false })
  })

  it('reports a cut when the path drops the last records and closes cleanly', async () => {
    let dropping = false
    const session = await openSession(party, { tamper: (from, message) => (dropping && from === 'sharer' ? [] : [message]) })
    session.sharer.send('kept')
    await until(() => expect(session.consumerSeen.messages).toEqual(['kept']))
    dropping = true
    session.sharer.send('dropped')
    session.sharer.close(1000, 'all sent')
    await until(() => expect(session.consumerSeen.closes).toHaveLength(1))
    expect(session.consumerSeen.messages).toEqual(['kept'])
    expect(session.consumerSeen.closes[0]).toEqual({ code: 1000, reason: '', wasClean: false })
  })

  it('sends and delivers nothing after a close', async () => {
    const session = await openSession(party)
    const sentBefore = session.link.sent.consumer.length
    session.sharer.send('in flight')
    session.consumer.close()
    session.consumer.send('too late')
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    await quiet()
    expect(session.consumerSeen.messages).toEqual([])
    expect(session.sharerSeen.messages).toEqual([])
    // Only the final record left after the close was called.
    expect(session.link.sent.consumer.length).toBe(sentBefore + 1)
    expect(session.consumer.readyState).toBe(3)
  })

  it('keeps going when a listener throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const session = await openSession(party)
      const later: unknown[] = []
      session.sharer.addEventListener('message', () => {
        throw new Error('listener broke')
      })
      session.sharer.addEventListener('message', event => later.push((event as MessageEvent).data))
      session.consumer.send('one')
      session.consumer.send('two')
      session.consumer.close()
      await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
      expect(later).toEqual(['one', 'two'])
      expect(session.sharerSeen.closes[0].wasClean).toBe(true)
      expect(logged).toHaveBeenCalledTimes(2)
    } finally {
      logged.mockRestore()
    }
  })

  it('closes the socket underneath even when it does not take the code', async () => {
    const session = await openSession(party)
    const under = session.link.consumer
    const close = under.close.bind(under)
    under.close = (code?: number, ...extra: unknown[]): void => {
      if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) throw new Error('InvalidAccessError')
      close(code, ...extra)
    }
    session.consumer.close(1001)
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(under.readyState).toBe(3)
    expect(session.sharerSeen.closes[0]).toMatchObject({ code: 1000, wasClean: true })
  })

  it('refuses data too large for one record', async () => {
    const session = await openSession(party)
    expect(() => session.consumer.send(new Uint8Array(16 * 1024 * 1024))).toThrow(RangeError)
    session.consumer.send('fine')
    await until(() => expect(session.sharerSeen.messages).toEqual(['fine']))
  })
})
