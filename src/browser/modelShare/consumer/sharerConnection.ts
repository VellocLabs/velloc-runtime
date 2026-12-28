/**
 * Contract: the one connection to a sharer (F-47), made when something needs
 * it and closed once nothing has for a while. Checks and every stream share
 * it. Nothing is resumed: what was in progress when it ended is over. The
 * sharer's offer is read whenever it comes and handed to `onOffer`.
 *
 * It is made through the relay, which also carries what two computers need to
 * reach each other directly. When they do, everything new goes that way and
 * the first one is closed once nothing uses it. When they do not, or that way
 * is lost soon, the relay is used, and what comes later tries again beside it
 * from time to time without waiting for the outcome.
 *
 * Security: `hello` carries a random id made for this sharer and nothing else
 * of this device: no browser, build or machine name.
 */
import { connectRuntime, RuntimeConnectionClosedError, isRuntimeRequestError, type RuntimeConnection } from '../../runtimeClient'
import { SYS_PING_ROUTE, type RouteKey } from '../../runtimeProtocol'
import { createWebSocketTransport, type SocketSurface } from '../../runtimeTransport'
import { base64UrlDecode } from '../base64url'
import { ChannelFailure, openConsumerChannel } from '../channel'
import { MODEL_SHARE_DIRECT_ACTION, MODEL_SHARE_OFFER_TOPIC, type ModelShareOffer } from '../wire'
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
  /**
   * An open direct connection to the sharer, whom `exchange` gives this side's
   * description and gets theirs from. Rejects when there is none. Null: not wanted or not possible here.
   */
  openDirect?(): ((exchange: (offer: string) => Promise<unknown>) => Promise<SocketSurface>) | null
  /** Which way what comes next goes; null: not connected. */
  onWay?(way: LinkWay | null): void
  idleMs?: number
  welcomeTimeoutMs?: number
  offerTimeoutMs?: number
  aliveMs?: number
  headStartMs?: number
  directIdleMs?: number
  directRetryMs?: number
  directAnswerTimeoutMs?: number
}

export type LinkWay = 'relay' | 'direct'

