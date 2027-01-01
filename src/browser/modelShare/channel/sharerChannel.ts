/**
 * Contract: the sharer's side of the model sharing channel (F-47). Wraps one
 * paired leg, proves the sharer to the consumer, and reports which credential
 * or invite the consumer proved and which key. The caller applies its limits
 * to that id.
 *
 * Security: an id the lookup does not know is answered like a known one and
 * refused only after the consumer's proof arrived, with the same close code
 * as a wrong proof, so the two cannot be told apart from outside. At a redeem
 * both the invite's code and the key the consumer names have to be proven. The
 * sharer's key signs where it is kept and is never stored, exported or logged
 * here.
 */
import type { SocketSurface } from '../../runtimeTransport/webSocketTransport'
import { isSignedWith, type DeviceKey } from '../../deviceKey/deviceKey'
import { concatBytes } from '../bytes'
import {
  CHANNEL_VERSION,
  MODE_REDEEM,
  clientHelloVersion,
  decodeClientFinish,
  decodeClientHello,
  decodeConsumerProof,
  deriveHandshakeKeys,
  deriveRecordKeys,
  encodeServerHelloOpen,
  encodeSharerProof,
  exportPublicKey,
  generateEphemeralKeyPair,
  openPart,
  provesCode,
  sealPart,
  sha256,
  sharedSecret,
  transcriptHash,
  type ChannelMode,
  type ClientHello,
  type TwoKeys,
} from './handshake'
import {
  CLOSE_HANDSHAKE_FAILED,
  CLOSE_VERSION_UNSUPPORTED,
  ChannelFailure,
  createSecureSocket,
  type ChannelOptions,
  type HandshakeDriver,
} from './secureSocket'

/** What the sharer checks a consumer's proof against. `publicKey`: the raw point. */
export type PeerSecret = { kind: 'deviceKey'; publicKey: Uint8Array } | { kind: 'redeemCode'; code: Uint8Array }

export type SharerChannelInit = ChannelOptions & {
  key: Pick<DeviceKey, 'publicKey' | 'sign'>
  /**
   * The secret for a credential id (mode 0) or an invite id (mode 1), or null
   * when there is none: unknown, cancelled or past its use-by time. A lookup
   * that throws counts as null.
   */
  lookup(mode: ChannelMode, id: Uint8Array): Promise<PeerSecret | null> | PeerSecret | null
  /** Whether no code opens this invite for now. Asked again when a proof came, as others may have been at it meanwhile. */
  isShut?(id: Uint8Array): boolean
  /** Somebody gave a wrong code for this invite, which the lookup knows and which was not shut. */
  onWrongCode?(id: Uint8Array): void
}

/** `publicKey`: the consumer's, which signed this handshake. */
export type ProvenPeer = { mode: ChannelMode; id: Uint8Array; publicKey: Uint8Array }

export type SharerChannel = { socket: SocketSurface; handshake: Promise<ProvenPeer> }

export function acceptSharerChannel(socket: SocketSurface, init: SharerChannelInit): SharerChannel {
  let pending: {
    hello: ClientHello
    secret: PeerSecret | null
    transcript: Uint8Array
    finishKey: Uint8Array
    recordKeys: TwoKeys
    /** Stands in for a code there is none of, so every proof costs the same. */
    decoyCode: Uint8Array
  } | null = null
  let proven: ProvenPeer | null = null
  let disposed = false

  /** The key the consumer proved to have, or null when any part of the proof does not hold. */
  const provenKey = async (sealed: Uint8Array): Promise<Uint8Array | null> => {
    const { hello, secret, transcript, finishKey, decoyCode } = pending!
    const opened = await openPart(finishKey, sealed)
    const proof = opened && decodeConsumerProof(opened, hello.mode)
    if (!proof) return null
    if (proof.mode === MODE_REDEEM) {
      const known = secret?.kind === 'redeemCode'
      const signed = await transcriptHash(transcript, proof.publicKey)
      const hasCode = await provesCode(known ? secret.code : decoyCode, proof.codeProof, signed)
      const hasKey = await isSignedWith(proof.publicKey, 'share-consumer-v2', proof.signature, signed)
      if (known && init.isShut?.(hello.id)) return null
      if (known && !hasCode) init.onWrongCode?.(hello.id)
      return known && hasCode && hasKey ? proof.publicKey : null
    }
    const known = secret?.kind === 'deviceKey'
    const publicKey = known ? secret.publicKey : init.key.publicKey
    const signed = await transcriptHash(transcript, publicKey)
    const hasKey = await isSignedWith(publicKey, 'share-consumer-v2', proof.signature, signed)
    return known && hasKey ? publicKey : null
  }

  const secretFor = async (hello: ClientHello): Promise<PeerSecret | null> => {
    try {
      return await init.lookup(hello.mode, hello.id)
    } catch {
      return null
    }
  }

  const driver: HandshakeDriver = {
    dispose() {
      disposed = true
      pending = null
    },
    async receive(message, send) {
      if (!pending) {
        const version = clientHelloVersion(message)
        if (version !== null && version !== CHANNEL_VERSION) throw new ChannelFailure(CLOSE_VERSION_UNSUPPORTED)
        const hello = decodeClientHello(message)
        if (!hello) throw new ChannelFailure(CLOSE_HANDSHAKE_FAILED)
        const peerSecret = await secretFor(hello)
        const ephemeral = await generateEphemeralKeyPair()
        const open = encodeServerHelloOpen(
          await exportPublicKey(ephemeral.publicKey),
          crypto.getRandomValues(new Uint8Array(32)),
        )
        const secret = await sharedSecret(ephemeral.privateKey, hello.ephemeralPublic)
        const { publicKey } = init.key
        const sealing = await deriveHandshakeKeys(secret, await transcriptHash(message, open), await sha256(publicKey))
        const signature = await init.key.sign('share-sharer-v2', await transcriptHash(message, open, publicKey))
        const sealed = await sealPart(sealing.sharerToConsumer, encodeSharerProof({ publicKey, signature }))
        const transcript = await transcriptHash(message, open, publicKey, signature)
        const awaiting = {
          hello,
          secret: peerSecret,
          transcript,
          finishKey: sealing.consumerToSharer,
          recordKeys: await deriveRecordKeys(secret, transcript),
          decoyCode: crypto.getRandomValues(new Uint8Array(16)),
        }
        secret.fill(0)
        // A channel that closed meanwhile keeps nothing of the handshake.
        if (disposed) return null
        pending = awaiting
        send(concatBytes(open, sealed))
        return null
      }
      const { hello, recordKeys } = pending
      const sealed = decodeClientFinish(message, hello.mode)
      const publicKey = sealed && (await provenKey(sealed))
      if (!publicKey) throw new ChannelFailure(CLOSE_HANDSHAKE_FAILED)
      proven = { mode: hello.mode, id: hello.id, publicKey }
      return { send: recordKeys.sharerToConsumer, receive: recordKeys.consumerToSharer }
    },
  }

  const secure = createSecureSocket(socket, init, driver)
  const handshake = secure.opened.then(() => proven!)
  handshake.catch(() => undefined)
  return { socket: secure.socket, handshake }
}
