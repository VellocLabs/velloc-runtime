/**
 * Contract: this computer's device code for one sharer (F-47), made by the
 * host. The host is asked anew each time; one without the action, or a system
 * without an identifier, gives none.
 *
 * Security: asked for only after the person ticked that this sharer may have
 * it. Neither the code nor its absence is logged.
 */
import { createNativePrimitives } from '../bridge/nativePrimitives'
import { currentShareHost } from './waitingInvite'
import { readShareDevice, type ShareDevice } from './wire'

const DEVICE_CODE_PRIMITIVE = 'appInfo.getDeviceCode'

/** Whether the host in use can make one at all. */
export function canMakeDeviceCode(): boolean {
  const host = currentShareHost()
  return host?.manifest()?.primitives?.includes(DEVICE_CODE_PRIMITIVE) === true && host.transport() !== null
}

/** The code for the sharer with this key fingerprint, or null. */
export async function makeDeviceCode(sharerFingerprint: string): Promise<ShareDevice | null> {
  const host = currentShareHost()
  const transport = host?.transport()
  if (!host || !transport || !canMakeDeviceCode()) return null
  const { appInfo } = createNativePrimitives({
    transport,
    createRequestId: host.createRequestId,
    manifest: host.manifest() ?? undefined,
  })
  try {
    return readShareDevice(await appInfo.getDeviceCode(sharerFingerprint))
  } catch {
    return null
  }
}
