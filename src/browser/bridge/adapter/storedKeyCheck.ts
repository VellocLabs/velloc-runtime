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

/** The sealed values the provider cannot work without, by the name the host knows them by. */
function neededSecrets(config: NexusProviderConfig): Record<string, string> {
  if (config.credentialMode === 'anonymous') return {}
  if (config.apiKey) return { api_key: config.apiKey }
  return holdsModSignIn(config) ? { ...config.secrets } : {}
}

/** Tells the stored credential of an entry from any other. Security: sealed values; kept in memory, never logged or sent. */
export const credentialOf = (config: NexusProviderConfig): string => JSON.stringify(neededSecrets(config))

/** On Linux `v10` names the key built into every client; any later version is a key of the system's keyring. */
function isSealedByKeyring(sealed: string): boolean {
  try {
    return /^v(?!10)\d\d/.test(atob(sealed.slice(NEXUS_SEALED_SECRET_MARKER.length)))
  } catch {
    return false
  }
}

export async function checkStoredKey(
  transport: BrowserBridgeTransport,
  providerId: string,
  config: NexusProviderConfig,
  host: { baseUrl: string | undefined; platform: string | undefined },
): Promise<UnreadableKey | undefined> {
  const secrets = neededSecrets(config)
  const names = Object.keys(secrets)
  if (names.length === 0 || !host.baseUrl) return undefined
  const asked = transport.request({
    id: `stored-key-${crypto.randomUUID()}`,
    route: createBridgeRoute('model', 'rawStreamOpen'),
    payload: {
      providerId,
      url: host.baseUrl,
      method: 'GET',
      // The host fills the headers in by name and refuses `Host` always: a key that opens ends
      // there as INVALID_ARGS, one that does not ends before as SECRET_UNAVAILABLE.
      headers: { Authorization: names.map(name => `{{secret:${name}}}`).join(''), Host: 'never-sent.invalid' },
      body: new Uint8Array(0),
    },
  }).catch(() => undefined)
  const answer = await answerWithin(asked, CHECK_MS, undefined)
  if (!answer || answer.ok || answer.error.code !== 'SECRET_UNAVAILABLE') return undefined
  const { secret, reason } = (answer.error.data ?? {}) as { secret?: unknown; reason?: unknown }
  if (storedKeyProblemFromReason(reason) !== 'unreadable') return undefined
  const sealed = typeof secret === 'string' ? secrets[secret] : undefined
  return host.platform === 'linux' && sealed !== undefined && isSealedByKeyring(sealed) ? 'keyring' : 'unreadable'
}
