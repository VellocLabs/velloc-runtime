/**
 * Contract: tells the host whether this computer serves shared models (F-47),
 * so that it keeps running and the system stays awake, whether or not anybody
 * is connected. Told when it changes, and to each new port. Nothing is said
 * while it is not known: the host holds what the runtime before this one said.
 *
 * A host that does not list `appInfo.setServingSharedModels` is told nothing.
 */
import { createNativePrimitives } from '../bridge/nativePrimitives'
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import type { ShareInviteHost } from './waitingInvite'

export const SET_SERVING_PRIMITIVE = 'appInfo.setServingSharedModels'
/** How long after a call that failed it is made again. */
const AGAIN_MS = 10_000

/** Null: not known yet. */
export type IsServing = () => boolean | null

type Followed = { transport: BrowserBridgeTransport; send(serving: boolean): Promise<void>; said: boolean | null }

let read: IsServing = () => null
let followed: Followed | null = null
let again: ReturnType<typeof setTimeout> | undefined

function say(): void {
  const host = followed
  const serving = read()
  if (!host || serving === null || serving === host.said) return
  host.said = serving
  host.send(serving).catch(() => {
    if (host.said === serving) host.said = null
    // Nothing else may change for a long time.
    clearTimeout(again)
    again = setTimeout(say, AGAIN_MS)
    console.warn('[modelShare] the host was not told whether models are shared')
  })
}

/** `isServing` answers at the moment it is asked, and may have a new answer now. */
export function sayServing(isServing: IsServing): void {
  read = isServing
  say()
}

/** Whether the host keeps running while models are shared, with background apps off too. */
export function hostStaysForSharing(): boolean {
  return followed !== null
}

/** Called on every port attach, manifest and detach; one port is told at a time, and none once it is gone. */
export function followServingHost(host: ShareInviteHost): void {
  const manifest = host.manifest()
  const transport = manifest?.primitives?.includes(SET_SERVING_PRIMITIVE) ? host.transport() : null
  if ((followed?.transport ?? null) === transport) return
  followed = null
  clearTimeout(again)
  if (transport && manifest) {
    const { appInfo } = createNativePrimitives({ transport, createRequestId: host.createRequestId, manifest })
    followed = { transport, said: null, send: serving => appInfo.setServingSharedModels(serving) }
  }
  say()
}
