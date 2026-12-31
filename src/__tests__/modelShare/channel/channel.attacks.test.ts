import { beforeAll, describe, expect, it } from 'vitest'

import { signedMessage } from '../../../browser/deviceKey/deviceKey'
import { acceptSharerChannel } from '../../../browser/modelShare/channel'
import {
  MODE_CREDENTIAL,
  MODE_REDEEM,
  decodeServerHello,
  deriveHandshakeKeys,
  encodeClientHello,
  exportPublicKey,
  generateEphemeralKeyPair,
  openPart,
  sharedSecret,
  transcriptHash,
} from '../../../browser/modelShare/channel/handshake'
import { Link, lookupFor, makeParty, openSession, quiet, startSession, until, type Party, type Session, type Wired } from './harness'

let party: Party
let other: Party
beforeAll(async () => {
  party = await makeParty()
  other = await makeParty()
})

/** Nothing was delivered at either end and the sharer never took the consumer for proven. */
async function expectRefused(session: Session): Promise<void> {
  await until(() => {
    expect(session.sharerSeen.closes).toHaveLength(1)
    expect(session.consumerSeen.closes).toHaveLength(1)
  })
  await quiet(20)
  expect(session.sharerSeen.opens).toBe(0)
  expect(session.sharerSeen.messages).toEqual([])
  expect(session.consumerSeen.messages).toEqual([])
  expect(session.sharerSeen.closes[0].wasClean).toBe(false)
  expect(session.consumerSeen.closes[0].wasClean).toBe(false)
}

const flipped = (message: Wired, at: number): Uint8Array => {
  const changed = (message as Uint8Array).slice()
  changed[at] ^= 0x01
  return changed
}

