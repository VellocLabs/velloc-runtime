/**
 * Contract: the one connection to a sharer (F-47), made when something needs
 * it and closed once nothing has for a while. Checks and every stream share
 * it. Nothing is resumed: what was in progress when it ended is over. The
 * sharer's offer is read whenever it comes and handed to `onOffer`.
 *
 * It is made through the relay, which also carries what two computers need to
 * reach each other directly. When they do, everything new goes that way and
 * the first one is closed once nothing uses it. Nothing waits for that: what is
 * used takes the direct connection when there is one, and the relay otherwise.
 *
 * While `keep` says so, a direct connection is held without being used, and
 * made again in the background when it is lost. The relay's is never held.
 *
 * Security: `hello` carries a random id made for this sharer and nothing else
 * of this device: no browser, build or machine name.
 */
import { connectRuntime, RuntimeConnectionClosedError, isRuntimeRequestError, type RuntimeConnection } from '../../runtimeClient'
import { SYS_PING_ROUTE, type RouteKey } from '../../runtimeProtocol'
import { createWebSocketTransport, type SocketSurface } from '../../runtimeTransport'
import { RELAY_BEAT_MS, askRelay, watchRelay } from '../relayBeat'
import { base64UrlDecode } from '../base64url'
import type { DeviceKey } from '../../deviceKey/deviceKey'
import { ChannelFailure, openConsumerChannel } from '../channel'
import { MODEL_SHARE_DIRECT_ACTION, MODEL_SHARE_OFFER_TOPIC, modelShareReplyTopic, type ModelShareOffer } from '../wire'
import { readOffer } from './offerReader'
import { LinkError, failureOfClose, watchedKey, type LinkFailure } from './relayDial'

export type SharerIdentity = {
  credentialId: string
  key: DeviceKey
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
  /** Whether a direct connection is held although nothing uses it. Asked each time it matters. */
  keep?(): boolean
  /** Making the held connection failed before the sharer was reached. */
  onUnreached?(failure: LinkFailure): void
  /** Until the next try after a lost connection, and after the first, second and every later failure. */
  keepMs?: { soon: number; steps: readonly number[] }
  directIdleMs?: number
  directRetryMs?: number
  directAnswerTimeoutMs?: number
}

export type LinkWay = 'relay' | 'direct'

export type ReplyTaker = { part(part: unknown): void; ended(failure: LinkFailure): void }

export type LiveConnection = {
  way: LinkWay
  /** One not answered in time ends the connection, unless it `mayWait`. */
  request(action: string, payload: unknown, options: { timeoutMs: number; signal?: AbortSignal; mayWait?: boolean }): Promise<unknown>
  /** Hands over every part, unread, of the reply to the request `id`, or that the connection ended; returns how to stop that. */
  onReply(id: string, taker: ReplyTaker): () => void
  /**
   * Resolves with true when the other end answers: the sharer, or the relay for the way to it.
   * With false, asking nobody, while a request or a reply is under way, which finds a dead connection itself.
   */
  ping(): Promise<boolean>
  /**
   * Resolves when the sharer was heard a moment ago, or `ping` is answered now.
   * Also while another request or reply is under way: that one finds a dead connection.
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
  /** Makes the held connection now if there is none, whatever failed before. */
  hold(): void
  /** Uses the direct connection no more; it ends with the last use of it. */
  leaveDirect(): void
  close(): void
}

/** Making a connection counts for more at the relay than many messages. */
const IDLE_MS = 60 * 60_000
const WELCOME_TIMEOUT_MS = 10_000
/** The sharer may read its model lists first. */
const OFFER_TIMEOUT_MS = 20_000
const PING_TIMEOUT_MS = 10_000
/** Heard within this time, a connection is taken to be alive. */
const ALIVE_MS = { relay: RELAY_BEAT_MS, direct: 5_000 }

/** Asked while nothing else is under way, so an answer takes one way there and back. */
const DIRECT_PING_TIMEOUT_MS = 2_000
const KEEP_MS = { soon: 1_000, steps: [2 * 60_000, 5 * 60_000, 10 * 60_000] }
/** One that is to be held is asked about this often. */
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
  /** Nothing new uses it. */
  replaced: boolean
  /** The direct connection being tried beside it. */
  reaching: Promise<void> | null
}

