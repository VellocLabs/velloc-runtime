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
  const known = hostFacts().home
  if (known) return known
  if (!transport) return null
  const idPrefix = `home-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  for (const attempt of ['uh', 'uh2']) {
    try {
      const response = await transport.request({
        id: `${idPrefix}-${attempt}`,
        route: createBridgeRoute('fs', 'userHome'),
        payload: {},
      })
      if (response.ok) {
        const home = response.result as unknown
        return typeof home === 'string' && home.length > 0 ? home : null
      }
    } catch {
      // Transport error — ask again.
    }
  }
  return null
}

/** The probe still waiting on each transport; bounded callers join it rather than ask again. */
const pendingProbes = new WeakMap<BrowserBridgeTransport, Promise<string | null>>()

function sharedProbe(transport: BrowserBridgeTransport): Promise<string | null> {
  const pending = pendingProbes.get(transport)
  if (pending) return pending
  const probe = resolveHomeDirViaBridge(transport).finally(() => {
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
  const known = hostFacts().home
  if (known) return Promise.resolve(known)
  return transport ? sharedProbe(transport) : Promise.resolve(null)
}

/**
 * Boot-safe {@link resolveHomeDirViaBridge}: races the probe against a timeout
 * so boot cannot stall on a host that never answers. The timer is always
 * cleared; `timedOut: true` only when the timer actually wins. A caller that
 * gives up leaves the probe running, and the next bounded caller on the same
 * transport waits on that probe instead of adding another request.
 */
export async function resolveHomeDirViaBridgeBounded(
  transport: BrowserBridgeTransport | undefined,
  timeoutMs: number,
): Promise<{ home: string | null; timedOut: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  try {
    const known = hostFacts().home
    if (known) return { home: known, timedOut: false }
    const result = await Promise.race([
      (transport ? sharedProbe(transport) : Promise.resolve(null)).then(home => ({ home }) as const),
      timeout,
    ])
    return result === 'timeout'
      ? { home: null, timedOut: true }
      : { home: result.home, timedOut: false }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
