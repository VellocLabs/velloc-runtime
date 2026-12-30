import { describe, expect, it } from 'vitest'

import { inflateRaw } from '../../../browser/modelShare/channel/compression'
import {
  decodeClientFinish,
  decodeClientHello,
  decodeConsumerProof,
  decodeServerHello,
  decodeSharerProof,
  deriveHandshakeKeys,
  deriveRecordKeys,
  encodeClientFinish,
  encodeClientHello,
  encodeConsumerProof,
  encodeServerHelloOpen,
  encodeSharerProof,
  openPart,
  proveCode,
  provesCode,
  sealPart,
  sha256,
  sharedSecret,
  transcriptHash,
} from '../../../browser/modelShare/channel/handshake'
import { isSignedWith } from '../../../browser/deviceKey/deviceKey'
import { FLAG_COMPRESSED, createRecordOpener, createRecordSealer } from '../../../browser/modelShare/channel/records'
import { concatBytes } from '../../../browser/modelShare/bytes'
import { ephemeralFromVectors, hexBytes, scriptedConsumer, until, vectors } from './harness'

const sharerPublic = hexBytes(vectors.sharerKey.publicRaw)
const consumerPublic = hexBytes(vectors.consumerKey.publicRaw)

describe('channel vectors: the handshake', () => {
  it.each(vectors.handshakes.map(handshake => [handshake.mode, handshake] as const))('mode %s', async (_mode, recorded) => {
    const helloBytes = hexBytes(recorded.clientHello)
    const hello = decodeClientHello(helloBytes)!
    expect(hello).toEqual({
      mode: recorded.mode,
      id: hexBytes(recorded.id),
      ephemeralPublic: new Uint8Array(await crypto.subtle.exportKey('raw', (await ephemeralFromVectors('consumerEphemeral')).publicKey)),
      nonce: hexBytes(vectors.consumerNonce),
    })
    expect(encodeClientHello(hello)).toEqual(helloBytes)

    const answerBytes = hexBytes(recorded.serverHello)
    const answer = decodeServerHello(answerBytes)!
    expect(answer.nonce).toEqual(hexBytes(vectors.sharerNonce))
    expect(concatBytes(encodeServerHelloOpen(answer.ephemeralPublic, answer.nonce), answer.sealed)).toEqual(answerBytes)

    const secret = await sharedSecret((await ephemeralFromVectors('consumerEphemeral')).privateKey, answer.ephemeralPublic)
    expect(secret).toEqual(hexBytes(recorded.sharedSecret))
    expect(await sharedSecret((await ephemeralFromVectors('sharerEphemeral')).privateKey, hello.ephemeralPublic)).toEqual(secret)

    const before = await transcriptHash(helloBytes, answer.open)
    expect(before).toEqual(hexBytes(recorded.t0))
    const sealing = await deriveHandshakeKeys(secret, before, hexBytes(vectors.sharerKey.fingerprint))
    expect(sealing).toEqual({
      consumerToSharer: hexBytes(recorded.handshakeKeyConsumerToSharer),
      sharerToConsumer: hexBytes(recorded.handshakeKeySharerToConsumer),
    })

    const sharerProof = { publicKey: sharerPublic, signature: hexBytes(recorded.sharerSignature) }
    expect(decodeSharerProof((await openPart(sealing.sharerToConsumer, answer.sealed))!)).toEqual(sharerProof)
    expect(await sealPart(sealing.sharerToConsumer, encodeSharerProof(sharerProof))).toEqual(answer.sealed)
    expect(await sha256(sharerPublic)).toEqual(hexBytes(vectors.sharerKey.fingerprint))
    const signed = await transcriptHash(helloBytes, answer.open, sharerPublic)
    expect(signed).toEqual(hexBytes(recorded.t1))
    expect(await isSignedWith(sharerPublic, 'share-sharer-v2', sharerProof.signature, signed)).toBe(true)

    const transcript = await transcriptHash(helloBytes, answer.open, sharerPublic, sharerProof.signature)
    expect(transcript).toEqual(hexBytes(recorded.t2))
    expect(await deriveRecordKeys(secret, transcript)).toEqual({
      consumerToSharer: hexBytes(recorded.keyConsumerToSharer),
      sharerToConsumer: hexBytes(recorded.keySharerToConsumer),
    })

    const own = await transcriptHash(transcript, consumerPublic)
    expect(own).toEqual(hexBytes(recorded.t3))
    const finish = hexBytes(recorded.clientFinish)
    const sealed = decodeClientFinish(finish, recorded.mode)!
    expect(encodeClientFinish(sealed)).toEqual(finish)
    const proof = decodeConsumerProof((await openPart(sealing.consumerToSharer, sealed))!, recorded.mode)!
    expect(await sealPart(sealing.consumerToSharer, encodeConsumerProof(proof))).toEqual(sealed)
    expect(proof.signature).toEqual(hexBytes(recorded.consumerSignature))
    expect(await isSignedWith(consumerPublic, 'share-consumer-v2', proof.signature, own)).toBe(true)
    if (proof.mode === 1) {
      const code = hexBytes(vectors.redeemCode)
      expect(proof.publicKey).toEqual(consumerPublic)
      expect(proof.codeProof).toEqual(await proveCode(code, own))
      expect(await provesCode(code, proof.codeProof, own)).toBe(true)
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
