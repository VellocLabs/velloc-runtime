/**
 * Whether the host can open the credential stored for a provider, and why not.
 * Contract: nothing is sent to the provider, and nothing stored changes.
 */
import { NEXUS_SEALED_SECRET_MARKER } from '../../../settings/secretValue'
import { holdsModSignIn } from '../../../settings/providerSignIn'
import type { NexusProviderConfig } from '../../../settings/settingsTypes'
import { storedKeyProblemFromReason, type UnreadableKey } from '../../../utils/storedKeyProblem'
import { answerWithin } from '../../../utils/answerWithin'
import { createBridgeRoute, type BrowserBridgeTransport } from '../browserBridgeProtocol'

/** The host answers from memory; a slow one must not hold the provider list. */
const CHECK_MS = 2_000

/**
 * The credentials the provider can work with, each as its sealed values by the name the host knows them by.
 * One that opens is enough: a key stays stored beside a later sign-in.
 */
function credentials(config: NexusProviderConfig): Record<string, string>[] {
  if (config.credentialMode === 'anonymous') return []
  return [
    config.apiKey ? { api_key: config.apiKey } : {},
    holdsModSignIn(config) ? { ...config.secrets } : {},
  ].filter(secrets => Object.keys(secrets).length > 0)
}

/** Tells the stored credential of an entry from any other. Security: sealed values; kept in memory, never logged or sent. */
export const credentialOf = (config: NexusProviderConfig): string => JSON.stringify(credentials(config))

/** On Linux `v10` names the key built into every client; any later version is a key of the system's keyring. */
function isSealedByKeyring(sealed: string): boolean {
  try {
    return /^v(?!10)\d\d/.test(atob(sealed.slice(NEXUS_SEALED_SECRET_MARKER.length)))
  } catch {
    return false
  }
}

const ask = async (transport: BrowserBridgeTransport, action: 'rawStreamOpen' | 'encryptSecret', payload: unknown) =>
  answerWithin(
    transport.request({ id: `stored-key-${crypto.randomUUID()}`, route: createBridgeRoute('model', action), payload } as never)
      .catch(() => undefined) as Promise<BridgeAnswer | undefined>,
    CHECK_MS,
    undefined,
  )
type BridgeAnswer = { ok: true; result: unknown } | { ok: false; error: { code: string; data?: unknown } }

/** The sealed value of `secrets` that does not open, if the host says so of one. */
async function unopened(
  transport: BrowserBridgeTransport, providerId: string, url: string, secrets: Record<string, string>,
): Promise<string | undefined> {
  const answer = await ask(transport, 'rawStreamOpen', {
    providerId,
    url,
    method: 'GET',
    // The host fills the headers in by name and refuses `Host` always: a key that opens ends
    // there as INVALID_ARGS, one that does not ends before as SECRET_UNAVAILABLE.
    headers: { Authorization: Object.keys(secrets).map(name => `{{secret:${name}}}`).join(''), Host: 'never-sent.invalid' },
    body: new Uint8Array(0),
  })
  if (!answer || answer.ok || answer.error.code !== 'SECRET_UNAVAILABLE') return undefined
  const { secret, reason } = (answer.error.data ?? {}) as { secret?: unknown; reason?: unknown }
  if (storedKeyProblemFromReason(reason) !== 'unreadable') return undefined
  return (typeof secret === 'string' ? secrets[secret] : undefined) ?? ''
}

/** Whether values sealed now are sealed by the system's keyring: not while it is locked. */
async function hasKeyring(transport: BrowserBridgeTransport): Promise<boolean> {
  const answer = await ask(transport, 'encryptSecret', { plaintext: 'keyring?' })
  const value = answer?.ok ? (answer.result as { value?: unknown }).value : undefined
  return typeof value === 'string' && isSealedByKeyring(value)
}

/** `keyring`: sealed by the system's keyring, which is not open in this run. */
export async function checkStoredKey(
  transport: BrowserBridgeTransport,
  providerId: string,
  config: NexusProviderConfig,
  host: { baseUrl: string | undefined; platform: string | undefined },
): Promise<UnreadableKey | undefined> {
  const { baseUrl, platform } = host
  const stored = credentials(config)
  if (stored.length === 0 || !baseUrl) return undefined
  const closed = await Promise.all(stored.map(secrets => unopened(transport, providerId, baseUrl, secrets)))
  if (closed.includes(undefined)) return undefined
  const isKeyring = platform === 'linux' && closed.some(sealed => isSealedByKeyring(sealed!)) && !await hasKeyring(transport)
  return isKeyring ? 'keyring' : 'unreadable'
}
