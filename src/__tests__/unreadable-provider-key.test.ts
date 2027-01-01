/** A provider whose stored key the keystore does not open: how the runtime finds out, and what the page is told. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { providersHandlers, redactProviderConfigsForUi } from '../browser/bridge/adapter/providersBridgeAdapter'
import { checkStoredKey } from '../browser/bridge/adapter/storedKeyCheck'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../settings/settingsStore'
import type { NexusProviderConfig } from '../settings/settingsTypes'
import type { RuntimeFs } from '../utils/fs/runtimeFs'

const sealed = (bytes: string) => `NEXUSENC1:${btoa(bytes)}`
const BY_KEYRING = sealed('v11 of the keyring')
const BY_CLIENT = sealed('v10 of the client')
const LINUX = { baseUrl: 'https://api.acme.test/v1', platform: 'linux' }
const WINDOWS = { ...LINUX, platform: 'win32' }

/** A host that expands the headers in the order of their names, as the client does, and opens none of `closed`. */
function host(closed: string[], reason = 'unreadable', sealsAs = BY_CLIENT) {
  const sent: Array<{ providerId: string; url: string; headers: Record<string, string> }> = []
  const transport = {
    request: async ({ id, route, payload }: any) => {
      if (route.action === 'encryptSecret') return { id, route, ok: true, result: { value: sealsAs } }
      sent.push(payload)
      const refused = (code: string, data?: unknown) => ({ id, route, ok: false, error: { code, message: code, data } })
      for (const name of Object.keys(payload.headers).sort()) {
        if (name === 'Host') return refused('INVALID_ARGS')
        for (const [, secret] of payload.headers[name].matchAll(/\{\{secret:(\w+)\}\}/g)) {
          if (closed.includes(secret)) return refused('SECRET_UNAVAILABLE', { secret, reason })
        }
      }
      return { id, route, ok: true, result: {} }
    },
  } as unknown as BrowserBridgeTransport
  return { transport, sent }
}

describe('checkStoredKey', () => {
  it('tells a key of a locked keyring from one that has to be entered again', async () => {
    const { transport } = host(['api_key'])
    expect(await checkStoredKey(transport, 'acme', { apiKey: BY_KEYRING }, LINUX)).toBe('keyring')
    expect(await checkStoredKey(transport, 'acme', { apiKey: BY_CLIENT }, LINUX)).toBe('unreadable')
    expect(await checkStoredKey(transport, 'acme', { apiKey: BY_KEYRING }, WINDOWS)).toBe('unreadable')
  })

  it('asks for the key again where the keyring is open and is not the one that sealed it', async () => {
    expect(await checkStoredKey(host(['api_key'], 'unreadable', BY_KEYRING).transport, 'acme', { apiKey: BY_KEYRING }, LINUX)).toBe('unreadable')
  })

  it('is content with a sign-in that opens beside an older key that does not', async () => {
    const both: NexusProviderConfig = { source: 'mod', account: 'me', apiKey: BY_CLIENT, secrets: { access_token: BY_CLIENT } }
    expect(await checkStoredKey(host(['api_key']).transport, 'acme', both, LINUX)).toBeUndefined()
    expect(await checkStoredKey(host(['api_key', 'access_token']).transport, 'acme', both, LINUX)).toBe('unreadable')
  })

  it('finds nothing wrong with a key that opens, and asks in a way that no host sends on', async () => {
    const { transport, sent } = host([])
    expect(await checkStoredKey(transport, 'acme', { apiKey: BY_KEYRING }, LINUX)).toBeUndefined()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.headers).toHaveProperty('Host')
    expect(sent[0]!.url).not.toContain('secret')
  })

  it('says nothing while the keystore is not ready or the host cannot tell', async () => {
    expect(await checkStoredKey(host(['api_key'], 'keystore_not_ready').transport, 'acme', { apiKey: BY_KEYRING }, LINUX)).toBeUndefined()
    const broken = { request: async () => { throw new Error('gone') } } as unknown as BrowserBridgeTransport
    expect(await checkStoredKey(broken, 'acme', { apiKey: BY_KEYRING }, LINUX)).toBeUndefined()
  })

  it('asks for a sign-in by its tokens, and not at all without a credential in use', async () => {
    const { transport, sent } = host(['access_token'])
    const signedIn: NexusProviderConfig = { source: 'mod', signedIn: true, secrets: { access_token: BY_KEYRING } }
    expect(await checkStoredKey(transport, 'acme', signedIn, LINUX)).toBe('keyring')
    sent.length = 0
    expect(await checkStoredKey(transport, 'acme', { credentialMode: 'anonymous', apiKey: BY_KEYRING }, LINUX)).toBeUndefined()
    expect(await checkStoredKey(transport, 'acme', { baseUrl: 'http://localhost:1' }, LINUX)).toBeUndefined()
    expect(sent).toEqual([])
  })
})

describe('the provider list', () => {
  beforeEach(() => wipeSettingsMemos())
  const PATH = `/home/test/.velloc/${NEXUS_SETTINGS_FILE_NAME}`
  function settings(configs: Record<string, NexusProviderConfig>) {
    const files = new Map([[PATH, JSON.stringify({ version: 1, providers: { configs } })]])
    const fs = {
      readFile: async (path: string) => {
        const text = files.get(path)
        if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        return text
      },
      writeFile: async (path: string, text: string) => { files.set(path, text) },
      mkdir: async () => {},
    } as unknown as RuntimeFs
    return { fs, stored: () => JSON.parse(files.get(PATH)!).providers.configs as Record<string, NexusProviderConfig> }
  }

  it('marks the key that cannot be read, leaves it stored, and drops the mark with a new key', async () => {
    const { fs, stored } = settings({ acme: { apiKey: BY_KEYRING }, other: { apiKey: BY_CLIENT } })
    const checkKey = vi.fn(async (_id: string, { apiKey }: NexusProviderConfig) => (apiKey === BY_KEYRING ? 'keyring' as const : undefined))
    const ctx = { homeDir: '/home/test', fs, checkStoredKey: checkKey }
    const { configs } = await providersHandlers.list(ctx)
    expect(configs.acme).toMatchObject({ hasApiKey: true, unreadableKey: 'keyring' })
    expect(configs.other).not.toHaveProperty('unreadableKey')
    expect(stored().acme).toEqual({ apiKey: BY_KEYRING })

    // A write that leaves the key alone says it still; what the page sends back is not stored.
    const renamed = await providersHandlers.upsert({ id: 'acme', config: { ...configs.acme, displayName: 'Acme' } }, ctx)
    expect(renamed.configs.acme).toMatchObject({ unreadableKey: 'keyring' })
    expect(stored().acme).not.toHaveProperty('unreadableKey')
    expect(stored().acme!.apiKey).toBe(BY_KEYRING)

    const replaced = await providersHandlers.upsert({ id: 'acme', config: { apiKey: BY_CLIENT } }, ctx)
    expect(replaced.configs.acme).not.toHaveProperty('unreadableKey')
  })

  it('says nothing of a provider nobody asked about', () => {
    expect(redactProviderConfigsForUi({ never: { apiKey: BY_KEYRING } }).never).not.toHaveProperty('unreadableKey')
  })
})
