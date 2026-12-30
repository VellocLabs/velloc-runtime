/**
 * A plugin's own `provider.verify` over a connection that is not stored yet
 * (F-27): a real module in a real worker host, the real `$.provider` table and
 * a host that merges what it is given.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { candidateOf, type ProviderCandidate } from '../models/drivers/providerCandidate'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { ProviderModRuntime } from '../mods/provider/ProviderModRuntime'
import { createMemoryKeyVault } from '../mods/provider/nouns/keyVault'
import { createProviderNounSet } from '../mods/provider/nouns/providerNounDeps'
import { MemorySessionStores } from '../mods/provider/nouns/sessionStore'
import { providerCodeCalls } from '../mods/provider/providerCodeCalls'
import { providerSettingValues } from '../mods/provider/nouns/providerSettingsNoun'
import type { ProviderManifest } from '../mods/provider/providerManifest'
import type { NexusProviderConfig } from '../settings/settingsTypes'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { mergingHost, sealed } from './_helpers/mergingHost'

const ID = 'mod.acme.zen'
const ENTRY = 'candidate-1'
const MANIFEST = {
  providerApi: 1,
  displayName: 'Zen',
  defaultBaseUrl: 'https://api.zen.example/v1',
  domains: ['api.zen.example', 'auth.zen.example'],
  module: './zen.js',
  credentials: { methods: ['apiKey'], secrets: [{ name: 'session_token' }] },
  settings: { region: { type: 'string', title: 'Region', default: 'eu' } },
} as unknown as ProviderManifest

const MODULE = `
  export function register(on) {
    on('provider.verify', async ($, e) => {
      const auth = { authorization: 'Bearer {{secret:api_key}}' }
      const { region } = await $.provider.settings()
      const exchange = await $.provider.fetch('https://auth.zen.example/token', { headers: auth })
      if (!exchange.ok) return { ok: false, code: 'auth_unauthorized', message: 'refused in ' + region + ' at ' + e.baseUrl }
      await $.provider.setSecrets({ session_token: 'of-' + region })
      const models = await $.provider.fetch('/models', { headers: { 'x-session': '{{secret:session_token}}' } })
      setTimeout(() => $.provider.setSecrets({ session_token: 'late' }).then(
        () => $.log.info('late: set'), error => $.log.info('late: ' + error.name)), region === 'asia' ? 1500 : 200)
      return { ok: models.ok, code: 'auth_forbidden', message: '' }
    })
  }
`

const ports: MessagePort[] = []
const runtimes: ProviderModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of ports.splice(0)) port.close()
})

async function rig() {
  const stored: NexusProviderConfig = { source: 'mod', apiKey: sealed('good'), baseUrl: 'https://old.example.test/v1' }
  const host = mergingHost(({ key }) => ({ status: key === 'wrong' ? 401 : 200 }))
  const declaredHosts = ['api.zen.example', 'auth.zen.example']
  await host.publish({ [ID]: { ...stored, declaredHosts } })
  await host.publish({ [ENTRY]: { apiKey: sealed('new'), baseUrl: 'https://eu.zen.example/v2', declaredHosts } })
  const writes: unknown[] = []
  const lines: string[] = []
  const nouns = createProviderNounSet({
    homeDir: '/home/u',
    fs: {} as RuntimeFs,
    report: line => lines.push(line),
    sources: () => ({
      transport: () => host.transport,
      writeProviderConfig: async (...args: unknown[]) => { writes.push(args) },
    }) as never,
    registrationOf: () => ({ manifest: MANIFEST, configId: 'zen@inline' }),
    storedConfigOf: () => stored,
    readOptions: async () => ({ region: 'us' }),
    vault: createMemoryKeyVault(),
    sessions: new MemorySessionStores(),
    extraNouns: {},
  })
  const runtime = new ProviderModRuntime({
    readModule: async () => MODULE,
    openWorker: async () => {
      const channel = new MessageChannel()
      ports.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      return { port: channel.port1, closed: new Promise(() => {}), close() {} }
    },
    window: { available: () => true, attached: async () => {} },
    providerNouns: nouns.table,
    report: line => lines.push(line),
  })
  runtimes.push(runtime)
  runtime.register('acme', [{ plugin: 'acme', path: 'acme/zen.js', providers: [ID] }])
  const calls = providerCodeCalls({
    runtime: () => runtime,
    connected: () => true,
    baseUrl: () => stored.baseUrl,
    settings: (_id, candidate) => providerSettingValues(MANIFEST, { region: 'us', ...candidate?.options }),
    report: line => lines.push(line),
  })
  let isOver = false
  let isStored = false
  const candidate: ProviderCandidate = {
    providerId: ID,
    entryId: ENTRY,
    hasKey: true,
    baseUrl: 'https://eu.zen.example/v2',
    options: { region: 'asia' },
    holdSecrets: vi.fn(async (record: Readonly<Record<string, string>>) => {
      await host.publish({ [ENTRY]: { secrets: Object.fromEntries(Object.entries(record).map(([k, v]) => [k, sealed(v)])), declaredHosts } })
    }),
    whenStored: () => {},
    isOver: () => isOver,
    isStored: () => isStored,
  }
  const core = vi.fn(async () => ({ ok: true as const }))
  return {
    host, writes, lines, candidate, core,
    verify: (with_?: ProviderCandidate) => calls.verify(host.transport, ID, { core, ...(with_ ? { candidate: with_ } : {}) }),
    end: () => { isOver = true },
    store: () => { isStored = true },
  }
}

describe('a plugin that checks a key itself', () => {
  it('checks the candidate: its key, its address, its options, its secrets', async () => {
    const { host, writes, candidate, core, verify } = await rig()
    const before = structuredClone(host.entries[ID])
    expect(await verify(candidate)).toEqual({ ok: true })
    expect(core).not.toHaveBeenCalled()
    expect(host.sent.map(({ entry, url, headers }) => [entry, url, headers.authorization ?? headers['x-session']])).toEqual([
      [ENTRY, 'https://auth.zen.example/token', 'Bearer new'],
      [ENTRY, 'https://eu.zen.example/v2/models', 'of-asia'],
    ])
    expect(candidate.holdSecrets).toHaveBeenCalledWith({ session_token: 'of-asia' })
    expect(writes, 'the stored entry is not written').toEqual([])
    expect(host.entries[ID]).toEqual(before)
  })

  it('is told the address and options of the candidate when it turns the key down', async () => {
    const { host, candidate, verify } = await rig()
    await host.publish({ [ENTRY]: { apiKey: sealed('wrong'), declaredHosts: ['auth.zen.example'] } })
    expect(await verify(candidate)).toEqual({
      ok: false, code: 'auth_unauthorized', message: 'refused in asia at https://eu.zen.example/v2',
    })
  })

  it('works on the stored connection without a candidate', async () => {
    const { host, writes, verify } = await rig()
    await verify()
    expect(host.sent[0]).toMatchObject({ entry: ID, headers: { authorization: 'Bearer good' } })
    expect(writes).toHaveLength(1)
  })

  it('never learns the entry: an error names the provider', async () => {
    const { host, lines, candidate, core, verify } = await rig()
    delete host.entries[ENTRY]
    await verify(candidate)
    expect(core, 'the hook failed: the runtime checks').toHaveBeenCalledTimes(1)
    expect(lines.join('\n')).toContain(`Unknown provider: ${ID}`)
    expect(lines.join('\n')).not.toContain(ENTRY)
  })

  it('cannot use the entry once the check has ended', async () => {
    const { writes, lines, candidate, verify, end } = await rig()
    await verify(candidate)
    end()
    // More hooks than the module keeps the frames of.
    for (let round = 0; round < 260; round++) await verify()
    const ownWrites = writes.length
    await vi.waitFor(() => expect(lines.join('\n')).toMatch(/late: AbortError/), 5000)
    expect(ownWrites).toBeGreaterThanOrEqual(260)
    expect(JSON.stringify(writes), 'nor does the stored connection get what the check set').not.toContain('of-asia')
    expect(lines.join('\n')).not.toContain(ENTRY)
  })

  it('goes on with the stored connection once the candidate became that', async () => {
    const { writes, lines, candidate, verify, end, store } = await rig()
    await verify(candidate)
    end()
    store()
    await vi.waitFor(() => expect(lines.join('\n')).toMatch(/late: set/), 5000)
    expect(writes).toHaveLength(1)
  })

  it('has no candidate for another provider of the same module', async () => {
    const { candidate } = await rig()
    const scope = { provider: ID, candidate }
    expect(candidateOf({ scope }, ID)).toBe(candidate)
    expect(candidateOf({ scope: undefined, settledScope: scope }, ID)).toBe(candidate)
    expect(candidateOf({ scope }, 'mod.acme.pro')).toBeUndefined()
    expect(candidateOf({ scope: undefined }, ID)).toBeUndefined()
  })
})
