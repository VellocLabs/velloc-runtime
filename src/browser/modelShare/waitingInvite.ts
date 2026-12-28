/**
 * Contract: the invite of the last link opened on this computer (F-47), taken
 * from the host and kept, in memory only, until a window takes it. A newer one
 * replaces it. Nothing here reads, redeems or connects.
 *
 * Security: any web page can have the system open such a link. What a window
 * may show is only text of an invite's shape; anything else is dropped.
 */
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import { createNativePrimitives } from '../bridge/nativePrimitives'
import type { BrowserHostManifest } from '../bridge/protocol/manifest'

/** Listed by a host that takes invite links and pushes `appInfo.onShareInviteArrived`. */
export const TAKE_SHARE_INVITE_PRIMITIVE = 'appInfo.takeShareInvite'

const INVITE_SHAPE = /^vshare[0-9]{1,6}\.[A-Za-z0-9_-]{1,4096}$/

export class WaitingInvite {
  private current: { id: string; code: string } | null = null
  private count = 0
  private readonly listeners = new Set<() => void>()

  /** Names the waiting invite without telling it; null while none waits. */
  get id(): string | null {
    return this.current?.id ?? null
  }

  put(code: string): void {
    if (!INVITE_SHAPE.test(code)) return
    this.count += 1
    this.current = { id: String(this.count), code }
    this.tell()
  }

  /** The invite, for the first who asks for it by its id. */
  take(id: string): string | null {
    if (this.current?.id !== id) return null
    const { code } = this.current
    this.current = null
    this.tell()
    return code
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

/** The runtime's one. */
export const waitingInvite = new WaitingInvite()

export type ShareInviteHost = {
  transport(): BrowserBridgeTransport | null
  manifest(): Pick<BrowserHostManifest, 'capabilities' | 'primitives'> | null
  createRequestId(): string
}

let shareHost: ShareInviteHost | null = null

/** The host as `followShareInvites` was last given it. */
export const currentShareHost = (): ShareInviteHost | null => shareHost

/** The host port that is followed, and how to stop. */
let followed: { transport: BrowserBridgeTransport; stop: () => void } | null = null

/**
 * Takes what the host holds now and whatever it says arrived later. Called on
 * every port attach and manifest; one port is followed at a time.
 */
export function followShareInvites(host: ShareInviteHost): void {
  shareHost = host
  const manifest = host.manifest()
  const transport = manifest?.primitives?.includes(TAKE_SHARE_INVITE_PRIMITIVE) ? host.transport() : null
  if ((followed?.transport ?? null) === transport) return
  followed?.stop()
  followed = null
  if (!transport) return
  const { appInfo } = createNativePrimitives({
    transport,
    createRequestId: host.createRequestId,
    manifest: manifest ?? undefined,
  })
  const take = (): void => {
    appInfo.takeShareInvite().then(
      ({ code }) => { if (typeof code === 'string') waitingInvite.put(code) },
      () => console.warn('[modelShare] the host did not hand over the opened invite'),
    )
  }
  const stop = transport.subscribeEvents?.(event => {
    if (event.route.capability === 'appInfo' && event.route.action === 'onShareInviteArrived') take()
  })
  followed = { transport, stop: stop ?? (() => {}) }
  take()
}
