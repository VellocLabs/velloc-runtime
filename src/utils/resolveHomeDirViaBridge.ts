import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import { createBridgeRoute } from '../browser/bridge/browserBridgeProtocol'
import { hostFacts } from '../browser/bridge/hostFacts'

/**
 * The user's home directory: the one the host handed over at creation, else
 * the host's `fs.userHome` (the SharedWorker env is empty). A failed answer is
 * asked once more; `null` when neither names a home, or with no transport and
 * no handed-over home. Never the host's `fs.cwd`: that is the
 * browser's own folder, where no other runtime reads user state. Request ids
 * are unique per call: sessions booting together share one host port, whose
 * pending replies are keyed by id.
 */
export async function resolveHomeDirViaBridge(
  transport: BrowserBridgeTransport | undefined,
): Promise<string | null> {
  return (await lookUpHostHome(transport)).home
}

/**
 * What a home lookup ended with. `answered` is false when no attempt got an
 * answer from the host (the transport failed or ended first, or there was no
 * transport): nothing is known about the home then.
 */
export type HostHomeLookup = { home: string | null; answered: boolean }

/** Error codes the transport itself gives, as opposed to the host's answer. */
const TRANSPORT_ENDED_CODES: ReadonlySet<string> = new Set(['transport_disposed', 'bridge_timeout'])

/** {@link resolveHomeDirViaBridge}, saying also whether the host answered. */
export async function lookUpHostHome(
  transport: BrowserBridgeTransport | undefined,
): Promise<HostHomeLookup> {
  const known = hostFacts().home
  if (known) return { home: known, answered: true }
  if (!transport) return { home: null, answered: false }
  const idPrefix = `home-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  let answered = false
  for (const attempt of ['uh', 'uh2']) {
    try {
      const response = await transport.request({
        id: `${idPrefix}-${attempt}`,
        route: createBridgeRoute('fs', 'userHome'),
        payload: {},
      })
      if (response.ok) {
        const home = response.result as unknown
        return { home: typeof home === 'string' && home.length > 0 ? home : null, answered: true }
      }
      if (!TRANSPORT_ENDED_CODES.has(response.error.code)) answered = true
    } catch {
      // Transport error — ask again.
    }
  }
  return { home: null, answered }
}

/** The probe still waiting on each transport; callers join it rather than ask again. */
const pendingProbes = new WeakMap<BrowserBridgeTransport, Promise<HostHomeLookup>>()

function sharedProbe(transport: BrowserBridgeTransport): Promise<HostHomeLookup> {
  const pending = pendingProbes.get(transport)
  if (pending) return pending
  const probe = lookUpHostHome(transport).finally(() => {
    if (pendingProbes.get(transport) === probe) pendingProbes.delete(transport)
  })
  pendingProbes.set(transport, probe)
  return probe
}

/**
 * {@link resolveHomeDirViaBridge} for callers that may ask together: one
 * request per transport however many wait on it, and the wait lasts until the
 * host answers. `null` with no transport and no handed-over home.
 */
export function resolveHomeDirViaBridgeShared(
  transport: BrowserBridgeTransport | undefined,
): Promise<string | null> {
  return lookUpHostHomeShared(transport).then(lookup => lookup.home)
}

/** {@link resolveHomeDirViaBridgeShared}, saying also whether the host answered. */
export function lookUpHostHomeShared(
  transport: BrowserBridgeTransport | undefined,
): Promise<HostHomeLookup> {
  const known = hostFacts().home
  if (known) return Promise.resolve({ home: known, answered: true })
  return transport ? sharedProbe(transport) : Promise.resolve({ home: null, answered: false })
}
