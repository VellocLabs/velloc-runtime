/**
 * Contract: the connections to one sharer (F-47): one through the relay and,
 * beside it, a direct one when the two computers can reach each other. Checks
 * and every stream share them; what comes next takes the direct one when there
 * is one, and nothing waits for it. No connection is resumed: what was in
 * progress on one that ended is over for it, and whoever took a reply from it
 * is told (`onReply`), to ask for the rest over another where the sharer keeps
 * it. The sharer's offer, with the balance their
 * space says this person has, is handed to `onOffer` whenever either changes.
 *
 * Opening a connection to the relay costs, an open one does not. So while
 * `keep` says so the relay's is held without being used, and the direct one is
 * made and made again over it. One that is lost while a direct one stands is
 * not dialled until it is needed. When and how often it is dialled is up to
 * `dialBudget.ts`.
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
import {
  MODEL_SHARE_DIRECT_ACTION, MODEL_SHARE_DIRECT_ADDRESSES_ACTION, MODEL_SHARE_OFFER_TOPIC, MODEL_SHARE_SPACE_ACTION, modelShareReplyTopic, type ModelShareOffer,
} from '../wire'
import { offerLine, type EnterSpace, type OfferLine } from './joinedSpaces'
import { LinkError, failureOfClose, watchedKey, type LinkFailure } from './relayDial'
import { STOOD_MS, createDialBudget, jittered, type Allowance, type GuestPace } from '../dialBudget'
import { giveUpWhenAwaited, type ReachDirectly } from '../direct/directSocket'
import type { PeerAddress } from '../direct/peerWire'
import { isOffline } from '../networkReturn'
import { createLadder, type LadderSteps } from './ladder'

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
  /** Absent: this connection is for one word to the sharer, and their offer is not read. */
  enterSpace?: EnterSpace
  now?(): number
  /** Makes a direct connection to the sharer. Null: not wanted or not possible here. */
  openDirect?(): ReachDirectly | null
  /** Which way what comes next goes; null: not connected. */
  onWay?(way: LinkWay | null): void
  /** When this sharer may be dialled, and what may be dialled with nobody waiting. */
  pace?: GuestPace
  background?: Allowance
  /** How long the relay's connection stays unused when it is not held. */
  idleMs?: number
  welcomeTimeoutMs?: number
  offerTimeoutMs?: number
  aliveMs?: number
  /** Whether the sharer is one that a connection is held to. Asked each time it matters. */
  keep?(): boolean
  /** Whether the person is away: then no direct connection is held, and nothing is dialled without a use. */
  isAway?(): boolean
  /** Making the held connection came to nothing, or the sharer ended one with a word of their own. */
  onUnreached?(failure: LinkFailure): void
  /** Between tries for a direct connection, over the relay's. */
  directMs?: LadderSteps
  /** Between dials for the held connection. */
  dialMs?: LadderSteps
  /** Between looks whether what is unused is still wanted. */
  lookMs?: number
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
   * Resolves with true when the sharer answers.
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
  /** Runs `task` on the connection; `fresh` says that it was made for this task. `pressed`: a person asked for it by hand. */
  use<T>(task: (live: LiveConnection, fresh: boolean) => Promise<T>, pressed?: boolean): Promise<T>
  /**
   * Makes what is to be held soon, whatever failed before. `returned`: because the network, the computer or the person
   * is back, which can happen again and again.
   */
  hold(returned?: boolean): void
  /** How long the relay is not dialled for this sharer, after tries that failed; 0: it may be. */
  heldMs(): number
  /** Uses the direct connection no more; it ends with the last use of it. */
  leaveDirect(): void
  close(): void
}

const IDLE_MS = 60 * 60_000
const WELCOME_TIMEOUT_MS = 10_000
/** The sharer may read its model lists first. */
const OFFER_TIMEOUT_MS = 20_000
const PING_TIMEOUT_MS = 10_000
/** Heard within this time, a connection is taken to be alive. */
const ALIVE_MS = { relay: RELAY_BEAT_MS, direct: 5_000 }