describe('someone in the middle of the handshake', () => {
  it('cannot answer in the sharer\u2019s place with a key of their own', async () => {
    const session = startSession(party, { sharerKey: other.sharer })
    await until(() => expect(session.consumerSeen.closes).toHaveLength(1))
    expect(session.consumerSeen.closes[0]).toEqual({ code: 4410, reason: '', wasClean: false })
    expect(session.consumerSeen.opens).toBe(0)
    // The consumer gave no proof to the stranger.
    expect(session.link.sent.consumer).toHaveLength(1)
  })

  it('is refused when the consumer holds another fingerprint, though the signature is valid', async () => {
    const session = startSession(party, { fingerprint: other.fingerprint })
    await until(() => expect(session.consumerSeen.closes).toHaveLength(1))
    expect(session.consumerSeen.closes[0].code).toBe(4410)
    expect(session.link.sent.consumer).toHaveLength(1)
  })

  it.each([
    ['the consumer\u2019s ephemeral key', 'consumer', 0, 4 + 16 + 10],
    ['the sharer\u2019s ephemeral key', 'sharer', 0, 1 + 10],
    ['the sharer\u2019s sealed key', 'sharer', 0, 98 + 10],
    ['the sharer\u2019s sealed signature', 'sharer', 0, 98 + 65 + 10],
  ] as const)('cannot swap %s', async (_name, side, index, at) => {
    const session = startSession(party, {
      tamper: (from, message, n) => [from === side && n === index ? flipped(message, at) : message],
    })
    await expectRefused(session)
    expect(session.consumerSeen.opens).toBe(0)
  })

  it('cannot change any byte of the hello', async () => {
    const length = 4 + 16 + 65 + 32
    const positions = new Set([1, 2, 3, length - 2, length - 1])
    for (let at = 0; at < length; at += 5) positions.add(at)
    for (const at of positions) {
      const session = startSession(party, {
        tamper: (from, message, n) => [from === 'consumer' && n === 0 ? flipped(message, at) : message],
      })
      await expectRefused(session)
    }
  })

  it('cannot change any byte of the answer', async () => {
    for (let at = 0; at < 243; at += 9) {
      const session = startSession(party, {
        tamper: (from, message, n) => [from === 'sharer' && n === 0 ? flipped(message, at) : message],
      })
      await expectRefused(session)
      expect(session.consumerSeen.closes[0].code).toBe(4410)
    }
  })

  it.each(['credential', 'redeem'] as const)('cannot change any byte of the %s proof', async kind => {
    const length = kind === 'credential' ? 81 : 178
    for (let at = 0; at < length; at += 6) {
      const session = startSession(party, {
        kind,
        tamper: (from, message, n) => [from === 'consumer' && n === 1 ? flipped(message, at) : message],
      })
      await expectRefused(session)
      expect(session.sharerSeen.closes[0].code).toBe(4410)
    }
  })

  it.each([
    ['a hello cut short', 'consumer', 0, (m: Uint8Array) => m.slice(0, -1)],
    ['a hello with a byte too many', 'consumer', 0, (m: Uint8Array) => Uint8Array.of(...m, 0)],
    ['an answer cut short', 'sharer', 0, (m: Uint8Array) => m.slice(0, -1)],
    ['an answer with a byte too many', 'sharer', 0, (m: Uint8Array) => Uint8Array.of(...m, 0)],
    ['a proof cut short', 'consumer', 1, (m: Uint8Array) => m.slice(0, -1)],
    ['a proof with a byte too many', 'consumer', 1, (m: Uint8Array) => Uint8Array.of(...m, 0)],
    ['an empty message', 'consumer', 0, () => new Uint8Array(0)],
  ] as const)('is refused with %s', async (_name, side, index, change) => {
    const session = startSession(party, {
      tamper: (from, message, n) => [from === side && n === index ? change(message as Uint8Array) : message],
    })
    await expectRefused(session)
    expect(session.sharerSeen.closes[0].code).toBe(4410)
  })

  it('cannot replay a recorded answer to the consumer', async () => {
    const first = await openSession(party)
    const [answer] = first.link.sent.sharer
    const replay = startSession(party, { tamper: (from, message) => (from === 'sharer' ? [] : [message]) })
    replay.link.inject('consumer', answer)
    await until(() => expect(replay.consumerSeen.closes).toHaveLength(1))
    expect(replay.consumerSeen.closes[0]).toEqual({ code: 4410, reason: '', wasClean: false })
    expect(replay.consumerSeen.opens).toBe(0)
    // No proof went out for an answer that was not made for this hello.
    expect(replay.link.sent.consumer).toHaveLength(1)
  })

  it('cannot replay a recorded handshake to the sharer', async () => {
    const first = await openSession(party)
    const [hello, finish] = first.link.sent.consumer
    const replay = startSession(party, { tamper: (from, message) => (from === 'consumer' ? [] : [message]) })
    replay.link.inject('sharer', hello)
    replay.link.inject('sharer', finish)
    await until(() => expect(replay.sharerSeen.closes).toHaveLength(1))
    expect(replay.sharerSeen.closes[0].code).toBe(4410)
    expect(replay.sharerSeen.opens).toBe(0)
  })

  it('cannot use a proof with the wrong secret', async () => {
    const wrongKey = startSession(party, { identity: { kind: 'credential', credentialId: party.credentialId, key: other.consumer } })
    await expectRefused(wrongKey)
    const wrongCode = startSession(party, { identity: { kind: 'redeem', key: party.consumer, inviteId: party.inviteId, redeemCode: other.fingerprint.slice(0, 16) } })
    await expectRefused(wrongCode)
  })

  it('cannot take a place for somebody else\u2019s key, though they hold the invite', async () => {
    const { publicKey } = party.consumer
    for (const sign of [other.consumer.sign, async () => new Uint8Array(64)]) {
      const session = startSession(party, {
        identity: { kind: 'redeem', key: { publicKey, sign }, inviteId: party.inviteId, redeemCode: party.redeemCode },
      })
      await expectRefused(session)
      expect(session.sharerSeen.closes[0].code).toBe(4410)
    }
  })

  it('cannot use what a key signed for something else', async () => {
    const { publicKey, sign } = party.consumer
    for (const purpose of ['share-sharer-v2', 'share-slip-v1'] as const) {
      const session = startSession(party, {
        identity: { kind: 'credential', credentialId: party.credentialId, key: { publicKey, sign: (_purpose, message) => sign(purpose, message) } },
      })
      await expectRefused(session)
    }
  })

  it.each([MODE_CREDENTIAL, MODE_REDEEM] as const)('learns nothing about the sharer by dialling without an invite (mode %i)', async mode => {
    const link = new Link()
    acceptSharerChannel(link.sharer.surface, { key: party.sharer, lookup: lookupFor(party) }).handshake.catch(() => undefined)
    const own = await generateEphemeralKeyPair()
    const hello = encodeClientHello({
      mode, id: mode === MODE_CREDENTIAL ? party.credentialId : party.inviteId,
      ephemeralPublic: await exportPublicKey(own.publicKey), nonce: new Uint8Array(32),
    })
    link.inject('sharer', hello)
    await until(() => expect(link.sent.sharer).toHaveLength(1))
    const answer = decodeServerHello(link.sent.sharer[0] as Uint8Array)!
    const secret = await sharedSecret(own.privateKey, answer.ephemeralPublic)
    const before = await transcriptHash(hello, answer.open)
    const opens = async (fingerprint: Uint8Array): Promise<boolean> =>
      (await openPart((await deriveHandshakeKeys(secret, before, fingerprint)).sharerToConsumer, answer.sealed)) !== null
    expect(await opens(new Uint8Array(32))).toBe(false)
    expect(await opens(other.fingerprint)).toBe(false)
    expect(await opens(party.fingerprint)).toBe(true)
  })

  it('has a signature that says what it is for', () => {
    expect(new TextDecoder().decode(signedMessage('share-consumer-v2', Uint8Array.of(65)))).toBe('velloc-share-consumer-v2\nA')
    expect(new TextDecoder().decode(signedMessage('share-sharer-v2', Uint8Array.of(65)))).toBe('velloc-share-sharer-v2\nA')
  })
})

