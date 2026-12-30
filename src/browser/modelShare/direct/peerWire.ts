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
  /** The way between the two is interrupted, or there again. */
  | { t: 'interrupted' }
  | { t: 'restored' }
  | { t: 'data'; data: ArrayBuffer }
  /** That many bytes given to `data` have left the page's own queue. */
  | { t: 'sent'; bytes: number }
  | { t: 'closed' }

const DESCRIPTION_MAX = 16 * 1024
/** Addresses taken from one description; a computer has a few. */
const CANDIDATES_MAX = 24

/** `address` can be another computer: on the local network or beyond it. */
function isReachable(address: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(address)
  if (v4) {
    const [first, second] = [Number(v4[1]), Number(v4[2])]
    return first > 0 && first < 224 && first !== 127 && !(first === 169 && second === 254)
  }
  // Unspecified, loopback and mapped IPv4 addresses all begin with two colons.
  if (address.includes(':')) return /^[0-9a-f:]+$/i.test(address) && !address.startsWith('::') && !/^f(?:e[89a-f]|f)/i.test(address)
  // The only names a browser gives in place of an address are made up for one connection.
  return /^[0-9a-f-]{36}\.local$/i.test(address)
}

/**
 * `sdp` with the candidates this side is ready to try.
 *
 * Security: each candidate has this computer send packets to an address the
 * other person's computer names. This computer itself, link-local and
 * multicast addresses, names to be looked up, and TCP are left out, and there
 * is a limit to how many.
 */
export function withTriedCandidates(sdp: string): string {
  let taken = 0
  return sdp.split('\n').filter(line => {
    if (!/^\s*a=candidate:/i.test(line)) return true
    const [, , transport = '', , address = ''] = line.trim().split(/\s+/)
    return transport.toLowerCase() === 'udp' && isReachable(address) && (taken += 1) <= CANDIDATES_MAX
  }).join('\n')
}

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
