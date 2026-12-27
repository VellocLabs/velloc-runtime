/**
 * Contract: the one connection to a sharer (F-47), made when something needs
 * it and closed once nothing has for a while. Checks and every stream share
 * it. Nothing is resumed: what was in progress when it ended is over. The
 * sharer's offer is read whenever it comes and handed to `onOffer`.
 *
 * Security: `hello` carries a random id made for this sharer and nothing else
 * of this device: no browser, build or machine name.
 */
import { connectRuntime, RuntimeConnectionClosedError, isRuntimeRequestError, type RuntimeConnection } from '../../runtimeClient'
import { SYS_PING_ROUTE, type RouteKey } from '../../runtimeProtocol'
import { createWebSocketTransport, type SocketSurface } from '../../runtimeTransport'
import { base64UrlDecode } from '../base64url'
import { ChannelFailure, openConsumerChannel } from '../channel'
import { MODEL_SHARE_OFFER_TOPIC, type ModelShareOffer } from '../wire'
import { readOffer } from './offerReader'
import { LinkError, failureOfClose, type LinkFailure } from './relayDial'

export type SharerIdentity = {
  credentialId: string
  deviceKey: CryptoKey
  sharerFingerprint: string
  clientId: string
}

export type SharerConnectionOptions = {
  /** A paired connection through the relay. Rejects with a `LinkError`. */
  dial(): Promise<SocketSurface>
  identity(): Promise<SharerIdentity>
  onOffer(offer: ModelShareOffer): void
  idleMs?: number
  welcomeTimeoutMs?: number
  offerTimeoutMs?: number
  aliveMs?: number
}

export type LiveConnection = {
  request(action: string, payload: unknown, options: { timeoutMs: number; signal?: AbortSignal }): Promise<unknown>
  /** Resolves when the sharer answers. */
  ping(): Promise<void>
  /**
   * Resolves when the sharer was heard a moment ago, or answers now. Also
   * while another request is under way: that one finds a dead connection.
   */
  ensureAlive(): Promise<void>
  /** The last offer, or the first one that is still to come. Rejects with a `LinkError`. */
  offer: Promise<ModelShareOffer>
  /** What an error of `request` means. */
  failureOf(error: unknown): LinkFailure
}

export type SharerConnection = {
  /** Runs `task` on the connection; `fresh` says that it was made for this task. */
  use<T>(task: (live: LiveConnection, fresh: boolean) => Promise<T>): Promise<T>
  close(): void
}

const IDLE_MS = 60_000
const WELCOME_TIMEOUT_MS = 10_000
/** The sharer may read its model lists first. */
const OFFER_TIMEOUT_MS = 20_000
const PING_TIMEOUT_MS = 10_000
/** Heard within this time, a connection is taken to be alive. */
const ALIVE_MS = 5_000

type Open = { live: LiveConnection; connection: RuntimeConnection; ended: boolean }

