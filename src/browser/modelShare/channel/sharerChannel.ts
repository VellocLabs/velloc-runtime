/**
 * Contract: the sharer's side of the model sharing channel (F-47). Wraps one
 * paired leg, proves the sharer to the consumer, and reports which credential
 * or invite the consumer proved. The caller applies its limits to that id.
 *
 * Security: an id the lookup does not know is answered like a known one and
 * refused only after the consumer's proof arrived, with the same close code
 * as a wrong proof, so the two cannot be told apart from outside. The
 * long-term key is used only to sign this handshake and is never stored,
 * exported or logged here.
 */
import type { SocketSurface } from '../../runtimeTransport/webSocketTransport'
import { concatBytes } from '../bytes'
import {
  CHANNEL_VERSION,
  MODE_CREDENTIAL,
  clientHelloVersion,
  decodeClientFinish,
  decodeClientHello,
  deriveRecordKeys,
  encodeServerHelloUnsigned,
  exportPublicKey,
  generateEphemeralKeyPair,
  importVerifyKey,
  sharedSecret,
  signTranscript,
  transcriptHash,
  verifyRedeemProof,
  verifyTranscript,
  type ChannelMode,
  type ClientHello,
} from './handshake'
import {
  CLOSE_HANDSHAKE_FAILED,
  CLOSE_VERSION_UNSUPPORTED,
  ChannelFailure,
  createSecureSocket,
  type ChannelOptions,
  type HandshakeDriver,
} from './secureSocket'

/** What the sharer checks a consumer's proof against. */
export type PeerSecret = { kind: 'deviceKey'; publicKey: CryptoKey } | { kind: 'redeemCode'; code: Uint8Array }

export type SharerChannelInit = ChannelOptions & {
  /** ECDSA P-256; the public half must be exportable. */
  longTermKey: CryptoKeyPair
  /**
   * The secret for a credential id (mode 0) or an invite id (mode 1), or null
   * when there is none: unknown, cancelled, full or past its use-by time. A
   * lookup that throws counts as null.
   */
  lookup(mode: ChannelMode, id: Uint8Array): Promise<PeerSecret | null> | PeerSecret | null
}

export type ProvenPeer = { mode: ChannelMode; id: Uint8Array }

export type SharerChannel = { socket: SocketSurface; handshake: Promise<ProvenPeer> }

export function acceptSharerChannel(socket: SocketSurface, init: SharerChannelInit): SharerChannel {
  let pending: {
    hello: ClientHello
    secret: PeerSecret | null
    transcript: Uint8Array
    ephemeralPrivate: CryptoKey
    /** Stand-ins checked in place of a secret there is none of, so every proof costs the same. */
    decoyKey: CryptoKey
    decoyCode: Uint8Array
  } | null = null
  let proven: ProvenPeer | null = null
  let disposed = false

  const proofHolds = async (proof: Uint8Array): Promise<boolean> => {
    const { hello, secret, transcript, decoyKey, decoyCode } = pending!
    if (hello.mode === MODE_CREDENTIAL) {
      const known = secret?.kind === 'deviceKey'
      const holds = await verifyTranscript(known ? secret.publicKey : decoyKey, proof, transcript)
      return known && holds
    }
    const known = secret?.kind === 'redeemCode'
    const holds = await verifyRedeemProof(known ? secret.code : decoyCode, proof, transcript)
    return known && holds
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
        const secret = await secretFor(hello)
        const ephemeral = await generateEphemeralKeyPair()
        const longTermPublic = await exportPublicKey(init.longTermKey.publicKey)
        const unsigned = encodeServerHelloUnsigned(
          longTermPublic,
          await exportPublicKey(ephemeral.publicKey),
          crypto.getRandomValues(new Uint8Array(32)),
        )
        const signature = await signTranscript(init.longTermKey.privateKey, await transcriptHash(message, unsigned))
        const answer = concatBytes(unsigned, signature)
        const awaiting = {
          hello,
          secret,
          transcript: await transcriptHash(message, answer),
          ephemeralPrivate: ephemeral.privateKey,
          decoyKey: await importVerifyKey(longTermPublic),
          decoyCode: crypto.getRandomValues(new Uint8Array(16)),
        }
        // A channel that closed meanwhile keeps nothing of the handshake.
        if (disposed) return null
        pending = awaiting
        send(answer)
        return null
      }
      const proof = decodeClientFinish(message, pending.hello.mode)
      if (!proof || !(await proofHolds(proof))) throw new ChannelFailure(CLOSE_HANDSHAKE_FAILED)
      const secret = await sharedSecret(pending.ephemeralPrivate, pending.hello.ephemeralPublic)
      const keys = await deriveRecordKeys(secret, pending.transcript)
      secret.fill(0)
      proven = { mode: pending.hello.mode, id: pending.hello.id }
      return { send: keys.sharerToConsumer, receive: keys.consumerToSharer }
    },
  }

  const secure = createSecureSocket(socket, init, driver)
  const handshake = secure.opened.then(() => proven!)
  handshake.catch(() => undefined)
  return { socket: secure.socket, handshake }
}
