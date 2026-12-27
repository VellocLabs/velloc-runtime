import { describe, expect, it } from 'vitest'

import { inflateRaw } from '../../../browser/modelShare/channel/compression'
import {
  decodeClientFinish,
  decodeClientHello,
  decodeServerHello,
  deriveRecordKeys,
  encodeClientFinish,
  encodeClientHello,
  importVerifyKey,
  redeemProof,
  sha256,
  sharedSecret,
  transcriptHash,
  verifyTranscript,
} from '../../../browser/modelShare/channel/handshake'
import { FLAG_COMPRESSED, createRecordOpener, createRecordSealer } from '../../../browser/modelShare/channel/records'
import { ephemeralFromVectors, hexBytes, scriptedConsumer, until, vectors } from './harness'

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const

describe('channel vectors: the handshake', () => {
  it.each(vectors.handshakes.map(handshake => [handshake.mode, handshake] as const))('mode %s', async (_mode, recorded) => {
    const helloBytes = hexBytes(recorded.clientHello)
    const answerBytes = hexBytes(recorded.serverHello)

    const hello = decodeClientHello(helloBytes)
    expect(hello).toEqual({
      mode: recorded.mode,
      id: hexBytes(recorded.id),
      ephemeralPublic: new Uint8Array(await crypto.subtle.exportKey('raw', (await ephemeralFromVectors('consumerEphemeral')).publicKey)),
      nonce: hexBytes(vectors.consumerNonce),
    })
    expect(encodeClientHello(hello!)).toEqual(helloBytes)

    const answer = decodeServerHello(answerBytes)!
    expect(answer.longTermPublic).toEqual(hexBytes(vectors.sharerLongTerm.publicRaw))
    expect(answer.nonce).toEqual(hexBytes(vectors.sharerNonce))
    expect(await sha256(answer.longTermPublic)).toEqual(hexBytes(vectors.sharerLongTerm.fingerprint))

    const signed = await transcriptHash(helloBytes, answer.unsigned)
    expect(signed).toEqual(hexBytes(recorded.t1))
    expect(await verifyTranscript(await importVerifyKey(answer.longTermPublic), answer.signature, signed)).toBe(true)

    const transcript = await transcriptHash(helloBytes, answerBytes)
    expect(transcript).toEqual(hexBytes(recorded.t2))

    const consumerSide = await sharedSecret((await ephemeralFromVectors('consumerEphemeral')).privateKey, answer.ephemeralPublic)
    const sharerSide = await sharedSecret((await ephemeralFromVectors('sharerEphemeral')).privateKey, hello!.ephemeralPublic)
    expect(consumerSide).toEqual(hexBytes(recorded.sharedSecret))
    expect(sharerSide).toEqual(consumerSide)
    expect(await deriveRecordKeys(consumerSide, transcript)).toEqual({
      consumerToSharer: hexBytes(recorded.keyConsumerToSharer),
      sharerToConsumer: hexBytes(recorded.keySharerToConsumer),
    })

    const proof = decodeClientFinish(hexBytes(recorded.clientFinish), recorded.mode)!
    if (recorded.mode === 1) {
      const made = await redeemProof(hexBytes(vectors.redeemCode), transcript)
      expect(encodeClientFinish(made)).toEqual(hexBytes(recorded.clientFinish))
    } else {
      const deviceKey = await crypto.subtle.importKey('jwk', vectors.deviceKey.publicJwk, ECDSA, false, ['verify'])
      expect(await verifyTranscript(deviceKey, proof, transcript)).toBe(true)
    }
  })
})

describe('channel vectors: records', () => {
  it.each(['consumerToSharer', 'sharerToConsumer'] as const)('opens and seals the %s records', async direction => {
    const keyHex =
      direction === 'consumerToSharer'
        ? vectors.handshakes[1].keyConsumerToSharer
        : vectors.handshakes[1].keySharerToConsumer
    const records = vectors.records.filter(record => record.direction === direction)
    expect(records.length).toBeGreaterThan(2)
    const opener = await createRecordOpener(hexBytes(keyHex))
    const sealer = await createRecordSealer(hexBytes(keyHex))
    for (const recorded of records) {
      const opened = await opener.open(hexBytes(recorded.record))
      expect(opened?.flags).toBe(recorded.flags)
      expect(opened?.data).toEqual(hexBytes(recorded.sealedData))
      if (recorded.flags & FLAG_COMPRESSED) {
        const data = hexBytes(recorded.data)
        expect(await inflateRaw(opened!.data, data.byteLength)).toEqual({ ok: true, bytes: data })
      }
      expect(await sealer.seal(recorded.flags, hexBytes(recorded.sealedData))).toEqual(hexBytes(recorded.record))
    }
  })
})

describe('channel vectors: a consumer against the recorded sharer', () => {
  it('sends the recorded hello and proof, then reads the recorded records', async () => {
    const recorded = vectors.handshakes[1]
    const consumer = await scriptedConsumer()
    await until(() => expect(consumer.link.sent.consumer).toHaveLength(2))
    expect(consumer.link.sent.consumer[0]).toEqual(hexBytes(recorded.clientHello))
    expect(consumer.link.sent.consumer[1]).toEqual(hexBytes(recorded.clientFinish))

    const toConsumer = vectors.records.filter(record => record.direction === 'sharerToConsumer')
    for (const record of toConsumer) consumer.link.sharer.send(hexBytes(record.record))
    consumer.link.sharer.close(1000)
    await until(() => expect(consumer.seen.closes).toHaveLength(1))
    expect(consumer.seen.messages).toHaveLength(2)
    expect(consumer.seen.messages[0]).toBe(new TextDecoder().decode(hexBytes(toConsumer[0].data)))
    expect(new Uint8Array(consumer.seen.messages[1] as ArrayBuffer)).toEqual(hexBytes(toConsumer[1].data))
    expect(consumer.seen.closes[0]).toEqual({ code: 1000, reason: '', wasClean: true })
  })
})