/** Asked while nothing else is under way, so an answer takes one way there and back. */
const PROBE_TIMEOUT_MS = { relay: 5_000, direct: 2_000 }
const MINUTE = 60_000
/** The first tries often fail by the relay being slow, not by the way. Adds up to about an hour before the last. */
const DIRECT_MS: LadderSteps = { soon: 1_000, steps: [5_000, 10_000, 30_000, 2 * MINUTE, 5 * MINUTE, ...Array<number>(6).fill(10 * MINUTE), 30 * MINUTE] }
/** After a deploy of the relay the sharer dials first. */
const DIAL_MS: LadderSteps = { soon: 5_000, steps: [2 * MINUTE, 5 * MINUTE, ...Array<number>(5).fill(10 * MINUTE), 30 * MINUTE] }
/** One that lasted this long says that the way is good. */
const STEADY_MS = 10 * MINUTE
/** A direct one that lasted this long is worth a new try soon: a try is no dial. */
const WORTH_MS = 20_000
/** One that is to be held is asked about this often. */
const LOOK_MS = 10 * MINUTE
/** After the person, the network or the computer is back. */
const RETURN_MS = 2_000
const RETURNS_APART_MS = MINUTE
/** Without a network it is looked at again after this long; nothing is dialled. */
const OFFLINE_LOOK_MS = 30_000
/** What is said of the space waits behind a request that is being sent. */
const SPACE_TIMEOUT_MS = 60_000
/** The sharer gathers their addresses first. */
const DIRECT_ANSWER_TIMEOUT_MS = 15_000

type Open = {
  live: LiveConnection
  connection: RuntimeConnection
  /** Has the sharer answer a description. No answer says nothing about this connection while others are using it. */
  askDirect(offer: string): Promise<unknown>
  passAddresses(own: PeerAddress[] | null): Promise<unknown>
  /** Ends it when the relay does not answer. The sharer is not asked. */
  askRelay(): Promise<void>
  ended: boolean
  since: number
  users: number
  /** Direct connections are not wanted any more: nothing new uses it. */
  left: boolean
  /** Ended from here because nobody needs it. */
  dropped: boolean
  ending(): LinkFailure | null
}

