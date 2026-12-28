/**
 * Contract: what the runtime and the runtime host page say to each other about
 * direct connections (F-47). The runtime's worker cannot open one, so a page
 * holds it. Each connection has a MessagePort of its own, handed over with a
 * `PeerRequest`; a port that closes ends its connection.
 */
export type PeerRequest = {
  type: 'peer.open'
  /** STUN addresses; none: only addresses of the local network are tried. */
  stun: readonly string[]
  /** The other side's description; absent when this side begins. */
  offer?: string
}

export type ToPeerPage = { t: 'answer'; sdp: string } | { t: 'data'; data: ArrayBuffer } | { t: 'close' }

export type FromPeerPage =
  /** This side's description, for the other one. */
  | { t: 'description'; sdp: string }
  | { t: 'open' }
  | { t: 'data'; data: ArrayBuffer }
  /** That many bytes given to `data` have left the page's own queue. */
  | { t: 'sent'; bytes: number }
  | { t: 'closed' }

const DESCRIPTION_MAX = 16 * 1024

/**
 * Whether `value` can be a description of a connection that carries data only.
 *
 * Security: it comes from the other person's computer. One that asks for
 * sound or pictures is refused, and so is one of an unlikely length.
 */
export function isDescription(value: unknown): value is string {
  return typeof value === 'string' && value.length <= DESCRIPTION_MAX && value.startsWith('v=0') &&
    /^m=application /m.test(value) && !/^m=(?!application )/m.test(value)
}
