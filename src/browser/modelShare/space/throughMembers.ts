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
/** Sockets others open here: of one member, and in all. */
const OPEN_OF_ONE = 4
const OPEN_MAX = 16
const NO_WAY = 1006
const [OPEN, CLOSED] = [1, 3]

export type Via = Extract<SpaceMessage, { t: 'via' }>
export type Neighbour = { member: string; isDirect: boolean }

export type ThroughMembers = {
  /** Tells those connected what changed of who is connected here. */
  tell(): void
  hearPeers(from: string, peers: readonly Neighbour[]): void
  hearVia(from: string, message: Via): void
  /** Null when nobody connected here is connected to them. */
  dial(to: string): SocketSurface | null
  close(): void
}

type Socket = { hop: string; other: string; end(code: number): void; take(message: Via): void; isTheirs: boolean }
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
  neighbours(): readonly Neighbour[]
  send(to: string, message: SpaceMessage): void
  onDial?(from: string, socket: SocketSurface): void
}): ThroughMembers {
  const { space, me } = deps
  const tables = new Map<string, ReadonlyMap<string, boolean>>()
  const told = new Map<string, string>()
  const sockets = new Map<string, Socket>()
  const spent = new Map<string, { since: number; bytes: number }>()

  const keyOf = (hop: string, other: string, id: string): string => `${hop} ${other} ${id}`
  const isLinked = (member: string): boolean => deps.neighbours().some(one => one.member === member)
  const mayUse = (what: string, bytes: number, most: number): boolean => {
    const now = deps.now()
    const before = spent.get(what)
    const held = before && now - before.since < 60_000 && now >= before.since ? before : { since: now, bytes: 0 }
    held.bytes += bytes
    spent.set(what, held)
    return held.bytes <= most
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
      take({ data, isMore, end: code }) {
        size += data.byteLength
        if (size > WHOLE_BYTES_MAX) {
          say({ data: new Uint8Array(0), isMore: false, end: NO_WAY })
          return end(NO_WAY)
        }
        if (data.byteLength > 0) parts.push(data)
        if (!isMore && parts.length > 0) {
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

  /** Ends the sockets whose way is not there any more. */
  const endLost = (): void => {
    for (const { hop, other, end } of Array.from(sockets.values())) {
      if (!deps.isOn() || !isLinked(hop) || tables.get(hop)?.has(other) !== true || !deps.isMember(other)) end(NO_WAY)
    }
  }
  const refuse = (to: string, other: string, { id }: Via): void =>
    deps.send(to, { t: 'via', space, from: other, to, id, isOpening: false, data: new Uint8Array(0), isMore: false, end: NO_WAY })

  return {
    tell() {
      const all = deps.isOn() ? deps.neighbours().filter(({ member }) => deps.isMember(member)) : []
      for (const gone of Array.from(tables.keys())) if (!isLinked(gone)) tables.delete(gone)
      for (const gone of Array.from(told.keys())) if (!all.some(({ member }) => member === gone)) told.delete(gone)
      for (const { member } of all) {
        const peers = deps.forwards() ? all.filter(other => other.member !== member) : []
        const text = JSON.stringify(peers.map(({ member: other, isDirect }) => [other, isDirect]).sort())
        if (text === (told.get(member) ?? '[]')) continue
        told.set(member, text)
        deps.send(member, { t: 'peers', space, peers })
      }
      endLost()
    },
    hearPeers(from, peers) {
      // It can come before the rules that it is used by.
      if (!isLinked(from)) return
      tables.set(from, new Map(peers.map(({ member, isDirect }) => [member, isDirect])))
      endLost()
    },
    hearVia(from, message) {
      const { from: other, to, id, data } = message
      if (!deps.isOn() || !isLinked(from) || !deps.isMember(from)) return
      if (to !== me) {
        if (other !== from) return
        const mayPass = deps.forwards() && deps.isMember(to) && isLinked(to)
          && mayUse(`${from} ${to}`, data.byteLength, PAIR_PER_MINUTE) && mayUse('all', data.byteLength, ALL_PER_MINUTE)
        if (mayPass) return deps.send(to, message)
        // What misses a part is worth nothing, so both hear that it is over.
        if (message.end === null) refuse(from, to, message)
        if (deps.isMember(to) && isLinked(to)) refuse(to, from, message)
        return
      }
      if (other === me || !deps.isMember(other)) return
      const held = sockets.get(keyOf(from, other, id))
      if (held) return held.take(message)
      if (!message.isOpening || message.end !== null) return
      const theirs = Array.from(sockets.values()).filter(({ isTheirs }) => isTheirs)
      const isFull = theirs.length >= OPEN_MAX || theirs.filter(one => one.other === other).length >= OPEN_OF_ONE
      if (!deps.onDial || isFull) return deps.send(from, { t: 'via', space, from: me, to: other, id, isOpening: false, data: new Uint8Array(0), isMore: false, end: NO_WAY })
      // The table of the one in the middle may be later than what it passes on.
      if (!tables.get(from)?.has(other)) tables.set(from, new Map([...(tables.get(from) ?? []), [other, false]]))
      deps.onDial(other, open(from, other, id, true))
      sockets.get(keyOf(from, other, id))?.take(message)
    },
    dial(to) {
      if (!deps.isOn() || to === me || !deps.isMember(to)) return null
      const hops = deps.neighbours().filter(({ member }) => deps.isMember(member) && tables.get(member)?.has(to))
      const rank = ({ member, isDirect }: Neighbour): number => Number(isDirect) + Number(tables.get(member)!.get(to))
      const [best] = hops.sort((a, b) => rank(b) - rank(a))
      return best ? open(best.member, to, base64UrlEncode(crypto.getRandomValues(new Uint8Array(8))), false) : null
    },
    close() {
      for (const { end } of Array.from(sockets.values())) end(NO_WAY)
    },
  }
}
