/**
 * Contract: how two members of a space who are not connected reach each other
 * through one who is connected to both (F-47). Each tells those it is
 * connected to who else it is connected to; `dial` makes a socket of such a
 * way, over which the channel of model sharing runs as over the relay, and
 * `onDial` gets the other end. The one in the middle passes on over one hop
 * and never further. A socket ends with either hop, with 1006.
 *
 * Nothing of this is signed or kept. It is there only where the rules let
 * members forward and show every member to every other, so that nobody learns
 * of a member by it whom they may not know.
 *
 * Security: who is at the other end is what the channel's handshake proves,
 * and not what a message says: the one in the middle can say anything, and
 * sees only what is encrypted. It passes on for members alone, between two it
 * is connected to, under the name of who sent it, and so much in a minute.
 */
import type { SocketSurface } from '../../runtimeTransport'
import { base64UrlEncode } from '../base64url'
import { concatBytes } from '../bytes'
import type { SpaceMessage } from './messages'

/** One part of what is sent; the longest whole; and what is passed on in a minute, between two members and in all. */
export const PART_BYTES = 32 * 1024
const WHOLE_BYTES_MAX = 1024 * 1024
const PAIR_PER_MINUTE = 256 * 1024
const ALL_PER_MINUTE = 1024 * 1024
/**
 * The same in parts, also small ones; `OWN_PARTS`, what this member sends over one hop itself; `ENDS`, how often it says to
 * one that something is over. Twice all of it, as minutes begin at any time, is no more than the next one listens to.
 */
const PAIR_PARTS = 300
const ALL_PARTS = 800
const OWN_PARTS = 600
const ENDS = 100
/** Sockets that were said to be over, so that it is said once. */
const ENDED_MAX = 256
/** So long a list holds on after the connection it came over ended, for one that says it again. */
const RENEW_MS = 10_000
/** Sockets others open here: of one member, and in all. */
const OPEN_OF_ONE = 4
const OPEN_MAX = 16
const NO_WAY = 1006
const [OPEN, CLOSED] = [1, 3]

export type Via = Extract<SpaceMessage, { t: 'via' }>
export type Neighbour = { member: string; isDirect: boolean }
/** `link`: which connection to them is used now. */
export type Connected = Neighbour & { link: number }

export type ThroughMembers = {
  /** Tells those connected what changed of who is connected here. */
  tell(): void
  /** `link`: the connection it came over. */
  hearPeers(from: string, link: number, list: { n: number; peers: readonly Neighbour[] }): void
  hearVia(from: string, message: Via): void
  /** Null when nobody connected here is connected to them. */
  dial(to: string): SocketSurface | null
  close(): void
}

type Socket = { hop: string; other: string; end(code: number): void; /** Ends it, and says so. */ abort(): void; take(message: Via): void; isTheirs: boolean }
type Listener = (event: unknown) => void

