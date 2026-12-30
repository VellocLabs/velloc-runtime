/**
 * Contract: which of this computer's keys is in use, told whenever that may
 * have changed (P-3): after the host is there, and each time it says so. The
 * same id may be told again. Nothing is told while the host cannot tell it.
 */
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import { createNativePrimitives } from '../bridge/nativePrimitives'
import type { DeviceKeyHost } from './deviceKey'

/** `keyId`: null when the slot in use has no key. */
export type KeyInUseListener = (keyId: string | null) => void

const listeners = new Set<KeyInUseListener>()

export function onKeyInUse(listener: KeyInUseListener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function tell(keyId: unknown): void {
  for (const listener of [...listeners]) listener(typeof keyId === 'string' ? keyId : null)
}

/** When to ask again after the host did not answer, in milliseconds; after the last one no more. */
const AGAIN_MS = [1_000, 5_000, 30_000]

let followed: { transport: BrowserBridgeTransport; stop: () => void } | null = null

/** Called on every port attach, manifest and detach; one port is followed at a time, and none once it is gone. */
export function followKeyInUse(host: DeviceKeyHost): void {
  const manifest = host.manifest()
  const transport = manifest?.capabilities.includes('deviceKey') ? host.transport() : null
  if ((followed?.transport ?? null) === transport) return
  followed?.stop()
  followed = null
  if (!transport || !manifest) return
  const stop = transport.subscribeEvents?.(event => {
    if (event.route.capability !== 'deviceKey' || event.route.action !== 'onChanged') return
    tell((event.payload as { keyId?: unknown } | null)?.keyId)
  })
  const mine = { transport, stop: stop ?? (() => {}) }
  followed = mine
  const { deviceKey } = createNativePrimitives({ transport, createRequestId: host.createRequestId, manifest })
  // It may have changed while no port was there.
  const ask = (tries: number): void => {
    deviceKey.get().then(
      found => {
        if (followed !== mine) return
        if (found.state === 'none') tell(null)
        else if (found.keyId !== undefined) tell(found.keyId)
      },
      () => {
        if (tries < AGAIN_MS.length) setTimeout(() => { if (followed === mine) ask(tries + 1) }, AGAIN_MS[tries])
        else console.warn('[deviceKey] the host did not tell the key in use')
      },
    )
  }
  ask(0)
}
