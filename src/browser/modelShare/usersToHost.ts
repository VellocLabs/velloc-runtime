/**
 * Contract: tells the host who is using the models this computer shares
 * (F-47), so that it can ask before it quits. Told whenever that may have
 * changed, to each new port, and every `AGAIN_MS` while there is somebody:
 * what the host was told runs out there by itself, also while a reply runs.
 *
 * A host that does not list `appInfo.setSharedModelUsers` is told nothing.
 */
import { createNativePrimitives } from '../bridge/nativePrimitives'
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import type { ModelUser } from './sharer/modelUsers'
import type { ShareInviteHost } from './waitingInvite'

export const SET_USERS_PRIMITIVE = 'appInfo.setSharedModelUsers'
const AGAIN_MS = 5 * 60_000
/** The most the host takes for one person. */
const REMAINING_MAX_MS = 30 * 60_000

let read: () => readonly ModelUser[] = () => []
let followed: { transport: BrowserBridgeTransport; send(remainingMs: number[]): void; said: number } | null = null
let again: ReturnType<typeof setTimeout> | undefined

function say(isNewPort = false): void {
  clearTimeout(again)
  if (!followed) return
  const nowMs = Date.now()
  const remainingMs = read().map(({ until }) => Math.min(until - nowMs, REMAINING_MAX_MS)).filter(ms => ms > 0)
  if (remainingMs.length > 0) again = setTimeout(() => say(), AGAIN_MS)
  // Nobody then and nobody now. A new port may take the place of one that was told of somebody.
  else if (followed.said === 0 && !isNewPort) return
  followed.said = remainingMs.length
  followed.send(remainingMs)
}

/** `users` answers who is using the models at the moment it is asked, and may have a new answer now. */
export function sayModelUsers(users: () => readonly ModelUser[]): void {
  read = users
  say()
}

/** Called on every port attach, manifest and detach; one port is told at a time, and none once it is gone. */
export function followUsersHost(host: ShareInviteHost): void {
  const manifest = host.manifest()
  const transport = manifest?.primitives?.includes(SET_USERS_PRIMITIVE) ? host.transport() : null
  if ((followed?.transport ?? null) === transport) return
  followed = null
  if (transport && manifest) {
    const { appInfo } = createNativePrimitives({ transport, createRequestId: host.createRequestId, manifest })
    followed = {
      transport,
      said: 0,
      send: remainingMs => {
        appInfo.setSharedModelUsers(remainingMs).catch(() => console.warn('[modelShare] the host was not told who uses the models'))
      },
    }
  }
  say(true)
}