export function createSharerConnection(options: SharerConnectionOptions): SharerConnection {
  let current: Promise<Open> | null = null
  let users = 0
  let idle: ReturnType<typeof setTimeout> | undefined
  let closed = false

  const connect = async (): Promise<Open> => {
    const identity = await options.identity()
    const under = await options.dial()
    const { socket, handshake } = openConsumerChannel(under, {
      identity: {
        kind: 'credential',
        credentialId: base64UrlDecode(identity.credentialId)!,
        deviceKey: identity.deviceKey,
      },
      sharerFingerprint: base64UrlDecode(identity.sharerFingerprint)!,
    })
    let ending: LinkFailure | null = null
    // Before the transport's own listener, which is told no reason.
    socket.addEventListener('close', (event: CloseEvent) => (ending ??= failureOfClose(event)))
    const failureOf = (error: unknown): LinkFailure => {
      if (error instanceof LinkError) return error.failure
      if (error instanceof ChannelFailure) return failureOfClose({ code: error.code })
      if (ending) return ending
      if (error instanceof RuntimeConnectionClosedError && String(error.code).startsWith('protocol_')) return 'version_mismatch'
      if (isRuntimeRequestError(error) && (error.code === 'bad_payload' || error.code === 'unknown_route')) return 'version_mismatch'
      return 'sharer_offline'
    }
    let connection: RuntimeConnection
    try {
      await handshake
      connection = await connectRuntime({
        transport: createWebSocketTransport(socket, { binaryEncoding: 'native' }),
        client: { clientId: identity.clientId, kind: 'browser' },
        handshakeTimeoutMs: options.welcomeTimeoutMs ?? WELCOME_TIMEOUT_MS,
      })
    } catch (error) {
      socket.close(1000)
      throw new LinkError(failureOf(error))
    }

    let settle!: { resolve(offer: ModelShareOffer): void; reject(error: LinkError): void }
    const offer = new Promise<ModelShareOffer>((resolve, reject) => (settle = { resolve, reject }))
    offer.catch(() => undefined)
    let heardAt = Date.now()
    let asking = 0
    const late = setTimeout(() => settle.reject(new LinkError('sharer_offline')), options.offerTimeoutMs ?? OFFER_TIMEOUT_MS)
    const ask = async (route: RouteKey, payload: unknown, limits: { timeoutMs: number; signal?: AbortSignal }): Promise<unknown> => {
      asking += 1
      try {
        const answer = await connection.request(route, payload, limits)
        heardAt = Date.now()
        return answer
      } catch (error) {
        // One that no longer answers is not given to the next request.
        if (isRuntimeRequestError(error) && error.code === 'timeout') {
          open.ended = true
          connection.close()
        }
        throw error
      } finally {
        asking -= 1
      }
    }
    const ping = async (): Promise<void> => void (await ask(SYS_PING_ROUTE, { t: Date.now() }, { timeoutMs: PING_TIMEOUT_MS }))
    let trying: Promise<void> | null = null
    const open: Open = {
      connection,
      ended: false,
      live: {
        offer,
        failureOf,
        request: (action, payload, { timeoutMs, signal }) =>
          ask(`modelShare.${action}`, payload, { timeoutMs, ...(signal ? { signal } : {}) }),
        ping,
        ensureAlive: async () => {
          // Requests that start together share one answer.
          if (trying) return trying
          const quiet = Date.now() - heardAt >= (options.aliveMs ?? ALIVE_MS)
          // A ping would wait behind a long upload, and its timeout would end that request too.
          if (!open.ended && (!quiet || asking > 0)) return
          trying = ping().finally(() => (trying = null))
          return trying
        },
      },
    }
    connection.watchLinkState(state => {
      if (state.status !== 'closed') return
      open.ended = true
      clearTimeout(late)
      settle.reject(new LinkError(ending ?? 'sharer_offline'))
    })
    connection.subscribe(MODEL_SHARE_OFFER_TOPIC, event => {
      // A null says that something else changed, or that this device has no view of its own.
      if (event.payload === null) return
      clearTimeout(late)
      heardAt = Date.now()
      const read = readOffer(event.payload)
      if (!read) {
        const odd = new LinkError('version_mismatch')
        settle.reject(odd)
        open.live.offer = Promise.reject(odd)
        open.live.offer.catch(() => undefined)
        return
      }
      settle.resolve(read)
      // The first promise may have been given up already.
      open.live.offer = Promise.resolve(read)
      options.onOffer(read)
    })
    return open
  }

  const drop = (): void => {
    clearTimeout(idle)
    const ending = current
    current = null
    ending?.then(({ connection }) => connection.close(), () => undefined)
  }

  /** The connection there is, or a new one. */
  const obtain = async (): Promise<{ open: Open; fresh: boolean }> => {
    if (closed) throw new LinkError('sharer_offline')
    if (current) {
      const joined = current
      const open = await joined
      if (!open.ended) return { open, fresh: false }
      if (current === joined) current = null
      return obtain()
    }
    const made = connect()
    current = made
    try {
      return { open: await made, fresh: true }
    } catch (error) {
      if (current === made) current = null
      throw error
    }
  }

  return {
    async use(task) {
      users += 1
      clearTimeout(idle)
      try {
        const { open, fresh } = await obtain()
        return await task(open.live, fresh)
      } finally {
        users -= 1
        if (users === 0) idle = setTimeout(drop, options.idleMs ?? IDLE_MS)
      }
    },
    close() {
      closed = true
      drop()
    },
  }
}
