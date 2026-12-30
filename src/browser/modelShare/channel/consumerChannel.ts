/**
 * Contract: the consumer's side of the model sharing channel (F-47). Wraps a
 * paired socket, proves this computer to the sharer and gives back a socket
 * that carries the decrypted data.
 *
 * Security: the sharer is accepted only when its key hashes to the fingerprint
 * held for it and it signed this handshake; a valid signature by any other key
 * is refused, and nothing of this computer's identity is sent before. The key
 * signs where it is kept and is never stored, exported or logged here.
 */
import type { SocketSurface } from '../../runtimeTransport/webSocketTransport'
import { isSignedWith, type DeviceKey } from '../../deviceKey/deviceKey'
import { sameBytes } from '../bytes'
import {
  MODE_CREDENTIAL,
  MODE_REDEEM,
  decodeServerHello,
  decodeSharerProof,
  deriveHandshakeKeys,
  deriveRecordKeys,
  encodeClientFinish,
  encodeClientHello,
  encodeConsumerProof,
  exportPublicKey,
  generateEphemeralKeyPair,
  openPart,
  proveCode,
  sealPart,
  sha256,
  sharedSecret,
  transcriptHash,
} from './handshake'
import {
  CLOSE_HANDSHAKE_FAILED,
  ChannelFailure,
  createSecureSocket,
  type ChannelOptions,
  type HandshakeDriver,
} from './secureSocket'

/** What this computer proves: that it is the one with `key`, and on first use that it holds the invite. */
export type ConsumerIdentity = { key: Pick<DeviceKey, 'publicKey' | 'sign'> } & (
  | { kind: 'credential'; credentialId: Uint8Array }
  | { kind: 'redeem'; inviteId: Uint8Array; redeemCode: Uint8Array }
)

/**
 * Fixed values in place of fresh ones.
 *
 * Security: for reproducible handshakes in tests only. A key pair or nonce
 * used for two connections can repeat record keys and nonces.
 */
export type HandshakeEntropy = { ephemeralKeyPair?: CryptoKeyPair; nonce?: Uint8Array }

export type ConsumerChannelInit = ChannelOptions & {
  identity: ConsumerIdentity
  /** SHA-256 of the sharer's public key, as the invite gave it. */
  sharerFingerprint: Uint8Array
}

export type ConsumerChannel = { socket: SocketSurface; handshake: Promise<void> }

export function openConsumerChannel(socket: SocketSurface, init: ConsumerChannelInit): ConsumerChannel {
  return openConsumerChannelWith(socket, init, {})
}

/** `openConsumerChannel` with the handshake's random values given. Tests only: see `HandshakeEntropy`. */
export function openConsumerChannelWith(
  socket: SocketSurface,
  init: ConsumerChannelInit,
  entropy: HandshakeEntropy,
): ConsumerChannel {
  const { identity } = init
  let ephemeral: CryptoKeyPair | null = null
  let hello: Uint8Array | null = null
  let disposed = false

  const driver: HandshakeDriver = {
    dispose() {
      disposed = true
      ephemeral = null
      hello = null
    },
    async start(send) {
      const keyPair = entropy.ephemeralKeyPair ?? (await generateEphemeralKeyPair())
      const first = encodeClientHello({
        mode: identity.kind === 'credential' ? MODE_CREDENTIAL : MODE_REDEEM,
        id: identity.kind === 'credential' ? identity.credentialId : identity.inviteId,
        ephemeralPublic: await exportPublicKey(keyPair.publicKey),
        nonce: entropy.nonce ?? crypto.getRandomValues(new Uint8Array(32)),
      })
      // A channel that closed meanwhile keeps nothing of the handshake.
      if (disposed) return
      ephemeral = keyPair
      hello = first
      send(first)
    },
    async receive(message, send) {
      const answer = decodeServerHello(message)
      if (!answer || !hello || !ephemeral) throw new ChannelFailure(CLOSE_HANDSHAKE_FAILED)
      const secret = await sharedSecret(ephemeral.privateKey, answer.ephemeralPublic)
      const sealing = await deriveHandshakeKeys(secret, await transcriptHash(hello, answer.open), init.sharerFingerprint)
      const opened = await openPart(sealing.sharerToConsumer, answer.sealed)
      const sharer = opened && decodeSharerProof(opened)
      if (!sharer || !sameBytes(await sha256(sharer.publicKey), init.sharerFingerprint)) {
        throw new ChannelFailure(CLOSE_HANDSHAKE_FAILED)
      }
      const signed = await transcriptHash(hello, answer.open, sharer.publicKey)
      if (!(await isSignedWith(sharer.publicKey, 'share-sharer-v2', sharer.signature, signed))) {
        throw new ChannelFailure(CLOSE_HANDSHAKE_FAILED)
      }
      const transcript = await transcriptHash(hello, answer.open, sharer.publicKey, sharer.signature)
      const keys = await deriveRecordKeys(secret, transcript)
      secret.fill(0)
      const { publicKey } = identity.key
      const own = await transcriptHash(transcript, publicKey)
      const signature = await identity.key.sign('share-consumer-v2', own)
      const proof = encodeConsumerProof(
        identity.kind === 'credential'
          ? { mode: MODE_CREDENTIAL, signature }
          : { mode: MODE_REDEEM, publicKey, codeProof: await proveCode(identity.redeemCode, own), signature },
      )
      send(encodeClientFinish(await sealPart(sealing.consumerToSharer, proof)))
      return { send: keys.consumerToSharer, receive: keys.sharerToConsumer }
    },
  }

  const secure = createSecureSocket(socket, init, driver)
  return { socket: secure.socket, handshake: secure.opened }
}
