/**
 * Contract: the sharer's side of the relay (F-47): one control connection that
 * names who may knock, and one leg dialled for each consumer let in, handed to
 * `acceptLeg` once the relay has paired it. The control connection is dialled
 * again after a wait that grows (`dialBudget.ts`) until one stood for a while,
 * and soon when the network is back or the computer woke. It stays down when
 * another copy of this sharer replaced it or the relay refused it several times
 * in a row: once can be a first message that came too late. A leg is never
 * dialled again.
 *
 * Security: the relay is told the host token, the hashes of the knock values
 * and nothing else. The token travels in the first message, never in a URL.
 */
import type { SocketSurface } from '../../runtimeTransport'
import { RELAY_BEAT_MS, RELAY_PING, RELAY_PONG } from '../relayBeat'
import { base64UrlDecode } from '../base64url'
import { sha256 } from '../channel/handshake'
import { STOOD_MS, createDialBudget, jittered, type Allowance, type ControlPace } from '../dialBudget'
import { isOffline, onReturn } from '../networkReturn'

export type RelayLinkState = 'off' | 'connecting' | 'online' | 'unreachable' | 'replaced' | 'refused'

/** Base64url hashes of knock values. The relay goes on answering for `paused` for some days after this side is gone. */
export type KnockHashes = { readonly admit: readonly string[]; readonly paused: readonly string[] }

export type RelayLinkOptions = {
  /** `wss://host`, without a trailing slash. */
  base: string
  hostToken: string
  createSocket(url: string): SocketSurface
  acceptLeg(socket: SocketSurface): void
  onState?(state: RelayLinkState): void
  heartbeatMs?: number
  /** Kept by whoever starts one link after the other; a new one without it. */
  pace?: ControlPace
  /** Tests give a fixed value. */
  random?(): number
}

export type RelayLink = {
  readonly state: RelayLinkState
  start(): Promise<void>
  /** Replaces the lists of knock hashes the relay admits and turns away as paused. */
  setKnocks(hashes: KnockHashes): void
  /**
   * Dials now instead of after the wait, also after it was given up; presses that come fast are taken together.
   * Does nothing while a connection is open or being opened.
   */
  retry(): void
  /** Closes the control connection and the legs not yet paired. */
  stop(): void
}

/** From the dial until the relay took this side for the sharer. */
const ANSWER_MS = 15_000
/** After the network is back an open connection has this long to answer. */
const PROBE_MS = 10_000
const RETURN_MS = 2_000
/** Between dials because the network is back: it may come and go. */
const RETURNS_APART_MS = 60_000
/** Without a network it is looked at again after this long; nothing is dialled. */
const OFFLINE_LOOK_MS = 30_000
/** The relay gives up a leg nobody claimed after about ten seconds. */
const LEG_WAIT_MS = 15_000
/** Connections of consumers at a time, those still being made too: as many as the relay lets into one room. */
const LEGS_MAX = 50
/** `readyState` of a socket that is on its way out. */
const CLOSING = 2
const CLOSE_REFUSED = 4401
const CLOSE_REPLACED = 4409
const CLOSE_PROTOCOL = 1002
/** Too many control connections: the reason says how long to wait. */
const CLOSE_TOO_MANY = 4005
const TOO_MANY_WAIT = { most: 600, unread: 300 }
const REFUSALS_BEFORE_GIVING_UP = 3

