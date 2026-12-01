/**
 * Contract: hands the managed-binary registry to the host once per runtime, on
 * first use; the first host tool that resolves a managed binary waits here.
 * Never rejects. Callers that arrive while an attempt is in flight share it.
 * The job is done for the runtime once the host has taken the registry, or
 * once the file was read and held none: no later use fetches again. A fetch
 * that did not answer, a registry the host refused and a publish that lost its
 * transport leave the job open: the next use takes it up (the fetch at most
 * once per cache lifetime of the fetch module), and a caller that was waiting
 * on that attempt takes its own turn at once, on its own transport. The host
 * keeps its compiled-in registry meanwhile. (P-2)
 */
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import { createBridgeRoute } from '../browser/bridge/browserBridgeProtocol'
import {
  fetchManagedBinaryRegistryOutcome,
  type ManagedBinaryRegistryFetch,
} from './binaryRegistry'

/** The host tools whose host action resolves a managed binary. */
const MANAGED_BINARY_TOOLS: ReadonlySet<string> = new Set(['Grep', 'Glob'])

export function resolvesManagedBinary(toolName: string): boolean {
  return MANAGED_BINARY_TOOLS.has(toolName)
}

/**
 * The registry is fetched over the network from the runtime's own origin, so
 * this one wait may end on a timer: past it the host uses its compiled-in
 * registry, as for any failed fetch.
 */
export const REGISTRY_FETCH_LIMIT_MS = 10_000

export type BinaryRegistryPublishOptions = {
  transport: Pick<BrowserBridgeTransport, 'request'>
  createRequestId: () => string
  /** Test seam: the fetch of the registry. */
  fetchRegistry?: () => Promise<ManagedBinaryRegistryFetch>
}

let attempt: Promise<void> | null = null
let done = false

async function fetchWithinLimit(): Promise<ManagedBinaryRegistryFetch> {
  const nativeFetch = globalThis.fetch?.bind(globalThis)
  if (!nativeFetch) return fetchManagedBinaryRegistryOutcome()
  const limit = new AbortController()
  const timer = setTimeout(() => limit.abort(), REGISTRY_FETCH_LIMIT_MS)
  try {
    return await fetchManagedBinaryRegistryOutcome({
      fetchImpl: (input, init) => nativeFetch(input, { ...init, signal: limit.signal }),
    })
  } finally {
    clearTimeout(timer)
  }
}

/** True when the job is done for the runtime; false when a later use must take it up again. */
async function publishOnce(options: BinaryRegistryPublishOptions): Promise<boolean> {
  let fetched: ManagedBinaryRegistryFetch
  try {
    fetched = await (options.fetchRegistry ?? fetchWithinLimit)()
  } catch {
    fetched = { registry: null, answered: false }
  }
  const { registry } = fetched
  if (!registry) return fetched.answered
  try {
    const response = await options.transport.request({
      id: options.createRequestId(),
      route: createBridgeRoute('model', 'publishBinaryRegistry'),
      payload: registry,
    })
    return response.ok
  } catch {
    return false
  }
}

export async function ensureBinaryRegistryPublished(options: BinaryRegistryPublishOptions): Promise<void> {
  // At most two waits: an attempt this caller found in flight, then one of
  // its own (or another waiter's) when the first left the job undone.
  for (let turn = 0; turn < 2 && !done; turn += 1) {
    if (attempt) {
      await attempt
      continue
    }
    const current = publishOnce(options).then(finished => {
      done = finished
      if (attempt === current) attempt = null
    })
    attempt = current
    await current
    return
  }
}

/** Test seam: forget the publish, as in a fresh runtime. */
export function forgetBinaryRegistryPublishForTesting(): void {
  attempt = null
  done = false
}