describe('a side that is not yet proven', () => {
  const never = (): Promise<null> => new Promise(() => undefined)

  it('cannot make the other hold messages without end', async () => {
    const session = startSession(party, { lookup: never })
    await until(() => expect(session.link.sent.consumer).toHaveLength(1))
    for (let index = 0; index < 1100; index += 1) session.link.inject('sharer', Uint8Array.of(0x10, index & 255))
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(session.sharerSeen.closes[0]).toEqual({ code: 4410, reason: '', wasClean: false })
    expect(session.sharerSeen.opens).toBe(0)
  })

  it('cannot make the other hold more than one record\u2019s worth of bytes', async () => {
    const session = startSession(party, { lookup: never })
    await until(() => expect(session.link.sent.consumer).toHaveLength(1))
    for (let index = 0; index < 3; index += 1) session.link.inject('sharer', new Uint8Array(7 * 1024 * 1024))
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(session.sharerSeen.closes[0].code).toBe(4410)
  }, 20_000)

  it('is refused at once for a message longer than a record may be', async () => {
    const session = startSession(party, { lookup: never })
    session.link.inject('sharer', new Uint8Array(16 * 1024 * 1024 + 18))
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(session.sharerSeen.closes[0].code).toBe(4410)
  }, 20_000)

  it('may still send its first records straight after its proof', async () => {
    const session = startSession(party)
    await session.consumerHandshake
    for (let index = 0; index < 200; index += 1) session.consumer.send(`early ${index}`)
    await until(() => expect(session.sharerSeen.messages).toHaveLength(200))
    expect(session.sharerSeen.messages[199]).toBe('early 199')
    expect(session.sharerSeen.closes).toHaveLength(0)
  })
})

