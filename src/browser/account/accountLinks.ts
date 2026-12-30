/**
 * Contract: the account links opened on this computer (F-48), which bring the
 * code of a sign-in back from the browser. Says that one arrived; the host
 * keeps the code until a sign-in that waits for one takes it.
 *
 * Security: any web page can have such a link opened. A code is only ever
 * tried together with the verifier of a sign-in this runtime began.
 */
import { createNativePrimitives } from '../bridge/nativePrimitives'
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import type { ShareInviteHost } from '../modelShare/waitingInvite'

/** The code in an account link; any web page can have one opened. */
export const isLinkCode = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{43}$/.test(value)

const listeners = new Set<() => void>()
let host: ShareInviteHost | null = null
let followed: { transport: BrowserBridgeTransport; stop: () => void } | null = null

/** Called on every port attach, manifest and detach; one port is followed at a time. */
export function followAccountLinks(next: ShareInviteHost): void {
  host = next
  const transport = next.manifest()?.primitives?.includes('appInfo.takeAccountLink') ? next.transport() : null
  if ((followed?.transport ?? null) === transport) return
  followed?.stop()
  followed = null
  if (!transport) return
  const tell = (): void => { for (const listener of [...listeners]) listener() }
  const stop = transport.subscribeEvents?.(event => {
    if (event.route.capability === 'appInfo' && event.route.action === 'onAccountLinkArrived') tell()
  })
  followed = { transport, stop: stop ?? (() => {}) }
  // One may have arrived while no port was there.
  tell()
}

export function onAccountLink(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The code the host keeps, once; null when there is none. */
export async function takeAccountLink(): Promise<string | null> {
  const transport = followed?.transport
  const manifest = host?.manifest()
  if (!host || !transport || !manifest) return null
  const { appInfo } = createNativePrimitives({ transport, createRequestId: host.createRequestId, manifest })
  const { code } = await appInfo.takeAccountLink()
  return isLinkCode(code) ? code : null
}
