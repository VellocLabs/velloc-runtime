/**
 * Contract: one direct connection as the runtime sees it (F-47): the socket
 * surface the encrypted channel runs over, binary messages only. It is
 * CONNECTING until the two computers reached each other, then `open` fires;
 * `close` fires once, with code 1006 unless this side closed. `description`
 * is for the other side, whose own is given to `accept` when this side began.
 * Addresses found after a description follow it: `moreAddresses` gives this side's, `addAddresses` takes the other's.
 * `interrupted` and `restored` fire while it is open: `giveUpWhenAwaited`.
 *
 * Security: that it opened proves nothing about who is there. The channel's
 * handshake runs over it like over the relay.
 */
import type { SocketSurface } from '../../runtimeTransport'
import { hasDirectPage, onPageLost, openPeerPort } from './directPage'
import {
  CANDIDATES_MAX, addressRoom, isAddressList, isDescription, triedAddresses, withTriedCandidates, type FromPeerPage, type PeerAddress, type ToPeerPage,
} from './peerWire'

/**
 * All are asked at once, and each learns this computer's public address. The
 * first belongs to the company that runs the relay. The other two answer in
 * mainland China, are run by others, and may go away without notice.
 */
const STUN = ['stun:stun.cloudflare.com:3478', 'stun:stun.hitv.com:3478', 'stun:stun.chat.bilibili.com:3478']
/** A development relay on this machine: nothing leaves it. */
export const stunFor = (relayBase: string): readonly string[] => (relayBase.startsWith('wss://') ? STUN : [])

export type DirectConnection = {
  socket: SocketSurface
  /** Rejects when the connection ended before there was one. */
  description: Promise<string>
  accept(answer: string): void
  addAddresses(addresses: readonly PeerAddress[]): void
  /**
   * Resolves with some of those found and not given yet, once there are any: as many as one list may have. Null: there will be none, the
   * connection is open or over, or somebody else asked meanwhile.
   */
  moreAddresses(): Promise<PeerAddress[] | null>
  /** Whether every address of this side is known. */
  isGathered(): boolean
}

/**
 * Makes an open direct connection. `exchange` gives the other side this one's description and answers theirs.
 * `passOn` gives it addresses that follow; with null it waits for theirs instead. Rejects when there is no way.
 */
export type ReachDirectly = (
  exchange: (offer: string) => Promise<unknown>,
  passOn?: (own: PeerAddress[] | null) => Promise<unknown>,
) => Promise<SocketSurface>

const [CONNECTING, OPEN, CLOSING, CLOSED] = [0, 1, 2, 3]
type Listener = (event: unknown) => void

/** Null when this runtime has no page that can hold one. */
export function openDirect(
  stun: readonly string[],
  offer?: string,
  open: typeof openPeerPort = openPeerPort,
): DirectConnection | null {
  const room = addressRoom()
  const port = open({ type: 'peer.open', stun, ...(offer !== undefined ? { offer: withTriedCandidates(offer, room) } : {}) })
  if (!port) return null
  const listeners = new Map<string, Set<Listener>>()
  let readyState = CONNECTING
  let unsent = 0
  let closedWith = 1006
  let isGathered = false
  const found: PeerAddress[] = []
  let giveAddresses: ((addresses: PeerAddress[] | null) => void) | null = null
  let described!: { resolve(sdp: string): void; reject(error: Error): void }
  const description = new Promise<string>((resolve, reject) => (described = { resolve, reject }))
  description.catch(() => undefined)

  const emit = (type: string, event: Record<string, unknown>): void => {
    for (const listener of Array.from(listeners.get(type) ?? [])) listener({ type, ...event })
  }
  const say = (message: ToPeerPage, transfer: Transferable[] = []): void => port.postMessage(message, transfer)
  /** Answers who waits for addresses, if there is an answer. */
  const tellAddresses = (): void => {
    const isPending = readyState === CONNECTING
    if (!giveAddresses || (isPending && found.length === 0 && !isGathered)) return
    const give = giveAddresses
    giveAddresses = null
    give(isPending && found.length > 0 ? found.splice(0, CANDIDATES_MAX) : null)
  }
  const finish = (): void => {
    if (readyState === CLOSED) return
    readyState = CLOSED
    tellAddresses()
    unsent = 0
    forget()
    port.close()
    described.reject(new Error('no direct connection'))
    emit('close', { code: closedWith, reason: '', wasClean: false })
    listeners.clear()
  }

  port.addEventListener('message', (event: MessageEvent<FromPeerPage>) => {
    const message = event.data
    if (readyState === CLOSED) return
    if (message.t === 'description') described.resolve(message.sdp)
    else if (message.t === 'address' || message.t === 'gathered') {
      if (message.t === 'address') found.push(message.address)
      else isGathered = true
      tellAddresses()
    } else if (message.t === 'data') emit('message', { data: message.data })
    else if (message.t === 'sent') unsent -= message.bytes
    else if (message.t === 'closed') finish()
    else if (message.t === 'interrupted' || message.t === 'restored') emit(message.t, {})
    else if (readyState === CONNECTING) {
      readyState = OPEN
      tellAddresses()
      emit('open', {})
    }
  })
  port.addEventListener('close', finish)
  const forget = onPageLost(finish)
  port.start()

  const socket = {
    get readyState(): number {
      return readyState
    },
    get bufferedAmount(): number {
      return unsent
    },
    binaryType: 'arraybuffer' as BinaryType,
    send(data: unknown): void {
      if (readyState === CONNECTING) throw new Error('the direct connection is not open yet')
      if (readyState !== OPEN) return
      if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) throw new TypeError('a direct connection carries bytes only')
      const own = (data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)).slice()
      unsent += own.byteLength
      say({ t: 'data', data: own.buffer }, [own.buffer])
    },
    close(code = 1000): void {
      if (readyState >= CLOSING) return
      const wasOpen = readyState === OPEN
      closedWith = code
      readyState = CLOSING
      say({ t: 'close' })
      if (!wasOpen) finish()
    },
    addEventListener(type: string, listener: Listener): void {
      let set = listeners.get(type)
      if (!set) listeners.set(type, (set = new Set()))
      set.add(listener)
    },
    removeEventListener(type: string, listener: Listener): void {
      listeners.get(type)?.delete(listener)
    },
  }

  return {
    socket: socket as unknown as SocketSurface,
    description,
    accept: answer => say({ t: 'answer', sdp: withTriedCandidates(answer, room) }),
    addAddresses(addresses) {
      if (readyState !== CONNECTING) return
      for (const address of triedAddresses(addresses, room)) say({ t: 'address', address })
    },
    moreAddresses() {
      giveAddresses?.(null)
      return new Promise(resolve => {
        giveAddresses = resolve
        tellAddresses()
      })
    },
    isGathered: () => isGathered,
  }
}

