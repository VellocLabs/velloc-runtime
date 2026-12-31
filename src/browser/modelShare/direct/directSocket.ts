/**
 * Contract: one direct connection as the runtime sees it (F-47): the socket
 * surface the encrypted channel runs over, binary messages only. It is
 * CONNECTING until the two computers reached each other, then `open` fires;
 * `close` fires once, with code 1006 unless this side closed. `description`
 * is for the other side, whose own is given to `accept` when this side began.
 * `interrupted` and `restored` fire while it is open: `giveUpWhenAwaited`.
 *
 * Security: that it opened proves nothing about who is there. The channel's
 * handshake runs over it like over the relay.
 */
import type { SocketSurface } from '../../runtimeTransport'
import { hasDirectPage, onPageLost, openPeerPort } from './directPage'
import { isDescription, withTriedCandidates, type FromPeerPage, type ToPeerPage } from './peerWire'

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
}

const [CONNECTING, OPEN, CLOSING, CLOSED] = [0, 1, 2, 3]
type Listener = (event: unknown) => void

/** Null when this runtime has no page that can hold one. */
export function openDirect(
  stun: readonly string[],
  offer?: string,
  open: typeof openPeerPort = openPeerPort,
): DirectConnection | null {
  const port = open({ type: 'peer.open', stun, ...(offer !== undefined ? { offer: withTriedCandidates(offer) } : {}) })
  if (!port) return null
  const listeners = new Map<string, Set<Listener>>()
  let readyState = CONNECTING
  let unsent = 0
  let closedWith = 1006
  let described!: { resolve(sdp: string): void; reject(error: Error): void }
  const description = new Promise<string>((resolve, reject) => (described = { resolve, reject }))
  description.catch(() => undefined)

  const emit = (type: string, event: Record<string, unknown>): void => {
    for (const listener of Array.from(listeners.get(type) ?? [])) listener({ type, ...event })
  }
  const say = (message: ToPeerPage, transfer: Transferable[] = []): void => port.postMessage(message, transfer)
  const finish = (): void => {
    if (readyState === CLOSED) return
    readyState = CLOSED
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
    else if (message.t === 'data') emit('message', { data: message.data })
    else if (message.t === 'sent') unsent -= message.bytes
    else if (message.t === 'closed') finish()
    else if (message.t === 'interrupted' || message.t === 'restored') emit(message.t, {})
    else if (readyState === CONNECTING) {
      readyState = OPEN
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
    accept: answer => say({ t: 'answer', sdp: withTriedCandidates(answer) }),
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

/** The side that begins: how to reach the other one once descriptions can be exchanged. Null when this runtime cannot. */
export function reachDirectly(
  relayBase: string,
  open: typeof openPeerPort | null = hasDirectPage() ? openPeerPort : null,
): ((exchange: (offer: string) => Promise<unknown>) => Promise<SocketSurface>) | null {
  if (!open) return null
  return async exchange => {
    const made = openDirect(stunFor(relayBase), undefined, open)
    if (!made) throw new Error('no direct connection')
    try {
      const reply = (await exchange(await made.description)) as { answer?: unknown } | null
      if (!isDescription(reply?.answer)) throw new Error('no direct connection')
      made.accept(reply.answer)
      await whenOpen(made.socket)
      return made.socket
    } catch (error) {
      made.socket.close()
      throw error
    }
  }
}
