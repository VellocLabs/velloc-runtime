/**
 * Contract: the consumer's side of the model sharing channel (F-47). Wraps a
 * paired socket, proves this device to the sharer and gives back a socket
 * that carries the decrypted data.
 *
 * Security: the sharer is accepted only when its long-term key hashes to the
 * fingerprint held for it and it signed this handshake; a valid signature by
 * any other key is refused. Keys are passed in as CryptoKey objects and are
 * never stored, exported or logged here.
 */
import type { SocketSurface } from '../../runtimeTransport/webSocketTransport'
import { sameBytes } from '../bytes'
import {
  MODE_CREDENTIAL,
  MODE_REDEEM,
  decodeServerHello,
  deriveRecordKeys,
  encodeClientFinish,
  encodeClientHello,
  exportPublicKey,
  generateEphemeralKeyPair,
  importVerifyKey,
  redeemProof,
  sha256,
  sharedSecret,
  signTranscript,
  transcriptHash,
  verifyTranscript,
} from './handshake'
import {
  CLOSE_HANDSHAKE_FAILED,
  ChannelFailure,
  createSecureSocket,
  type ChannelOptions,
  type HandshakeDriver,
} from './secureSocket'

/** What this device proves itself with: its own key, or the redeem code of an invite on first use. */
export type ConsumerIdentity =
  | { kind: 'credential'; credentialId: Uint8Array; deviceKey: CryptoKey }
  | { kind: 'redeem'; inviteId: Uint8Array; redeemCode: Uint8Array }

/**
 * Fixed values in place of fresh ones.
 *
 * Security: for reproducible handshakes in tests only. A key pair or nonce
 * used for two connections can repeat record keys and nonces.
 */
export type HandshakeEntropy = { ephemeralKeyPair?: CryptoKeyPair; nonce?: Uint8Array }

export type ConsumerChannelInit = ChannelOptions & {
  identity: ConsumerIdentity
  /** SHA-256 of the sharer's long-term public key, as the invite gave it. */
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
      if (!sameBytes(await sha256(answer.longTermPublic), init.sharerFingerprint)) {
        throw new ChannelFailure(CLOSE_HANDSHAKE_FAILED)
      }
      const sharerKey = await importVerifyKey(answer.longTermPublic)
      const signed = await transcriptHash(hello, answer.unsigned)
      if (!(await verifyTranscript(sharerKey, answer.signature, signed))) {
        throw new ChannelFailure(CLOSE_HANDSHAKE_FAILED)
      }
      const transcript = await transcriptHash(hello, message)
      const secret = await sharedSecret(ephemeral.privateKey, answer.ephemeralPublic)
      const keys = await deriveRecordKeys(secret, transcript)
      secret.fill(0)
      const proof =
        identity.kind === 'credential'
          ? await signTranscript(identity.deviceKey, transcript)
          : await redeemProof(identity.redeemCode, transcript)
      send(encodeClientFinish(proof))
      return { send: keys.consumerToSharer, receive: keys.sharerToConsumer }
    },
  }

  const secure = createSecureSocket(socket, init, driver)
  return { socket: secure.socket, handshake: secure.opened }
}