export function createThroughMembers(deps: {
  space: string
  me: string
  now(): number
  /** Whether the rules let members forward and know each other. */
  isOn(): boolean
  /** Whether this member passes on for others. */
  forwards(): boolean
  isMember(member: string): boolean
  /** Those this member is connected to, and not only through another. */
  neighbours(): readonly Connected[]
  isOpen(link: number): boolean
  send(to: string, message: SpaceMessage): void
  onDial?(from: string, socket: SocketSurface): void
}): ThroughMembers {
  const { space, me } = deps
  const tables = new Map<string, { link: number; n: number; ways: ReadonlyMap<string, boolean>; until: number | null }>()
  let lastN = 0
  /** What they were told last, and over which connection: over another it is said again, also when they were gone meanwhile. */
  const told = new Map<string, { link: number; text: string }>()
  const sockets = new Map<string, Socket>()
  const spent = new Map<string, { since: number; bytes: number; parts: number }>()

  const keyOf = (hop: string, other: string, id: string): string => `${hop} ${other} ${id}`
  const isLinked = (member: string): boolean => deps.neighbours().some(one => one.member === member)
  const mayUse = (what: string, bytes: number, most: number, mostParts: number): boolean => {
    const now = deps.now()
    for (const [key, { since }] of spent) if (now - since >= 60_000 || now < since) spent.delete(key)
    const held = spent.get(what) ?? { since: now, bytes: 0, parts: 0 }
    held.bytes += bytes
    held.parts += 1
    spent.set(what, held)
    return held.bytes <= most && held.parts <= mostParts
  }

  const open = (hop: string, other: string, id: string, isTheirs: boolean): SocketSurface => {
    const key = keyOf(hop, other, id)
    const listeners = new Map<string, Set<Listener>>()
    let readyState = OPEN
    let isFirst = !isTheirs
    let parts: Uint8Array[] = []
    let size = 0
    const emit = (type: string, event: object): void => {
      for (const listener of Array.from(listeners.get(type) ?? [])) listener({ type, ...event })
    }
    const say = (rest: Pick<Via, 'data' | 'isMore' | 'end'>): void => {
      deps.send(hop, { t: 'via', space, from: me, to: other, id, isOpening: isFirst, ...rest })
      isFirst = false
    }
    const end = (code: number): void => {
      if (readyState === CLOSED) return
      readyState = CLOSED
      sockets.delete(key)
      emit('close', { code, reason: '', wasClean: false })
      listeners.clear()
    }
    sockets.set(key, {
      hop, other, isTheirs, end,
      abort() {
        say({ data: new Uint8Array(0), isMore: false, end: NO_WAY })
        end(NO_WAY)
      },
      take({ data, isMore, end: code }) {
        size += data.byteLength
        if (size > WHOLE_BYTES_MAX) {
          say({ data: new Uint8Array(0), isMore: false, end: NO_WAY })
          return end(NO_WAY)
        }
        if (data.byteLength > 0) parts.push(data)
        // An end that comes alone is none of a message that was not whole yet.
        const isWhole = !isMore && (code === null || data.byteLength > 0)
        if (isWhole && parts.length > 0) {
          const whole = concatBytes(...parts)
          parts = []
          size = 0
          emit('message', { data: whole.buffer })
        }
        if (code !== null) end(code)
      },
    })
    return {
      get readyState() { return readyState },
      bufferedAmount: 0,
      binaryType: 'arraybuffer',
      send(data: unknown) {
        // Text is for the relay itself, and there is none here.
        if (readyState !== OPEN || typeof data === 'string') return
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer)
        for (let at = 0; at < bytes.byteLength; at += PART_BYTES) {
          if (!mayUse(`own ${hop} ${other}`, 0, 0, PAIR_PARTS) || !mayUse(`own ${hop}`, 0, 0, OWN_PARTS)) {
            say({ data: new Uint8Array(0), isMore: false, end: NO_WAY })
            return end(NO_WAY)
          }
          say({ data: bytes.slice(at, at + PART_BYTES), isMore: at + PART_BYTES < bytes.byteLength, end: null })
        }
      },
      close(code = 1000) {
        if (readyState !== OPEN) return
        say({ data: new Uint8Array(0), isMore: false, end: code })
        end(code)
      },
      addEventListener: (type: string, listener: Listener) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
      removeEventListener: (type: string, listener: Listener) => void listeners.get(type)?.delete(listener),
    } as unknown as SocketSurface
  }

  const dropOld = (): void => {
    for (const [from, table] of Array.from(tables)) {
      if (!deps.isOpen(table.link)) table.until ??= deps.now() + RENEW_MS
      if (!isLinked(from) || (table.until !== null && deps.now() >= table.until)) tables.delete(from)
    }
  }
  /** Ends the sockets whose way is not there any more. */
  const endLost = (): void => {
    for (const { hop, other, end, abort } of Array.from(sockets.values())) {
      if (!deps.isOn() || !isLinked(hop) || !deps.isMember(hop) || tables.get(hop)?.ways.has(other) !== true || !deps.isMember(other)) {
        // The other end may have lost nothing.
        if (isLinked(hop)) abort()
        else end(NO_WAY)
      }
    }
  }
  /**
   * Ends it for `to`, in the name of who is at the other end.
   * Security: once for each, and so often in a minute, or who sends what is refused would have this member send as much.
   */
  const ended = new Set<string>()
  const refuse = (hop: string, other: string, { id }: Via, by = other, to = hop): void => {
    const key = `${hop} ${by} ${to} ${id}`
    if (ended.has(key) || !mayUse(`end ${hop}`, 0, 0, ENDS)) return
    ended.add(key)
    for (const oldest of ended) if (ended.size > ENDED_MAX) ended.delete(oldest)
    deps.send(hop, { t: 'via', space, from: by, to, id, isOpening: false, data: new Uint8Array(0), isMore: false, end: NO_WAY })
  }

  return {
    tell() {
      const all = deps.isOn() ? deps.neighbours().filter(({ member }) => deps.isMember(member)) : []
      dropOld()
      for (const gone of Array.from(told.keys())) if (!deps.isMember(gone)) told.delete(gone)
      for (const { member, link } of all) {
        const peers = deps.forwards() ? all.filter(other => other.member !== member) : []
        const text = JSON.stringify(peers.map(({ member: other, isDirect }) => [other, isDirect]).sort())
        const before = told.get(member)
        if (before ? before.link === link && before.text === text : peers.length === 0) continue
        told.set(member, { link, text })
        lastN = Math.max(lastN + 1, deps.now())
        deps.send(member, { t: 'peers', space, n: lastN, peers: peers.map(({ member: other, isDirect }) => ({ member: other, isDirect })) })
      }
      endLost()
    },
    hearPeers(from, link, { n, peers }) {
      // It can come before the rules that it is used by.
      const before = tables.get(from)
      // They can come in another order than they were said, over two connections.
      if (!isLinked(from) || (before && n <= before.n && deps.isOpen(before.link))) return
      tables.set(from, { link, n, until: null, ways: new Map(peers.map(({ member, isDirect }) => [member, isDirect])) })
      endLost()
    },
    hearVia(from, message) {
      const { from: other, to, id, data } = message
      if (!deps.isOn() || !isLinked(from) || !deps.isMember(from)) return
      if (to !== me) {
        if (other !== from) return
        const mayPass = deps.forwards() && deps.isMember(to) && isLinked(to)
          && mayUse(`${from} ${to}`, data.byteLength, PAIR_PER_MINUTE, PAIR_PARTS) && mayUse('all', data.byteLength, ALL_PER_MINUTE, ALL_PARTS)
        if (mayPass) return deps.send(to, message)
        // What misses a part is worth nothing, so both hear that it is over.
        if (message.end === null) refuse(from, to, message)
        if (deps.isMember(to) && isLinked(to)) refuse(to, from, message)
        return
      }
      if (other === me || !deps.isMember(other)) return
      const held = sockets.get(keyOf(from, other, id))
      if (held) return held.take(message)
      if (message.end !== null) return
      // It belongs to one that ended here, or to this member before a restart.
      if (!message.isOpening) return refuse(from, other, message, me, other)
      const theirs = Array.from(sockets.values()).filter(({ isTheirs }) => isTheirs)
      const isFull = theirs.length >= OPEN_MAX || theirs.filter(one => one.other === other).length >= OPEN_OF_ONE
      if (!deps.onDial || isFull) return refuse(from, other, message, me, other)
      // The table of the one in the middle may be later than what it passes on.
      const link = deps.neighbours().find(({ member }) => member === from)!.link
      const known = tables.get(from)
      if (!known?.ways.has(other)) tables.set(from, { link, n: known?.n ?? 0, until: null, ways: new Map([...(known?.ways ?? []), [other, false]]) })
      deps.onDial(other, open(from, other, id, true))
      sockets.get(keyOf(from, other, id))?.take(message)
    },
    dial(to) {
      if (!deps.isOn() || to === me || !deps.isMember(to)) return null
      dropOld()
      const hops = deps.neighbours().filter(({ member }) => deps.isMember(member) && tables.get(member)?.ways.has(to))
      const rank = ({ member, isDirect }: Neighbour): number => Number(isDirect) + Number(tables.get(member)!.ways.get(to))
      const [best] = hops.sort((a, b) => rank(b) - rank(a))
      return best ? open(best.member, to, base64UrlEncode(crypto.getRandomValues(new Uint8Array(8))), false) : null
    },
    close() {
      for (const { abort } of Array.from(sockets.values())) abort()
    },
  }
}
