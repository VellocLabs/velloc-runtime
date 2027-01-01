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

/** One address of a side, found after its description was given; `of` says which connection it belongs to. */
export type PeerAddress = { candidate: string; of: string }

export type ToPeerPage = { t: 'answer'; sdp: string } | { t: 'address'; address: PeerAddress } | { t: 'data'; data: ArrayBuffer } | { t: 'close' }

export type FromPeerPage =
  /** This side's description, for the other one. */
  | { t: 'description'; sdp: string }
  /** One the description does not have. */
  | { t: 'address'; address: PeerAddress }
  /** No further address will be found. */
  | { t: 'gathered' }
  | { t: 'open' }
  /** The way between the two is interrupted, or there again. */
  | { t: 'interrupted' }
  | { t: 'restored' }
  | { t: 'data'; data: ArrayBuffer }
  /** That many bytes given to `data` have left the page's own queue. */
  | { t: 'sent'; bytes: number }
  | { t: 'closed' }

const DESCRIPTION_MAX = 16 * 1024
/** Addresses taken for one connection; a computer has a few. */
export const CANDIDATES_MAX = 24
/** How many more addresses of the other side one connection takes. */
export type AddressRoom = { left: number }
export const addressRoom = (): AddressRoom => ({ left: CANDIDATES_MAX })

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

function isTried(candidate: string): boolean {
  const [, , transport = '', , address = ''] = candidate.trim().split(/\s+/)
  return transport.toLowerCase() === 'udp' && isReachable(address)
}

/**
 * `sdp` with the candidates this side is ready to try.
 *
 * Security: each candidate has this computer send packets to an address the
 * other person's computer names. This computer itself, link-local and
 * multicast addresses, names to be looked up, and TCP are left out, and there
 * is a limit to how many. Those that follow the description count with it.
 */
export function withTriedCandidates(sdp: string, room: AddressRoom = addressRoom()): string {
  return sdp.split('\n').filter(line => {
    if (!/^\s*a=candidate:/i.test(line)) return true
    return isTried(line) && (room.left -= 1) >= 0
  }).join('\n')
}

/** Those of `addresses` this side is ready to try, by the rule of `withTriedCandidates`. */
export function triedAddresses(addresses: readonly PeerAddress[], room: AddressRoom): PeerAddress[] {
  return addresses.filter(({ candidate }) => isTried(candidate) && (room.left -= 1) >= 0)
}

/**
 * Whether `value` is a list of addresses that follow a description.
 *
 * Security: it comes from the other person's computer. Each is one line.
 */
export function isAddressList(value: unknown): value is PeerAddress[] {
  return Array.isArray(value) && value.length <= CANDIDATES_MAX && value.every((item: unknown) => {
    const { candidate, of } = (item ?? {}) as Record<string, unknown>
    return typeof candidate === 'string' && /^candidate:[\x20-\x7e]{1,500}$/.test(candidate) &&
      typeof of === 'string' && /^[\w+/-]{1,256}$/.test(of)
  })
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