describe('an id the sharer does not know', () => {

  it.each(['credential', 'redeem'] as const)('looks from outside like a wrong %s proof', async kind => {
    const unknown = startSession(party, { kind, lookup: () => null })
    await expectRefused(unknown)
    const wrong = startSession(party, {
      kind,
      tamper: (from, message, n) => [from === 'consumer' && n === 1 ? flipped(message, 5) : message],
    })
    await expectRefused(wrong)
    const proofLength = kind === 'credential' ? 81 : 178
    // The answer is given, and the refusal comes only after the proof, in both cases.
    expect(unknown.link.events).toEqual([
      'consumer sent 117',
      'sharer sent 243',
      `consumer sent ${proofLength}`,
      'sharer closed 4410',
    ])
    expect(wrong.link.events).toEqual(unknown.link.events)
  })

  it('is answered and then held until the proof or the time limit', async () => {
    const session = startSession(party, {
      lookup: () => null,
      options: { handshakeTimeoutMs: 1500 },
      tamper: (from, message, n) => (from === 'consumer' && n === 1 ? [] : [message]),
    })
    await until(() => expect(session.link.sent.sharer).toHaveLength(1))
    await quiet(200)
    expect(session.sharerSeen.closes).toHaveLength(0)
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(session.sharerSeen.closes[0].code).toBe(4410)
  })

  it('is what a lookup that fails amounts to', async () => {
    const session = startSession(party, {
      lookup: () => {
        throw new Error('store unavailable')
      },
    })
    await expectRefused(session)
    expect(session.link.events).toEqual(['consumer sent 117', 'sharer sent 243', 'consumer sent 81', 'sharer closed 4410'])
  })

  it('is what a secret of the wrong kind amounts to', async () => {
    const session = startSession(party, {
      kind: 'redeem',
      lookup: () => ({ kind: 'deviceKey', publicKey: party.consumer.publicKey }),
    })
    await expectRefused(session)
  })
})

describe('someone in the middle after the handshake', () => {
  const recordsFromSharer = async (
    change: (records: Uint8Array[]) => Wired[],
  ): Promise<Session> => {
    const held: Uint8Array[] = []
    let holding = false
    const session = await openSession(party, {
      tamper: (from, message) => {
        if (from !== 'sharer' || !holding || typeof message === 'string') return [message]
        held.push(message)
        return []
      },
    })
    holding = true
    for (const value of ['one', 'two', 'three']) session.sharer.send(value)
    await until(() => expect(held).toHaveLength(3))
    holding = false
    for (const message of change([...held])) session.link.inject('consumer', message)
    return session
  }

  const expectBroken = async (session: Session, delivered: string[]): Promise<void> => {
    await until(() => expect(session.consumerSeen.closes).toHaveLength(1))
    expect(session.consumerSeen.closes[0]).toEqual({ code: 4411, reason: '', wasClean: false })
    expect(session.consumerSeen.messages).toEqual(delivered)
    await until(() => expect(session.sharerSeen.closes).toHaveLength(1))
    expect(session.sharerSeen.closes[0].code).toBe(4411)
  }

  it('passes records on untouched', async () => {
    const session = await recordsFromSharer(records => records)
    await until(() => expect(session.consumerSeen.messages).toEqual(['one', 'two', 'three']))
  })

  it('cannot drop a record', async () => {
    await expectBroken(await recordsFromSharer(([one, , three]) => [one, three]), ['one'])
  })

  it('cannot repeat a record', async () => {
    await expectBroken(await recordsFromSharer(([one, two]) => [one, one, two]), ['one'])
  })

  it('cannot reorder records', async () => {
    await expectBroken(await recordsFromSharer(([one, two, three]) => [two, one, three]), [])
  })

  it('cannot cut a record short', async () => {
    await expectBroken(await recordsFromSharer(([one, two]) => [one, two.slice(0, two.byteLength - 1)]), ['one'])
  })

  it('cannot change a byte of a record, the flags included', async () => {
    for (const at of [1, 2, 10]) {
      await expectBroken(await recordsFromSharer(([one]) => [flipped(one, at)]), [])
    }
  })

  it('cannot send a record of its own, readable or not', async () => {
    await expectBroken(await recordsFromSharer(() => [Uint8Array.of(0x10, 0, 1, 2, 3)]), [])
    await expectBroken(await recordsFromSharer(() => [new TextEncoder().encode('plain text')]), [])
    await expectBroken(await recordsFromSharer(() => ['plain text']), [])
  })

  it('cannot turn a record round and send it back', async () => {
    const session = await openSession(party)
    const before = session.link.sent.consumer.length
    session.consumer.send('mine')
    await until(() => expect(session.sharerSeen.messages).toEqual(['mine']))
    session.link.inject('consumer', session.link.sent.consumer[before])
    await until(() => expect(session.consumerSeen.closes).toHaveLength(1))
    expect(session.consumerSeen.closes[0].code).toBe(4411)
    expect(session.consumerSeen.messages).toEqual([])
  })
})