export function createSharerConnection(options: SharerConnectionOptions): SharerConnection {
  const pace = options.pace ?? createDialBudget().guest('', '')
  const background = options.background ?? createDialBudget().background
  /** The relay's connection, and the one being made. */
  let relayed: Open | null = null
  let making: Promise<Open> | null = null
  let direct: Open | null = null
  let reaching: Promise<void> | null = null
  /** Every connection that has not ended, in use or not. */
  const opens = new Set<Open>()
  /** The last use ended. Tries for what is held are none. */
  let unusedSince = Date.now()
  let looking: ReturnType<typeof setTimeout> | undefined
  let closed = false

  const directSteps = createLadder(options.directMs ?? DIRECT_MS, STEADY_MS, WORTH_MS)
  /** Tries for a direct connection wait until then. */
  let directAt = 0
  let directTimer: ReturnType<typeof setTimeout> | undefined
  const dialSteps = createLadder(options.dialMs ?? DIAL_MS, STEADY_MS)
  let dialAt = Infinity
  let dialTimer: ReturnType<typeof setTimeout> | undefined
  /** The last try because something was back, made or still to come. */
  let returnAt = -Infinity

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
    let trying: Promise<void> | null = null
    const takers = new Map<string, ReplyTaker>()
    /** A ping would wait behind a long upload, and its timeout would end what is under way. */
    const isBusy = (): boolean => !open.ended && (asking > 0 || takers.size > 0)
    const open: Open = {
      connection,
      askDirect: offered =>
        ask(`modelShare.${MODEL_SHARE_DIRECT_ACTION}`, { offer: offered }, { timeoutMs: options.directAnswerTimeoutMs ?? DIRECT_ANSWER_TIMEOUT_MS }, true)
          .catch((error: unknown) => {
            // The other computer may be gone without the relay knowing.
            if (!isBusy()) ping(PROBE_TIMEOUT_MS.relay).catch(() => undefined)
            throw error
          }),
      passAddresses: async own => {
        // The person may have gone back to the relay meanwhile.
        if (!options.openDirect?.()) throw new Error('no direct connection is wanted')
        return ask(`modelShare.${MODEL_SHARE_DIRECT_ADDRESSES_ACTION}`, { addresses: own }, { timeoutMs: options.directAnswerTimeoutMs ?? DIRECT_ANSWER_TIMEOUT_MS }, true)
      },
      askRelay: () => askRelay(under, PING_TIMEOUT_MS).catch(() => {
        open.ended = true
        connection.close()
      }),
      ended: false,
      since: Date.now(),
      users: 0,
      left: false,
      dropped: false,
      ending: () => ending,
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
          await ping()
          return true
        },
        ensureAlive: async () => {
          // Requests that start together share one answer.
          if (trying) return trying
          const quiet = Date.now() - heardAt >= (options.aliveMs ?? ALIVE_MS[way])
          if (isBusy() || (!open.ended && !quiet)) return
          trying = ping(PROBE_TIMEOUT_MS[way]).finally(() => (trying = null))
          return trying
        },
      },
    }
    opens.add(open)
    const line: OfferLine | null = options.enterSpace ? offerLine({
      way,
      sharer: identity.sharerFingerprint,
      enter: options.enterSpace,
      now: options.now ?? (() => Date.now()),
      say: async batch => {
        const answer = await ask(`modelShare.${MODEL_SHARE_SPACE_ACTION}`, { space: batch }, { timeoutMs: SPACE_TIMEOUT_MS }, true)
        return (answer as { space?: unknown } | null)?.space
      },
      onOdd() {
        clearTimeout(late)
        const odd = new LinkError('version_mismatch')
        settle.reject(odd)
        open.live.offer = Promise.reject(odd)
        open.live.offer.catch(() => undefined)
      },
      onOffer(read) {
        clearTimeout(late)
        settle.resolve(read)
        // The first promise may have been given up already.
        open.live.offer = Promise.resolve(read)
        options.onOffer(read)
        // They may just have allowed it.
        if (read.direct) tryDirect()
      },
    }) : null
    if (way === 'relay') watchRelay(under, () => open.users > 0)
    else giveUpWhenAwaited(under, () => open.users > 0)
    connection.watchLinkState(state => {
      if (state.status !== 'closed') return
      open.ended = true
      opens.delete(open)
      clearTimeout(late)
      line?.close()
      const failure = ending ?? 'sharer_offline'
      onEnded(open)
      settle.reject(new LinkError(failure))
      for (const taker of Array.from(takers.values())) taker.ended(failure)
    })
    connection.subscribe(modelShareReplyTopic(connection.welcome!.connectionId), event => {
      heardAt = Date.now()
      const { id, space } = (event.payload ?? {}) as { id?: unknown; space?: unknown }
      if (typeof id === 'string') takers.get(id)?.part(event.payload)
      else if (space !== undefined || event.form === 'snapshot') line?.space(space, event.form === 'snapshot')
    })
    connection.subscribe(MODEL_SHARE_OFFER_TOPIC, event => {
      // A null says that something else changed, or that this device has no view of its own.
      if (event.payload === null) return
      heardAt = Date.now()
      line?.offer(event.payload)
    })
    return open
  }

  /** What comes next goes this way. */
  const inUse = (): Open | null => {
    if (direct && !direct.ended && !direct.left) return direct
    return relayed && !relayed.ended ? relayed : null
  }
  let shown: LinkWay | null = null
  const show = (): void => {
    const way = inUse()?.live.way ?? null
    if (way === shown) return
    shown = way
    options.onWay?.(way)
  }

  const isKept = (): boolean => !closed && options.keep?.() === true
  /** Whether a direct connection is held; one in use may be there without that. */
  const holdsDirect = (): boolean => isKept() && !options.isAway?.() && !!options.openDirect?.()

  // ---- the direct connection ---------------------------------------------------

  const directBy = (at: number): void => {
    directAt = at
    clearTimeout(directTimer)
    if (!holdsDirect()) return
    directTimer = setTimeout(() => {
      // A timer may be a little early.
      directAt = 0
      tryDirect()
    }, Math.max(0, at - Date.now()))
  }

  /** Makes a direct connection beside the relay's, if it is time to; what is in progress stays where it is. */
  function tryDirect(): void {
    const over = relayed
    if (!over || over.ended || reaching || (direct && !direct.ended) || Date.now() < directAt || !options.openDirect?.()) return
    clearTimeout(directTimer)
    const reach = async (): Promise<void> => {
      const isWelcome = await over.live.offer.then(offer => offer.direct, () => false)
      const by = isWelcome ? options.openDirect?.() : null
      if (!by) return
      let made: Open
      try {
        made = await connect('direct', () => by(over.askDirect, over.passAddresses))
      } catch {
        // With the relay's connection gone nothing was learnt about this way.
        if (!over.ended) directBy(Date.now() + directSteps.failed())
        return
      }
      if (closed || !options.openDirect?.()) return made.connection.close()
      direct = made
      show()
      look()
      if (!opens.has(made)) onEnded(made)
    }
    reaching = reach().finally(() => (reaching = null))
  }

  // ---- the relay's connection --------------------------------------------------

  const make = (pressed: boolean): Promise<Open> => {
    const held = pace.held(pressed)
    if (held) return Promise.reject(new LinkError(held))
    let dialled = false
    const made = connect('relay', () => {
      dialled = true
      return options.dial()
    }).then(
      open => {
        making = null
        if (closed) {
          dropIt(open)
          throw new LinkError('sharer_offline')
        }
        clearTimeout(dialTimer)
        dialAt = Infinity
        isOfflineTold = false
        relayed = open
        show()
        look()
        // Cut again before it could be used.
        if (!opens.has(open)) onEnded(open)
        else if (Date.now() < directAt) directBy(directAt)
        else tryDirect()
        return open
      },
      (error: unknown) => {
        making = null
        // Without a key nothing was dialled.
        if (dialled && !closed) {
          if (error instanceof LinkError) pace.failed(error.failure, false, error.ofPlace)
          else pace.failed('sharer_offline', false)
        }
        dialLater()
        throw error
      },
    )
    making = made
    return made
  }

  const wantsRelay = (): boolean => isKept() && !options.isAway?.() && !making && !inUse()
  const dialIn = (ms: number): void => {
    clearTimeout(dialTimer)
    dialAt = Date.now() + ms
    dialTimer = setTimeout(dialHeld, ms)
  }
  function dialLater(): void {
    if (dialAt === Infinity && wantsRelay()) dialIn(jittered(dialSteps.failed()))
  }

  let isOfflineTold = false
  /** One dial for the held connection, with nobody waiting. */
  function dialHeld(): void {
    dialAt = Infinity
    if (!wantsRelay()) return
    if (isOffline()) {
      if (!isOfflineTold) options.onUnreached?.('relay_unreachable')
      isOfflineTold = true
      return dialIn(OFFLINE_LOOK_MS)
    }
    isOfflineTold = false
    // Somebody just tried, which is no try of this one.
    const heldMs = pace.heldMs()
    if (heldMs > 0) return dialIn(heldMs)
    const wait = background.waitMs()
    if (wait > 0) return dialIn(wait)
    background.take()
    make(false).catch((error: unknown) => {
      if (!closed) options.onUnreached?.(error instanceof LinkError ? error.failure : 'sharer_offline')
    })
  }

  function onEnded(open: Open): void {
    const stoodMs = Date.now() - open.since
    const ending = open.ending()
    // The sharer's own word, which nobody has to ask for again. Another version was found when it was made, or not at all:
    // the relay, too, can close with that code.
    if (!open.dropped && !closed && ending && ending !== 'sharer_offline' && ending !== 'version_mismatch') options.onUnreached?.(ending)
    if (open === relayed) {
      relayed = null
      if (stoodMs >= STOOD_MS) pace.stood()
      else if (!open.dropped && !closed) pace.failed(ending ?? 'sharer_offline', true)
      if (!open.dropped && wantsRelay()) dialIn(jittered(dialSteps.lost(stoodMs)))
    } else if (open === direct) {
      direct = null
      if (!open.dropped && !closed) directBy(Date.now() + directSteps.lost(stoodMs))
      // Needed again: to make the direct one over it, or because there is to be none any more.
      if (dialAt === Infinity && wantsRelay()) dialIn(jittered(dialSteps.lost(stoodMs)))
    }
    show()
  }

  const dropIt = (open: Open): void => {
    open.dropped = true
    open.connection.close()
  }

  /** Ends what is unused and not held, now and from time to time: what is held may not be wanted for ever. */
  function look(): void {
    clearTimeout(looking)
    if (closed || opens.size === 0) return
    const quietMs = Date.now() - unusedSince
    const idleMs = options.idleMs ?? IDLE_MS
    const lookMs = options.lookMs ?? LOOK_MS
    if (direct && !direct.ended && direct.users === 0 && !holdsDirect() && quietMs >= lookMs) dropIt(direct)
    if (relayed && !relayed.ended && relayed.users === 0 && !isKept() && quietMs >= idleMs) dropIt(relayed)
    looking = setTimeout(look, Math.min(lookMs, idleMs))
  }

  // ---- use ---------------------------------------------------------------------

  /** The connection there is, or a new one, with this use counted: one that nobody uses may be closed at any time. */
  const obtain = async (pressed: boolean): Promise<{ open: Open; fresh: boolean }> => {
    for (let made = 0; ; ) {
      if (closed) throw new LinkError('sharer_offline')
      const there = inUse()
      if (there) {
        there.users += 1
        tryDirect()
        return { open: there, fresh: made > 0 }
      }
      // A second one that ended at once is no reason for a third.
      if (made === 2) throw new LinkError('sharer_offline')
      if (!making) made += 1
      const open = await (making ?? make(pressed))
      const ending = open.ended ? open.ending() : null
      // The sharer's own word: asking again gets the same.
      if (ending && ending !== 'sharer_offline') throw new LinkError(ending)
    }
  }

  const release = (open: Open): void => {
    open.users -= 1
    unusedSince = Date.now()
    if (open.left && open.users === 0) dropIt(open)
  }

  return {
    async use(task, pressed = false) {
      const { open, fresh } = await obtain(pressed)
      try {
        return await task(open.live, fresh)
      } finally {
        release(open)
      }
    },
    hold(returned = false) {
      if (closed) return
      if (direct && !direct.ended) {
        direct.left = false
        show()
      }
      if (!isKept()) return
      const now = Date.now()
      if (returned) {
        // A connection from before may be dead, and the relay is asked for nothing.
        if (relayed && relayed.users === 0) void relayed.askRelay()
        // The clock may have been set back.
        if (returnAt > now + 2 * RETURNS_APART_MS) returnAt = -Infinity
        if (returnAt > now) return
        returnAt = Math.max(now + jittered(RETURN_MS), returnAt + RETURNS_APART_MS)
      }
      const at = returned ? returnAt : now + (options.directMs ?? DIRECT_MS).soon
      directSteps.reset()
      dialSteps.reset()
      if (relayed && !relayed.ended) {
        if (!direct) directBy(at)
      } else {
        directAt = 0
        if (wantsRelay() && at < dialAt) dialIn(at - now)
      }
    },
    heldMs: () => pace.heldMs(),
    leaveDirect() {
      if (!direct || direct.ended) return
      direct.left = true
      show()
      if (direct.users === 0) dropIt(direct)
    },
    close() {
      closed = true
      for (const timer of [looking, directTimer, dialTimer]) clearTimeout(timer)
      for (const open of Array.from(opens)) dropIt(open)
    },
  }
}