export function createSharerConnection(options: SharerConnectionOptions): SharerConnection {
  let current: Promise<Open> | null = null
  /** Every connection that has not ended, in use or not. */
  const opens = new Set<Open>()
  let users = 0
  let idle: ReturnType<typeof setTimeout> | undefined
  /** The last use ended. Tries for the held connection are none. */
  let unusedSince = Date.now()
  let closed = false
  let noDirectBefore = 0
  /** Tries for the held connection that failed since there was a steady one. */
  let failures = 0
  let again: ReturnType<typeof setTimeout> | undefined

  const connect = async (way: LinkWay, dial: () => Promise<SocketSurface>): Promise<Open> => {
    const identity = await options.identity()
    const under = await dial()
    const watched = watchedKey(identity.key)
    const { socket, handshake } = openConsumerChannel(under, {
      identity: {
        kind: 'credential',
        credentialId: base64UrlDecode(identity.credentialId)!,
        key: watched.key,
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
      if (!isRuntimeRequestError(error) || error.code === 'timeout' || error.code === 'cancelled') return 'sharer_offline'
      // The sharer answered: it is there, and only this request came to nothing.
      return error.code === 'bad_payload' || error.code === 'unknown_route' ? 'version_mismatch' : 'busy'
    }
    let connection: RuntimeConnection
    try {
      await handshake
      connection = await connectRuntime({
        transport: createWebSocketTransport(socket, { binaryEncoding: 'native' }),
        client: { clientId: identity.clientId, kind: 'browser' },
        handshakeTimeoutMs: options.welcomeTimeoutMs ?? WELCOME_TIMEOUT_MS,
        // The relay is to forward data alone; `relayBeat` watches the way to it.
        ...(way === 'relay' ? { heartbeat: false } : {}),
      })
    } catch (error) {
      socket.close(1000)
      throw new LinkError(watched.failure() ?? failureOf(error))
    }

    let settle!: { resolve(offer: ModelShareOffer): void; reject(error: LinkError): void }
    const offer = new Promise<ModelShareOffer>((resolve, reject) => (settle = { resolve, reject }))
    offer.catch(() => undefined)
    let heardAt = Date.now()
    /** Requests under way that end the connection when they are not answered in time. */
    let asking = 0
    const late = setTimeout(() => settle.reject(new LinkError('sharer_offline')), options.offerTimeoutMs ?? OFFER_TIMEOUT_MS)
    const ask = async (
      route: RouteKey, payload: unknown, limits: { timeoutMs: number; signal?: AbortSignal }, mayWait = false,
    ): Promise<unknown> => {
      if (!mayWait) asking += 1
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
        if (!mayWait) asking -= 1
      }
    }
    const ping = async (timeoutMs = PING_TIMEOUT_MS): Promise<void> => void (await ask(SYS_PING_ROUTE, { t: Date.now() }, { timeoutMs }))
    const reachRelay = async (): Promise<void> => {
      try {
        await askRelay(under, PING_TIMEOUT_MS)
        heardAt = Date.now()
      } catch {
        open.ended = true
        connection.close()
        throw new LinkError('sharer_offline')
      }
    }
    let trying: Promise<void> | null = null
    const takers = new Map<string, ReplyTaker>()
    /** A ping would wait behind a long upload, and its timeout would end what is under way. */
    const isBusy = (): boolean => !open.ended && (asking > 0 || takers.size > 0)
    const open: Open = {
      connection,
      askDirect: offered =>
        ask(`modelShare.${MODEL_SHARE_DIRECT_ACTION}`, { offer: offered }, { timeoutMs: options.directAnswerTimeoutMs ?? DIRECT_ANSWER_TIMEOUT_MS }, true),
      ended: false,
      since: Date.now(),
      users: 0,
      replaced: false,
      reaching: null,
      live: {
        way,
        offer,
        failureOf,
        request: (action, payload, { timeoutMs, signal, mayWait }) =>
          ask(`modelShare.${action}`, payload, { timeoutMs, ...(signal ? { signal } : {}) }, mayWait),
        onReply(id, taker) {
          takers.set(id, taker)
          return () => void takers.delete(id)
        },
        ping: async () => {
          if (isBusy()) return false
          await (way === 'direct' ? ping() : reachRelay())
          return true
        },
        ensureAlive: async () => {
          // Requests that start together share one answer.
          if (trying) return trying
          const quiet = Date.now() - heardAt >= (options.aliveMs ?? ALIVE_MS[way])
          if (isBusy() || (!open.ended && !quiet)) return
          trying = (way === 'direct' ? ping(DIRECT_PING_TIMEOUT_MS) : reachRelay()).finally(() => (trying = null))
          return trying
        },
      },
    }
    opens.add(open)
    if (way === 'relay') watchRelay(under, () => open.users > 0)
    connection.watchLinkState(state => {
      if (state.status !== 'closed') return
      open.ended = true
      opens.delete(open)
      onEnded(open)
      clearTimeout(late)
      const failure = ending ?? 'sharer_offline'
      settle.reject(new LinkError(failure))
      for (const taker of Array.from(takers.values())) taker.ended(failure)
    })
    connection.subscribe(modelShareReplyTopic(connection.welcome!.connectionId), event => {
      heardAt = Date.now()
      const { id } = (event.payload ?? {}) as { id?: unknown }
      if (typeof id === 'string') takers.get(id)?.part(event.payload)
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
  const isDirect = (): boolean => shown?.live.way === 'direct'
  const show = (open: Open | null): void => {
    shown = open
    options.onWay?.(open?.live.way ?? null)
  }

  /**
   * Gives what comes next the replaced connection that something still uses:
   * the sharer keeps one for each way, so a new one would end it.
   */
  const takeBack = (way: LinkWay): boolean => {
    // One still being made has its own waiters.
    if (current && !shown) return false
    const left = Array.from(opens).find(open => open.live.way === way && open.replaced && !open.ended && open.users > 0)
    if (!left) return false
    const other = current ? shown : null
    left.replaced = false
    current = Promise.resolve(left)
    show(left)
    if (other) {
      other.replaced = true
      if (other.users === 0) other.connection.close()
    }
    return true
  }

  const drop = (): void => {
    clearTimeout(idle)
    clearTimeout(again)
    again = undefined
    const ending = current
    current = null
    ending?.then(({ connection }) => connection.close(), () => undefined)
  }

  const avoidDirect = (): void => void (noDirectBefore = Date.now() + (options.directRetryMs ?? DIRECT_RETRY_MS))
  const keepMs = options.keepMs ?? KEEP_MS
  const mayKeep = (): boolean => !closed && options.keep?.() === true

  const holdIn = (ms: number): void => {
    clearTimeout(again)
    again = mayKeep() ? setTimeout(() => void holdDirect(), ms) : undefined
  }
  const holdLater = (): void => {
    holdIn(keepMs.steps[Math.min(failures, keepMs.steps.length - 1)]!)
    failures += 1
  }

  function onEnded(open: Open): void {
    if (shown !== open) return
    show(null)
    // Closed here when there is no `current`.
    if (open.live.way !== 'direct' || !current) return
    current = null
    takeBack('relay')
    if (Date.now() - open.since < DIRECT_STEADY_MS) {
      // The way between the two is not steady.
      avoidDirect()
      holdLater()
    } else {
      failures = 0
      holdIn(keepMs.soon)
    }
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
    show(direct)
    relayed.replaced = true
    if (relayed.users === 0) relayed.connection.close()
    if (users === 0) restIdle()
  }

  const goDirect = (made: Promise<Open>, open: Open): void => {
    if (open.live.way === 'direct' || open.reaching || open.ended) return
    open.reaching = replaceByDirect(made, open).finally(() => (open.reaching = null))
  }

  const make = (): Promise<Open> => {
    const made: Promise<Open> = connect('relay', options.dial).then(open => {
      if (current !== made) return open
      show(open)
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
        // A second one that ended at once says why itself.
        if (current === joined && (!open.ended || made > 1)) {
          open.users += 1
          goDirect(joined, open)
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

  const release = (open: Open): void => {
    open.users -= 1
    if (open.replaced && open.users === 0) open.connection.close()
  }

  function restIdle(): void {
    clearTimeout(idle)
    if (closed) return
    const direct = isDirect()
    if (!direct && again === undefined) holdIn(keepMs.steps[0]!)
    idle = setTimeout(() => {
      if (!direct) return letRelayGo()
      // Asked again later: what is kept now may not be wanted for ever.
      if (mayKeep()) restIdle()
      else drop()
    }, direct ? (options.directIdleMs ?? DIRECT_IDLE_MS) : Math.max(0, unusedSince + (options.idleMs ?? IDLE_MS) - Date.now()))
  }

  /** Ends an unused relay connection; the tries for a held one go on. */
  function letRelayGo(): void {
    const ending = current
    current = null
    ending?.then(({ connection }) => connection.close(), () => undefined)
  }

  /** One try for the held connection, over a relay connection that ends when nobody else uses it. */
  async function holdDirect(): Promise<void> {
    again = undefined
    if (!mayKeep() || isDirect()) return
    noDirectBefore = 0
    users += 1
    clearTimeout(idle)
    let own = false
    try {
      const { open, fresh } = await obtain()
      own = fresh
      try {
        await open.reaching
      } finally {
        release(open)
      }
    } catch (error) {
      if (!closed) options.onUnreached?.(error instanceof LinkError ? error.failure : 'sharer_offline')
    } finally {
      users -= 1
    }
    if (closed) return
    const held = isDirect()
    if (!held) holdLater()
    // The last of the others starts the wait.
    if (users > 0) return
    if (own && !held) letRelayGo()
    else restIdle()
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
          release(open)
        }
      } finally {
        users -= 1
        unusedSince = Date.now()
        if (users === 0) restIdle()
      }
    },
    hold() {
      failures = 0
      if (!isDirect() && !takeBack('direct')) holdIn(keepMs.soon)
    },
    leaveDirect() {
      const open = shown
      if (open?.live.way !== 'direct') return
      current = null
      show(null)
      open.replaced = true
      takeBack('relay')
      if (open.users === 0) open.connection.close()
    },
    close() {
      closed = true
      drop()
      for (const open of Array.from(opens)) open.connection.close()
    },
  }
}