export type LiveConnection = {
  way: LinkWay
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

/** What is used on it waits this long for the two computers to reach each other. */
const HEAD_START_MS = 5_000
/** A direct connection costs the relay nothing, and making it again takes longer. */
const DIRECT_IDLE_MS = 10 * 60_000
const DIRECT_RETRY_MS = 2 * 60_000
const DIRECT_STEADY_MS = 60_000
/** The sharer gathers their addresses first. */
const DIRECT_ANSWER_TIMEOUT_MS = 15_000

type Open = {
  live: LiveConnection
  connection: RuntimeConnection
  /** Has the sharer answer a description. No answer says nothing about this connection, which others may be using. */
  askDirect(offer: string): Promise<unknown>
  ended: boolean
  since: number
  users: number
  /** A direct connection took its place. */
  replaced: boolean
  /** A direct connection is being tried beside it. */
  reaching: boolean
  /** Settles when it is known which way to go, or the wait for that is over. */
  decided: Promise<void>
}

export function createSharerConnection(options: SharerConnectionOptions): SharerConnection {
  let current: Promise<Open> | null = null
  let users = 0
  let idle: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let noDirectBefore = 0
  /** The last try came to nothing, so nobody waits for the next one. */
  let doubtful = false

  const connect = async (way: LinkWay, dial: () => Promise<SocketSurface>): Promise<Open> => {
    const identity = await options.identity()
    const under = await dial()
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
    const ask = async (
      route: RouteKey, payload: unknown, limits: { timeoutMs: number; signal?: AbortSignal }, mayWait = false,
    ): Promise<unknown> => {
      asking += 1
      try {
        const answer = await connection.request(route, payload, limits)
        heardAt = Date.now()
        return answer
      } catch (error) {
        // One that no longer answers is not given to the next request.
        if (!mayWait && isRuntimeRequestError(error) && error.code === 'timeout') {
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
      askDirect: offered =>
        ask(`modelShare.${MODEL_SHARE_DIRECT_ACTION}`, { offer: offered }, { timeoutMs: options.directAnswerTimeoutMs ?? DIRECT_ANSWER_TIMEOUT_MS }, true),
      ended: false,
      since: Date.now(),
      users: 0,
      replaced: false,
      reaching: false,
      decided: Promise.resolve(),
      live: {
        way,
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
      onEnded(open)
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

  /** The connection `current` settled to, for what is told of it. */
  let shown: Open | null = null
  const show = (open: Open | null): void => {
    shown = open
    options.onWay?.(open?.live.way ?? null)
  }

  const drop = (): void => {
    clearTimeout(idle)
    const ending = current
    current = null
    ending?.then(({ connection }) => connection.close(), () => undefined)
  }

  const avoidDirect = (): void => {
    noDirectBefore = Date.now() + (options.directRetryMs ?? DIRECT_RETRY_MS)
    doubtful = true
  }

  function onEnded(open: Open): void {
    // Lost soon after it was made, and not closed here: the way between the two is not steady.
    if (open.live.way === 'direct' && shown === open && current && Date.now() - open.since < DIRECT_STEADY_MS) avoidDirect()
    if (shown === open) show(null)
  }

  /** Puts a direct connection in the place of `made`, whose requests in progress stay on it. */
  const replaceByDirect = async (made: Promise<Open>, relayed: Open): Promise<void> => {
    if (Date.now() < noDirectBefore || !options.openDirect?.()) return
    const welcome = await relayed.live.offer.then(offer => offer.direct, () => false)
    const reach = welcome && current === made ? options.openDirect() : null
    if (!reach) return
    let direct: Open
    try {
      direct = await connect('direct', () => reach(relayed.askDirect))
    } catch {
      // With the relay's connection gone nothing was learnt about this way.
      if (!relayed.ended) avoidDirect()
      return
    }
    // Dropped meanwhile, made anew, or no longer wanted.
    if (current !== made || !options.openDirect()) return direct.connection.close()
    current = Promise.resolve(direct)
    doubtful = false
    show(direct)
    relayed.replaced = true
    if (relayed.users === 0) relayed.connection.close()
    if (users === 0) restIdle()
  }

  const goDirect = async (made: Promise<Open>, open: Open): Promise<void> => {
    if (open.live.way === 'direct' || open.reaching || open.ended) return
    open.reaching = true
    await replaceByDirect(made, open).finally(() => (open.reaching = false))
  }

  const make = (): Promise<Open> => {
    const made: Promise<Open> = connect('relay', options.dial).then(open => {
      if (current !== made) return open
      show(open)
      const outcome = goDirect(made, open)
      if (doubtful) return open
      let timer: ReturnType<typeof setTimeout>
      const late = new Promise<void>(resolve => (timer = setTimeout(resolve, options.headStartMs ?? HEAD_START_MS)))
      open.decided = Promise.race([outcome, late]).finally(() => clearTimeout(timer))
      return open
    })
    return made
  }

  /** The connection there is, or a new one, with this use counted: one that nobody uses may be closed at any time. */
  const obtain = async (): Promise<{ open: Open; fresh: boolean }> => {
    for (let made = 0; ; ) {
      if (closed) throw new LinkError('sharer_offline')
      if (!current) made += 1
      const joined = (current ??= make())
      try {
        const open = await joined
        await open.decided
        // A second one that ended at once says why itself.
        if (current === joined && (!open.ended || made > 1)) {
          open.users += 1
          void goDirect(joined, open)
          return { open, fresh: made > 0 }
        }
      } catch (error) {
        if (current === joined) current = null
        throw error
      }
      // It ended, or a direct one took its place.
      if (current === joined) current = null
    }
  }

  function restIdle(): void {
    clearTimeout(idle)
    const direct = shown?.live.way === 'direct'
    idle = setTimeout(drop, direct ? (options.directIdleMs ?? DIRECT_IDLE_MS) : (options.idleMs ?? IDLE_MS))
  }

  return {
    async use(task) {
      users += 1
      clearTimeout(idle)
      try {
        const { open, fresh } = await obtain()
        try {
          return await task(open.live, fresh)
        } finally {
          open.users -= 1
          if (open.replaced && open.users === 0) open.connection.close()
        }
      } finally {
        users -= 1
        if (users === 0) restIdle()
      }
    },
    close() {
      closed = true
      drop()
    },
  }
}