function readMessage(data: unknown): Record<string, unknown> | null {
  if (typeof data !== 'string' || data === RELAY_PONG) return null
  try {
    const value: unknown = JSON.parse(data)
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Milliseconds the relay asks for with `retry=<seconds>`. */
function askedWaitMs(reason: unknown): number {
  const seconds = Number(/^retry=(\d{1,3})$/.exec(typeof reason === 'string' ? reason : '')?.[1])
  return (seconds >= 1 && seconds <= TOO_MANY_WAIT.most ? seconds : TOO_MANY_WAIT.unread) * 1000
}

export function createRelayLink(options: RelayLinkOptions): RelayLink {
  const heartbeatMs = options.heartbeatMs ?? RELAY_BEAT_MS
  const random = options.random ?? Math.random
  const pace = options.pace ?? createDialBudget(random).control
  let state: RelayLinkState = 'off'
  let room = ''
  let running = false
  let control: SocketSurface | null = null
  let ready = false
  let knocks: KnockHashes = { admit: [], paused: [] }
  let refusals = 0
  let redial: ReturnType<typeof setTimeout> | undefined
  let dueAt = Infinity
  /** What the next dial is counted against once it is made. */
  let counted: Allowance | null = null
  /** The last dial because the network was back, made or still to come. */
  let returnAt = -Infinity
  let probe: (() => void) | null = null
  let stopReturns: (() => void) | null = null
  const pendingLegs = new Set<SocketSurface>()
  /** Every one dialled, paired or not. */
  const legs = new Set<SocketSurface>()

  const setState = (next: RelayLinkState): void => {
    if (state === next) return
    state = next
    options.onState?.(next)
  }
  const auth = JSON.stringify({ t: 'auth', token: options.hostToken })
  const sendKnocks = (): void => {
    const { admit, paused } = knocks
    control?.send(JSON.stringify({ t: 'knocks', set: admit, ...(paused.length > 0 ? { paused } : {}) }))
  }

  const dialLeg = (leg: string): void => {
    for (const one of Array.from(legs)) if (one.readyState >= CLOSING) legs.delete(one)
    // Security: each one costs keys and a signature, and the relay decides how many it asks for.
    if (legs.size >= LEGS_MAX) return
    const socket = options.createSocket(`${options.base}/r/${room}/host/leg/${leg}`)
    pendingLegs.add(socket)
    legs.add(socket)
    const giveUp = setTimeout(() => socket.close(1000), LEG_WAIT_MS)
    const settle = (): void => {
      clearTimeout(giveUp)
      pendingLegs.delete(socket)
    }
    const onMessage = (event: MessageEvent): void => {
      if (readMessage(event.data)?.t !== 'paired') return
      settle()
      socket.removeEventListener('message', onMessage)
      // In the same turn: what the consumer sends next must find the channel listening.
      options.acceptLeg(socket)
    }
    socket.addEventListener('open', () => socket.send(auth))
    socket.addEventListener('message', onMessage)
    socket.addEventListener('close', settle)
  }

  const dialIn = (ms: number, allowance: Allowance | null = null): void => {
    clearTimeout(redial)
    counted = allowance
    dueAt = Date.now() + ms
    redial = setTimeout(dial, ms)
  }
  /** Brings the next dial forward, but not before the relay takes it. */
  const dialBy = (ms: number, allowance: Allowance): void => {
    const wait = Math.max(ms, pace.owedMs(), allowance.waitMs())
    if (running && !control && Date.now() + wait < dueAt) dialIn(wait, allowance)
  }

  function dial(isPressed = false): void {
    clearTimeout(redial)
    dueAt = Infinity
    if (!running) return
    // What says that there is no network can be wrong, so a person may try.
    if (isOffline() && !isPressed) {
      setState('unreachable')
      dialIn(OFFLINE_LOOK_MS)
      return
    }
    counted?.take()
    counted = null
    const socket = options.createSocket(`${options.base}/r/${room}/host/control`)
    control = socket
    ready = false
    let heard = true
    let over = false
    let standing: ReturnType<typeof setTimeout> | undefined
    let probing: ReturnType<typeof setTimeout> | undefined
    const gone = (code: number, reason?: unknown): void => {
      if (over) return
      over = true
      clearInterval(watch)
      clearTimeout(unanswered)
      clearTimeout(standing)
      clearTimeout(probing)
      if (control !== socket) return
      control = null
      ready = false
      probe = null
      if (!running) return
      refusals = code === CLOSE_REFUSED || code === CLOSE_PROTOCOL ? refusals + 1 : 0
      if (code === CLOSE_REPLACED || refusals >= REFUSALS_BEFORE_GIVING_UP) {
        running = false
        setState(code === CLOSE_REPLACED ? 'replaced' : 'refused')
        return
      }
      setState('unreachable')
      dialIn(pace.failed(code === CLOSE_TOO_MANY ? askedWaitMs(reason) : 0))
    }
    const giveUp = (): void => {
      socket.close(1000)
      gone(1006)
    }
    const unanswered = setTimeout(giveUp, ANSWER_MS)
    // Two beats without an answer: the connection is dead even if nothing closed it.
    const watch = setInterval(() => {
      if (!heard) return giveUp()
      heard = false
      if (socket.readyState === 1) socket.send(RELAY_PING)
    }, heartbeatMs)
    probe = () => {
      if (!ready || probing !== undefined) return
      probing = setTimeout(giveUp, PROBE_MS)
      socket.send(RELAY_PING)
    }
    socket.addEventListener('open', () => socket.send(auth))
    socket.addEventListener('message', (event: MessageEvent) => {
      if (control !== socket) return
      heard = true
      clearTimeout(probing)
      probing = undefined
      const message = readMessage(event.data)
      if (message?.t === 'ready' && !ready) {
        ready = true
        clearTimeout(unanswered)
        // Being taken proves nothing yet: it may be cut again at once.
        standing = setTimeout(() => {
          pace.stood()
          refusals = 0
        }, STOOD_MS)
        sendKnocks()
        setState('online')
      } else if (message?.t === 'open' && ready && typeof message.leg === 'string' && /^[0-9a-f]{32}$/.test(message.leg)) {
        dialLeg(message.leg)
      }
    })
    socket.addEventListener('close', (event: CloseEvent) => gone(event.code, event.reason))
    socket.addEventListener('error', () => gone(1006))
  }

  const returned = (): void => {
    if (!running || isOffline()) return
    if (control) return probe?.()
    const now = Date.now()
    // The clock may have been set back.
    if (returnAt > now + 2 * RETURNS_APART_MS) returnAt = -Infinity
    if (returnAt > now) return
    const wait = Math.max(jittered(RETURN_MS, random), returnAt + RETURNS_APART_MS - now, pace.returns.waitMs())
    if (now + wait >= dueAt) return
    returnAt = now + wait
    dialBy(wait, pace.returns)
  }

  return {
    get state() {
      return state
    },
    async start() {
      if (running) return
      running = true
      refusals = 0
      stopReturns ??= onReturn(returned)
      const digest = await sha256(base64UrlDecode(options.hostToken)!)
      room = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
      if (!running || control) return
      setState('connecting')
      // Turned on and off again and again it is no faster than this.
      const wait = Math.max(pace.starts.waitMs(), pace.owedMs())
      if (wait > 0) return dialIn(wait, pace.starts)
      counted = pace.starts
      dial()
    },
    setKnocks(hashes) {
      knocks = hashes
      if (ready) sendKnocks()
    },
    retry() {
      if (state === 'off' || control) return
      // Refused again, it is given up again.
      if (state === 'refused') refusals = REFUSALS_BEFORE_GIVING_UP - 1
      running = true
      const wait = Math.max(pace.presses.waitMs(), pace.owedMs())
      if (wait > 0) return dialBy(wait, pace.presses)
      counted = pace.presses
      setState('connecting')
      dial(true)
    },
    stop() {
      running = false
      clearTimeout(redial)
      dueAt = Infinity
      stopReturns?.()
      stopReturns = null
      probe = null
      const open = control
      control = null
      ready = false
      open?.close(1000)
      for (const socket of Array.from(pendingLegs)) socket.close(1000)
      setState('off')
    },
  }
}