/** Resolves when `socket` is open; rejects when it closed instead. */
export function whenOpen(socket: SocketSurface): Promise<void> {
  if (socket.readyState === OPEN) return Promise.resolve()
  if (socket.readyState !== CONNECTING) return Promise.reject(new Error('no direct connection'))
  return new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve())
    socket.addEventListener('close', () => reject(new Error('no direct connection')))
  })
}

/** An interruption is waited out this long while something is under way. */
const AWAITED_MS = 8_000

/** Closes a direct connection that is interrupted for `AWAITED_MS` while `isAwaited`: what waits for it can go another way. */
export function giveUpWhenAwaited(socket: SocketSurface, isAwaited: () => boolean): void {
  let timer: ReturnType<typeof setInterval> | undefined
  const listen = (type: string, listener: () => void): void =>
    (socket as unknown as EventTarget).addEventListener(type, listener)
  listen('interrupted', () => {
    clearInterval(timer)
    timer = setInterval(() => {
      if (isAwaited()) socket.close(1000)
    }, AWAITED_MS)
  })
  for (const over of ['restored', 'close']) listen(over, () => clearInterval(timer))
}

/** Exchanges the addresses that follow, while `made` is not open. One that gets lost is a chance less, no failure. */
function passAddresses(made: DirectConnection, passOn: (own: PeerAddress[] | null) => Promise<unknown>, areMoreToCome: boolean): void {
  const give = async (): Promise<void> => {
    for (let own = await made.moreAddresses(); own; own = await made.moreAddresses()) {
      try {
        await passOn(own)
      } catch {
        // Those found later are still given.
      }
    }
  }
  const take = async (): Promise<void> => {
    for (let asked = 0; asked < CANDIDATES_MAX && made.socket.readyState === CONNECTING; asked += 1) {
      const { addresses } = ((await passOn(null)) ?? {}) as { addresses?: unknown }
      if (!isAddressList(addresses) || addresses.length === 0) return
      made.addAddresses(addresses)
    }
  }
  give().catch(() => undefined)
  if (areMoreToCome) take().catch(() => undefined)
}

/** The side that begins: how to reach the other one once descriptions can be exchanged. Null when this runtime cannot. */
export function reachDirectly(
  relayBase: string,
  open: typeof openPeerPort | null = hasDirectPage() ? openPeerPort : null,
): ReachDirectly | null {
  if (!open) return null
  return async (exchange, passOn) => {
    const made = openDirect(stunFor(relayBase), undefined, open)
    if (!made) throw new Error('no direct connection')
    try {
      const reply = (await exchange(await made.description)) as { answer?: unknown; more?: unknown } | null
      if (!isDescription(reply?.answer)) throw new Error('no direct connection')
      made.accept(reply.answer)
      if (passOn) passAddresses(made, passOn, reply.more === true)
      await whenOpen(made.socket)
      return made.socket
    } catch (error) {
      made.socket.close()
      throw error
    }
  }
}
