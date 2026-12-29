/**
 * Contract: the sharer's side of the relay (F-47): one control connection that
 * names who may knock, and one leg dialled for each consumer let in, handed to
 * `acceptLeg` once the relay has paired it. The control connection is dialled
 * again after a growing wait; it stays down when another copy of this sharer
 * replaced it or the relay refused it several times in a row: once can be a
 * first message that came too late. A leg is never dialled again.
 *
 * Security: the relay is told the host token, the hashes of the knock values
 * and nothing else. The token travels in the first message, never in a URL.
 */
import type { SocketSurface } from '../../runtimeTransport'
import { RELAY_BEAT_MS, RELAY_PING, RELAY_PONG } from '../relayBeat'
import { base64UrlDecode } from '../base64url'
import { sha256 } from '../channel/handshake'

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
  /** Tests give a fixed value. */
  random?(): number
}

export type RelayLink = {
  readonly state: RelayLinkState
  start(): Promise<void>
  /** Replaces the lists of knock hashes the relay admits and turns away as paused. */
  setKnocks(hashes: KnockHashes): void
  /** Dials now instead of after the wait, also after it was given up. Does nothing while a connection is open or being opened. */
  retry(): void
  /** Closes the control connection and the legs not yet paired. */
  stop(): void
}

const BACKOFF_MIN_MS = 1_000
const BACKOFF_MAX_MS = 30_000
/** The relay gives up a leg nobody claimed after about ten seconds. */
const LEG_WAIT_MS = 15_000
/** Connections of consumers at a time, those still being made too: as many as the relay lets into one room. */
const LEGS_MAX = 50
/** `readyState` of a socket that is on its way out. */
const CLOSING = 2
const CLOSE_REFUSED = 4401
const CLOSE_REPLACED = 4409
const CLOSE_PROTOCOL = 1002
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

export function createRelayLink(options: RelayLinkOptions): RelayLink {
  const heartbeatMs = options.heartbeatMs ?? RELAY_BEAT_MS
  const random = options.random ?? Math.random
  let state: RelayLinkState = 'off'
  let room = ''
  let running = false
  let control: SocketSurface | null = null
  let ready = false
  let knocks: KnockHashes = { admit: [], paused: [] }
  let failures = 0
  let refusals = 0
  let redial: ReturnType<typeof setTimeout> | undefined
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

  const dial = (): void => {
    if (!running) return
    if (failures === 0) setState('connecting')
    const socket = options.createSocket(`${options.base}/r/${room}/host/control`)
    control = socket
    ready = false
    let heard = true
    let over = false
    const gone = (code: number): void => {
      if (over) return
      over = true
      clearInterval(watch)
      if (control !== socket) return
      control = null
      ready = false
      if (!running) return
      failures += 1
      refusals = code === CLOSE_REFUSED || code === CLOSE_PROTOCOL ? refusals + 1 : 0
      if (code === CLOSE_REPLACED || refusals >= REFUSALS_BEFORE_GIVING_UP) {
        running = false
        setState(code === CLOSE_REPLACED ? 'replaced' : 'refused')
        return
      }
      setState('unreachable')
      const wait = Math.min(BACKOFF_MIN_MS * 2 ** (failures - 1), BACKOFF_MAX_MS)
      redial = setTimeout(dial, wait * (0.5 + random() * 0.5))
    }
    // Two beats without an answer: the connection is dead even if nothing closed it.
    const watch = setInterval(() => {
      if (!heard) {
        socket.close(1000)
        gone(1006)
        return
      }
      heard = false
      if (socket.readyState === 1) socket.send(RELAY_PING)
    }, heartbeatMs)
    socket.addEventListener('open', () => socket.send(auth))
    socket.addEventListener('message', (event: MessageEvent) => {
      if (control !== socket) return
      heard = true
      const message = readMessage(event.data)
      if (message?.t === 'ready') {
        ready = true
        failures = 0
        refusals = 0
        sendKnocks()
        setState('online')
      } else if (message?.t === 'open' && ready && typeof message.leg === 'string' && /^[0-9a-f]{32}$/.test(message.leg)) {
        dialLeg(message.leg)
      }
    })
    socket.addEventListener('close', (event: CloseEvent) => gone(event.code))
    socket.addEventListener('error', () => gone(1006))
  }

  return {
    get state() {
      return state
    },
    async start() {
      if (running) return
      running = true
      failures = 0
      refusals = 0
      const digest = await sha256(base64UrlDecode(options.hostToken)!)
      room = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
      if (!control) dial()
    },
    setKnocks(hashes) {
      knocks = hashes
      if (ready) sendKnocks()
    },
    retry() {
      if (state === 'off' || control) return
      clearTimeout(redial)
      running = true
      failures = 0
      refusals = 0
      dial()
    },
    stop() {
      running = false
      clearTimeout(redial)
      const open = control
      control = null
      ready = false
      open?.close(1000)
      for (const socket of Array.from(pendingLegs)) socket.close(1000)
      setState('off')
    },
  }
}
