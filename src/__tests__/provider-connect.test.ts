/**
 * A provider connection is checked before it is stored (F-12): the registered
 * `providers` handler, a settings file, and a host that merges what it is given.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { republishStoredProviderConfigs } from '../browser/bridge/adapter/providersBridgeAdapter'
import { handleConnect } from '../browser/bridge/adapter/providerConnect'
import { blankLeftCandidates, checkCandidate } from '../browser/worker/webUiBridge/candidateCheck'
import { wipeSettingsMemos } from '../settings/settingsStore'
import { getProviderDefinition } from '../config/nexusModelConfig/providers'
import type { NexusProviderConfig } from '../settings/settingsTypes'
import { opened, sealed, type SentRequest } from './_helpers/mergingHost'
import { HOME, providersRig, SETTINGS, unitOf } from './_helpers/providersRig'

const ID = 'openrouter'
const VENDOR = 'https://openrouter.ai/api/v1'
const RELAY = 'https://relay.example.test/v1'
const CHECK = 'provider-check-'
const LISTING = JSON.stringify({ data: [] })
const WORKING: NexusProviderConfig = {
  apiKey: sealed('good'), trust: 'trusted', lastVerification: { providerId: ID, verifiedAtMs: 1 },
}
/** `good` and `better` work, `banned` gets a 403, `lost` no answer, any other a 401. */
const vendor = ({ key = '' }: SentRequest) => {
  if (key === 'lost') throw new Error('the network is gone')
  return { status: ['good', 'better'].includes(key) ? 200 : key === 'banned' ? 403 : 401, body: LISTING }
}

const lines: string[] = []
beforeEach(() => {
  lines.length = 0
  vi.useFakeTimers({ shouldAdvanceTime: true })
  for (const level of ['debug', 'info', 'log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...parts) => { lines.push(parts.map(String).join(' ')) })
  }
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
/** Past the time a note outlives its blanked entry. */
const settle = () => vi.advanceTimersByTimeAsync(31_000)

const rig = async (stored: Record<string, NexusProviderConfig> = { [ID]: WORKING }, answer: Parameters<typeof providersRig>[1] = vendor) => {
  const made = await providersRig(stored, answer)
  return {
    ...made,
    /** The stored connection as a page sees it. */
    seen: async () => (await made.request('list', undefined as never)).configs[ID]?.connectionId ?? '',
    /** What the host still holds of any check. */
    left: () => Object.entries(made.host.entries).filter(([id, entry]) =>
      id.startsWith(CHECK) && (entry.apiKey || entry.baseUrl || Object.keys(entry.secrets ?? {}).length > 0)),
    notes: () => [...made.files.keys()].filter(path => path.includes(CHECK)),
  }
}

describe('over a stored connection', () => {
  it.each([
    ['mistyped', 'auth_unauthorized'], ['banned', 'auth_forbidden'], ['lost', undefined],
  ])('a %s key never touches it', async (key, code) => {
    const r = await rig()
    const file = r.files.get(SETTINGS)
    const answer = await r.request('connect', { id: ID, apiKey: key, baseUrl: '' })
    expect(answer).toMatchObject({ ok: false, kept: false, ...(code ? { errorCode: code } : {}) })
    expect(r.files.get(SETTINGS)).toBe(file)
    expect(r.host.publishes.slice(1).every(configs => Object.keys(configs).every(id => id.startsWith(CHECK)))).toBe(true)
    expect(unitOf(r.host.entries[ID])).toContain('good at')
    expect(r.events).toEqual([])
  })

  it('one that passes replaces it in a single write, with its address and marker', async () => {
    const r = await rig()
    const writes: string[] = []
    r.beforeWrite((path, text) => { if (path === SETTINGS) writes.push(unitOf(JSON.parse(text).providers.configs[ID])) })
    expect(await r.request('connect', { id: ID, apiKey: 'better', baseUrl: RELAY, trust: 'untrusted' })).toMatchObject({ ok: true })
    expect(new Set(writes)).toEqual(new Set([`better at ${RELAY}, untrusted`]))
    expect(r.stored()[ID]!.lastVerification!.verifiedAtMs).toBeGreaterThan(1)
    expect(unitOf(r.host.entries[ID])).toContain(`better at ${RELAY}`)
    expect(r.host.sent.filter(({ key }) => key === 'better').every(({ url }) => url.startsWith(RELAY))).toBe(true)
  })

  it('an address alone is checked with the stored key, and gets its own marker', async () => {
    const r = await rig({ [ID]: WORKING }, ({ url }) => ({ status: url.startsWith(RELAY) ? 200 : 401, body: LISTING }))
    expect(await r.request('connect', { id: ID, over: await r.seen(), baseUrl: 'https://other.example.test/v1' })).toMatchObject({ ok: false, kept: false })
    expect(unitOf(r.stored()[ID])).toBe('good at the vendor, trusted')
    expect(await r.request('connect', { id: ID, over: await r.seen(), baseUrl: RELAY })).toMatchObject({ ok: true })
    expect(unitOf(r.stored()[ID])).toBe(`good at ${RELAY}, untrusted`)
  })

  it('the address that went is named to the host, until it took it', async () => {
    const r = await rig({ [ID]: { ...WORKING, baseUrl: RELAY, trust: 'untrusted' } }, () => ({ status: 200, body: LISTING }))
    let refused = 0
    r.host.beforePublish((_count, configs) => { if (configs[ID] && refused++ === 0) throw new Error('busy') })
    await r.request('upsert', { id: ID, config: { baseUrl: undefined, trust: 'trusted' }, patch: true })
    expect(r.host.entries[ID]!.baseUrl, 'not delivered').toBe(RELAY)
    await r.request('setActive', { id: ID })
    expect(r.host.entries[ID]!.baseUrl).not.toBe(RELAY)
  })

  it.each([
    ['removed', (r: Awaited<ReturnType<typeof rig>>) => r.request('remove', { id: ID }), 'no key at the vendor, unmarked'],
    ['given another key', (r: Awaited<ReturnType<typeof rig>>) => r.request('upsert', { id: ID, config: { apiKey: 'other' }, patch: true }), 'other at the vendor, trusted'],
  ])('one %s during the check of its address stays so', async (_what, change, after) => {
    let isChanged = false
    const r: Awaited<ReturnType<typeof rig>> = await rig({ [ID]: WORKING }, async () => {
      if (!isChanged) {
        isChanged = true
        await change(r)
      }
      return { status: 200, body: LISTING }
    })
    expect(await r.request('connect', { id: ID, over: await r.seen(), baseUrl: RELAY })).toMatchObject({ ok: false, kept: false })
    expect(unitOf(r.stored()[ID])).toBe(after)
  })
})

describe('two checks of one provider', () => {
  /** `slow` passes, but only once released. */
  const twoChecks = async (stored: Record<string, NexusProviderConfig>, meanwhile: (r: Awaited<ReturnType<typeof rig>>) => Promise<unknown>) => {
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    const r = await rig(stored, async request => {
      if (request.key === 'slow') await held
      return request.key === 'slow' ? { status: 200, body: LISTING } : vendor(request)
    })
    const slow = r.request('connect', { id: ID, apiKey: 'slow', baseUrl: RELAY })
    await vi.waitFor(() => expect(r.host.sent.some(({ key }) => key === 'slow')).toBe(true))
    await meanwhile(r)
    release()
    return { r, answer: await slow }
  }

  it.each([['a stored connection', { [ID]: WORKING }], ['nothing stored', {}]])('the later one stands over %s, whichever ends last', async (_what, stored) => {
    const { r, answer } = await twoChecks(stored, r => r.request('connect', { id: ID, apiKey: 'better', baseUrl: '' }))
    expect(answer).toMatchObject({ ok: false, kept: false })
    expect(opened(r.stored()[ID]!.apiKey)).toBe('better')
    expect(r.stored()[ID]!.baseUrl ?? '').toBe('')
  })

  it('a connection saved by other means during a check stands, with its marker', async () => {
    const { r, answer } = await twoChecks({ [ID]: { baseUrl: RELAY } }, r =>
      r.request('upsert', { id: ID, config: { apiKey: 'better', baseUrl: VENDOR, trust: 'trusted' }, patch: true }))
    expect(answer).toMatchObject({ ok: false, kept: false })
    expect(unitOf(r.stored()[ID])).toBe(`better at ${VENDOR}, trusted`)
  })
})

it.each([
  ['the keyless mode', { credentialMode: 'anonymous' as const }], ['a sign-in', { account: 'someone' }],
])('%s chosen during the check of a first key stands', async (_what, chosen) => {
  const r = await rig({})
  const answer = await handleConnect({ id: ID, apiKey: 'typed' }, {
    homeDir: HOME, fs: r.fs,
    checkCandidate: async () => {
      await r.request('upsert', { id: ID, config: chosen, patch: true })
      return { ok: true }
    },
  })
  expect(answer).toMatchObject({ ok: false, kept: false })
  expect(r.stored()[ID]).toMatchObject(chosen)
  expect(r.stored()[ID]!.apiKey).toBeUndefined()
})

it.each([
  ['an entry', { [ID]: { secrets: { management_key: 'm' } } }, { ok: false, code: 'auth_forbidden', message: '' }],
  ['nothing', {}, { ok: true }],
])('a provider with %s, reset during the check of its first key, stays reset', async (_what, stored, verdict) => {
  const r = await rig(stored)
  const answer = await handleConnect({ id: ID, apiKey: 'typed' }, {
    homeDir: HOME, fs: r.fs,
    checkCandidate: async () => {
      await r.request('remove', { id: ID })
      return verdict as never
    },
  })
  expect(answer).toMatchObject({ ok: false, kept: false })
  expect(r.stored()).toEqual({})
})

it('a stored address with a space at its end is not a move', async () => {
  const r = await rig({ [ID]: { ...WORKING, baseUrl: `${VENDOR} `, trust: 'untrusted' } })
  expect(await r.request('connect', { id: ID, apiKey: 'better', baseUrl: VENDOR })).toMatchObject({ ok: true })
  expect(unitOf(r.stored()[ID])).toBe(`better at ${VENDOR}, untrusted`)
})

it('a removed provider without a key is not named to the host, which would take an empty address for a setup', async () => {
  const r = await rig({ ollama: { baseUrl: 'http://localhost:11434' } })
  r.host.publishes.length = 0
  await r.request('remove', { id: 'ollama' })
  expect(r.host.publishes).toHaveLength(1)
  expect(r.host.publishes[0]).not.toHaveProperty('ollama')
})

it('a key the host did not clear is named again also when no provider is left', async () => {
  const r = await rig()
  r.host.beforePublish(() => { throw new Error('busy') })
  await r.request('remove', { id: ID })
  expect(opened(r.host.entries[ID]!.apiKey)).toBe('good')
  r.host.beforePublish(() => {})
  await republishStoredProviderConfigs({ homeDir: HOME, fs: r.fs, publishToBroker: ({ configs }) => r.host.publish(configs) })
  expect(r.host.entries[ID]!.apiKey).toBeUndefined()
})

it('an address of spaces is none: neither moved nor stored', async () => {
  const r = await rig({ [ID]: { ...WORKING, trust: 'untrusted' } })
  expect(await r.request('connect', { id: ID, over: await r.seen(), baseUrl: '  ' })).toMatchObject({ ok: true })
  expect(unitOf(r.stored()[ID])).toBe('good at the vendor, untrusted')
})

it('a changed address never keeps the marker of the one before', async () => {
  const r = await rig()
  await r.request('upsert', { id: ID, config: { baseUrl: RELAY }, patch: true })
  expect(unitOf(r.stored()[ID])).toBe(`good at ${RELAY}, unmarked`)
})

it('a key stored after the address was typed is not sent there', async () => {
  const r = await rig({ [ID]: { apiKey: sealed('good') } })
  const over = await r.seen()
  expect(over).not.toBe('')
  await r.request('upsert', { id: ID, config: { apiKey: 'better' }, patch: true })
  for (const seen of [{ over }, {}]) {
    expect(await r.request('connect', { id: ID, ...seen, baseUrl: RELAY })).toMatchObject({ ok: false, kept: false, isOutdated: true })
  }
  expect(r.host.sent).toEqual([])
  expect(unitOf(r.stored()[ID])).toContain('better at the vendor')
  const answer = await r.request('connect', { id: ID, over: await r.seen(), baseUrl: RELAY })
  expect(answer).toMatchObject({ ok: true, connectionId: await r.seen() })
})

it('a write meant for one stored key leaves another alone', async () => {
  const r = await rig({ [ID]: { apiKey: sealed('good') } })
  const over = await r.seen()
  await r.request('upsert', { id: ID, config: { apiKey: 'better' }, patch: true })
  expect(await r.request('upsert', { id: ID, config: { baseUrl: RELAY }, patch: true, over })).toMatchObject({ skipped: true })
  expect(unitOf(r.stored()[ID])).toContain('better at the vendor')
  await r.request('upsert', { id: ID, config: { baseUrl: RELAY }, patch: true, over: await r.seen() })
  expect(unitOf(r.stored()[ID])).toContain(`better at ${RELAY}`)
})

it('a request that is outdated does not end a check that runs', async () => {
  const r: Awaited<ReturnType<typeof rig>> = await rig({ [ID]: WORKING }, async request => {
    if (request.key === 'better' && !r.host.sent.some(({ key }) => key === 'good')) {
      expect(await r.request('connect', { id: ID, over: 'of before', baseUrl: RELAY })).toMatchObject({ isOutdated: true })
    }
    return vendor(request)
  })
  expect(await r.request('connect', { id: ID, apiKey: 'better' })).toMatchObject({ ok: true })
})

describe('a stored key that is refused', () => {
  const connect = async (stored: NexusProviderConfig, asked: { apiKey?: string; baseUrl?: string; secrets?: Record<string, string> }, code = 'auth_unauthorized', meanwhile?: NexusProviderConfig) => {
    const r = await rig({ [ID]: { secretFingerprint: 'print of first', ...stored } })
    const answer = await handleConnect({ id: ID, ...asked, ...(asked.apiKey ? {} : { over: await r.seen() }) }, {
      homeDir: HOME, fs: r.fs,
      fingerprintKey: async (_id, key) => `print of ${key}`,
      checkCandidate: async () => {
        if (meanwhile) await r.request('upsert', { id: ID, config: meanwhile, patch: true })
        return { ok: false, code, message: '' } as never
      },
    })
    expect(answer).toMatchObject({ ok: false, kept: false })
    return r.stored()[ID]
  }
  const UNPROVEN = { apiKey: sealed('first'), baseUrl: RELAY, trust: 'untrusted' } as const

  it('and never passed a check goes, with its address', async () => {
    expect(await connect(UNPROVEN, { apiKey: 'first', baseUrl: RELAY })).toBeUndefined()
    expect(await connect(UNPROVEN, { baseUrl: RELAY })).toBeUndefined()
    const left = await connect({ ...UNPROVEN, secrets: { management_key: sealed('mk') } }, { apiKey: 'first' })
    expect(left).toEqual({ secrets: { management_key: sealed('mk') } })
  })

  it.each([
    ['another key was refused', UNPROVEN, { apiKey: 'second' }],
    ['it was refused at another address', UNPROVEN, { baseUrl: VENDOR }],
    ['it was typed again for another address, and refused there', UNPROVEN, { apiKey: 'first', baseUrl: VENDOR }],
    ['something else was entered with it', UNPROVEN, { apiKey: 'first', secrets: { management_key: 'wrong' } }],
    ['it passed a check once', { ...UNPROVEN, lastVerification: WORKING.lastVerification }, { apiKey: 'first' }],
    ['the answer was not a refusal', UNPROVEN, { apiKey: 'first' }, 'auth_forbidden'],
  ])('stays when %s', async (_what, stored, asked, code?: string) => {
    expect(unitOf(await connect(stored, asked, code))).toBe(`first at ${RELAY}, untrusted`)
  })

  it('leaves an "untrusted" set for the default address', async () => {
    expect(await connect({ apiKey: sealed('first'), trust: 'untrusted' }, { apiKey: 'first' })).toEqual({ trust: 'untrusted' })
    expect(await connect({ apiKey: sealed('first'), trust: 'trusted' }, { apiKey: 'first' })).toBeUndefined()
  })

  it('leaves what was added to the entry during the check', async () => {
    const left = await connect(UNPROVEN, { apiKey: 'first' }, undefined, { defaultModel: 'm' })
    expect(left).toEqual({ defaultModel: 'm' })
  })

  it('stays when a secret was changed meanwhile', async () => {
    expect(unitOf(await connect(UNPROVEN, { apiKey: 'first' }, undefined, { secrets: { management_key: 'mk' } }))).toContain('first at')
  })

  it('stays when another was stored meanwhile', async () => {
    expect(unitOf(await connect(UNPROVEN, { apiKey: 'first' }, undefined, { apiKey: 'other' }))).toContain('other at')
  })
})

describe('a first key', () => {
  it.each([['banned', true], ['lost', true], ['mistyped', false]])('that is %s: kept unverified is %s', async (key, kept) => {
    const r = await rig({})
    const writes: string[] = []
    r.beforeWrite((path, text) => { if (path === SETTINGS) writes.push(unitOf(JSON.parse(text).providers.configs[ID])) })
    expect(await r.request('connect', { id: ID, apiKey: key, baseUrl: RELAY, trust: 'untrusted' })).toMatchObject({ ok: false, kept })
    expect(writes).toEqual(kept ? [`${key} at ${RELAY}, untrusted`] : [])
    expect(r.stored()[ID]?.lastVerification).toBeUndefined()
  })

  it('is not kept unverified while the host does not say whether it holds one', async () => {
    const r = await rig({})
    const request = r.host.transport.request
    r.host.transport.request = (async (asked: { route: { action: string } }) =>
      asked.route.action === 'list' ? { ok: false, error: { code: 'x', message: 'busy' } } : request(asked as never)) as never
    expect(await r.request('connect', { id: ID, apiKey: 'banned' })).toMatchObject({ ok: false, kept: false })
    expect(r.stored()).toEqual({})
  })

  it('is not stored when the provider is removed as the request arrives', async () => {
    const r = await rig({})
    const asked = r.request('connect', { id: ID, apiKey: 'good' })
    await r.request('remove', { id: ID })
    expect(await asked).toMatchObject({ ok: false })
    expect(r.stored()).toEqual({})
  })

  it.each(['mistyped', 'banned'])('that is %s does not bring its secret over a newer one', async key => {
    const r: Awaited<ReturnType<typeof rig>> = await rig({}, async request => {
      if (request.key === key) await r.request('upsert', { id: ID, config: { secrets: { management_key: 'newer' } }, patch: true })
      return vendor(request)
    })
    await r.request('connect', { id: ID, apiKey: key, secrets: { management_key: 'older' } })
    expect(opened(r.stored()[ID]!.secrets!.management_key)).toBe('newer')
  })

  it('that is turned down leaves what was entered beside it', async () => {
    const r = await rig({})
    await r.request('connect', { id: ID, apiKey: 'mistyped', secrets: { management_key: 'mk' } })
    expect(opened(r.stored()[ID]!.secrets!.management_key)).toBe('mk')
    expect(r.stored()[ID]!.apiKey).toBeUndefined()
    await r.request('connect', { id: ID, apiKey: 'mistyped', secrets: { management_key: 'other' } })
    expect(opened(r.stored()[ID]!.secrets!.management_key), 'one that may be in use is not replaced').toBe('mk')
  })
})

describe('what a plugin sets during its check', () => {
  const OPTIONS = { plugin: 'zen@inline', owned: ['signin.region'], values: { 'signin.region': 'eu' } }
  const setup = async (verdict: { ok: boolean; code?: string }, meanwhile: (r: Awaited<ReturnType<typeof rig>>) => Promise<unknown> = async () => {}) => {
    const r = await rig({})
    const apply = vi.fn()
    const answer = await handleConnect({ id: ID, apiKey: 'typed', options: OPTIONS }, {
      homeDir: HOME, fs: r.fs,
      checkCandidate: async () => {
        await meanwhile(r)
        return { message: '', ...verdict, secrets: { session_token: 'found' }, whenStored: [apply] } as never
      },
    })
    const region = JSON.stringify(JSON.parse(r.files.get(SETTINGS)!)).includes('"signin.region":"eu"')
    return { r, answer, applied: apply.mock.calls.length, region }
  }

  it.each([
    ['passed', { ok: true }], ['kept unverified', { ok: false, code: 'auth_forbidden' }],
  ])('is stored with a key that is %s', async (_what, verdict) => {
    const { r, applied, region } = await setup(verdict)
    expect(r.stored()[ID]).toMatchObject({ apiKey: 'typed', secrets: { session_token: 'found' } })
    expect([applied, region]).toEqual([1, true])
  })

  it('goes with a refused key, but for the settings entered beside it', async () => {
    const { r, applied, region } = await setup({ ok: false, code: 'auth_unauthorized' })
    expect(r.stored()[ID]).toBeUndefined()
    expect([applied, region]).toEqual([0, true])
  })

  it('is not stored over an option changed elsewhere during the check', async () => {
    const { r, answer } = await setup({ ok: true }, async rigged => {
      const file = JSON.parse(rigged.files.get(SETTINGS)!)
      file.pluginConfigs = { [OPTIONS.plugin]: { options: { 'signin.region': 'us' } } }
      rigged.files.set(SETTINGS, JSON.stringify(file))
      wipeSettingsMemos()
    })
    expect(JSON.parse(r.files.get(SETTINGS)!).pluginConfigs[OPTIONS.plugin].options).toEqual({ 'signin.region': 'us' })
    expect(r.stored()[ID]).toBeUndefined()
    expect(answer).toMatchObject({ ok: false, kept: false })
  })

  it('is in the verdict also when the check did not wait for it, and refused after that', async () => {
    const r = await rig({})
    const definition = getProviderDefinition(ID)!
    let late: Promise<void> | undefined
    definition.codeListing = {
      verify: async (_transport: unknown, _id: string, { candidate }: { candidate: { holdSecrets(record: Record<string, string>): Promise<void> } }) => {
        void candidate.holdSecrets({ session_token: 'fresh' })
        setTimeout(() => { late = candidate.holdSecrets({ session_token: 'later' }) }, 1000)
        return { ok: true }
      },
    } as never
    try {
      const verdict = await checkCandidate(
        { transport: r.host.transport, fs: r.fs, homeDir: HOME, sealSecrets: async record => record },
        { providerId: ID, entry: { apiKey: 'typed' }, stored: undefined },
      )
      expect(verdict).toMatchObject({ ok: true, secrets: { session_token: 'fresh' } })
      await vi.advanceTimersByTimeAsync(1000)
      await expect(late).rejects.toThrow('has ended')
      expect(r.left()).toEqual([])
    } finally {
      delete definition.codeListing
    }
  })

  it('is in the same settings write as the key', async () => {
    const writes: string[] = []
    await setup({ ok: true }, async r => {
      r.beforeWrite((path, text) => { if (path === SETTINGS) writes.push(text) })
    })
    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain('signin.region')
    expect(writes[0]).toContain('typed')
  })

  it('and those stay out when another connection was stored meanwhile', async () => {
    const { applied, region } = await setup({ ok: false, code: 'auth_unauthorized' }, r =>
      r.request('upsert', { id: ID, config: { apiKey: 'better' } }))
    expect([applied, region]).toEqual([0, false])
  })
})

describe('the entry a check uses', () => {
  it('is in no answer, list, event, settings write or log line, its key is sealed, and nothing of it is left', async () => {
    const r = await rig()
    const seen: string[] = []
    r.beforeWrite((path, text) => { if (!path.includes(CHECK)) seen.push(text); else expect(text).toBe('{"secrets":["management_key"]}') })
    const answers: unknown[] = []
    for (const apiKey of ['mistyped', 'lost', 'better']) {
      answers.push(await r.request('connect', { id: ID, apiKey, secrets: { management_key: `mk-${apiKey}` } }))
    }
    expect(answers).toMatchObject([{ errorCode: 'auth_unauthorized' }, { ok: false }, { ok: true }])
    answers.push(await r.request('list', {}))
    expect(JSON.stringify([answers, seen, r.events, lines])).not.toContain(CHECK)
    const published = JSON.stringify(r.host.publishes)
    expect(published).toContain(CHECK)
    for (const plain of ['mistyped', 'better', 'mk-']) expect(published).not.toContain(plain)
    expect([r.left(), r.notes().length], 'named until the host has it on disk').toEqual([[], 1])
    await settle()
    expect([r.left(), r.notes()]).toEqual([[], []])
  })

  it('cannot be written as a provider', async () => {
    const r = await rig()
    for (const [action, payload] of [
      ['upsert', { id: `${CHECK}1`, config: {} }], ['connect', { id: `${CHECK}1` }], ['setActive', { id: `${CHECK}1` }],
    ] as const) {
      await expect(r.request(action, payload as never)).rejects.toThrow('is not a provider id')
    }
  })

  it('left by a crash is blanked at the next start', async () => {
    const r = await rig()
    r.host.beforePublish((_count, configs) => {
      const [id, entry] = Object.entries(configs)[0]!
      if (id.startsWith(CHECK) && entry.apiKey === '') throw new Error('the browser is gone')
    })
    await r.request('connect', { id: ID, apiKey: 'mistyped', secrets: { management_key: 'mk' } })
    expect(r.left()).toHaveLength(1)
    expect(r.notes()).toHaveLength(1)
    r.host.beforePublish(() => {})
    await blankLeftCandidates({ transport: r.host.transport, fs: r.fs, homeDir: HOME })
    await settle()
    expect([r.left(), r.notes()]).toEqual([[], []])
  })

  it('stays named when only its last blanking fails, also after an earlier check', async () => {
    const r = await rig()
    await r.request('connect', { id: ID, apiKey: 'mistyped' })
    let blanks = 0
    r.host.beforePublish((_count, configs) => {
      if (Object.entries(configs).some(([id, entry]) => id.startsWith(CHECK) && entry.apiKey === '') && ++blanks === 2) throw new Error('busy')
    })
    await r.request('connect', { id: ID, apiKey: 'banned' })
    await settle()
    expect([r.left().length, r.notes().length]).toEqual([1, 1])
    await blankLeftCandidates({ transport: r.host.transport, fs: r.fs, homeDir: HOME })
    expect(r.left()).toEqual([])
  })

  it('is blanked although another profile took the note away', async () => {
    const r: Awaited<ReturnType<typeof rig>> = await rig({ [ID]: WORKING }, request => {
      for (const path of r.notes()) r.files.delete(path)
      return vendor(request)
    })
    await r.request('connect', { id: ID, apiKey: 'mistyped' })
    expect(r.left()).toEqual([])
  })

  it('is not used while its note cannot be read', async () => {
    const r = await rig()
    const read = r.fs.readFile
    r.fs.readFile = (async (path: string, options: never) => {
      if (path.includes(CHECK)) throw new Error('FS_ERROR: held by another program')
      return read(path, options)
    }) as never
    expect(await r.request('connect', { id: ID, apiKey: 'better' })).toMatchObject({ ok: false, kept: false })
    expect(r.host.publishes.some(configs => Object.keys(configs).some(id => id.startsWith(CHECK)))).toBe(false)
  })

  it('is never shared by two checks', async () => {
    const r = await rig({})
    const ids = ['a', 'b', 'c', 'd', 'e'].map(name => `key-${name}`)
    await Promise.all(ids.map(apiKey => r.request('connect', { id: ID, apiKey })))
    expect(new Set(r.host.sent.map(({ key }) => key))).toEqual(new Set(ids))
    await settle()
    expect([r.left(), r.notes()]).toEqual([[], []])
  })
})

it('no failing write or publish leaves a key with the address or marker of another', async () => {
  for (const kind of ['write', 'publish'] as const) {
    for (const nth of [1, 2, 3, 4, 5, 6]) {
      const r = await rig()
      const units = new Set<string>()
      let count = 0
      const maybeFail = () => { if (++count === nth) throw new Error('held by another program') }
      r.beforeWrite(() => { if (kind === 'write') maybeFail() })
      r.host.beforePublish(() => { if (kind === 'publish') maybeFail() })
      const look = () => {
        const { apiKey, baseUrl } = r.host.entries[ID]!
        units.add(`${opened(apiKey)} at ${baseUrl ?? VENDOR}`)
        units.add(`${opened(r.stored()[ID]?.apiKey)} at ${r.stored()[ID]?.baseUrl || VENDOR}`)
      }
      for (const [apiKey, baseUrl] of [['mistyped', RELAY], ['better', RELAY], ['good', '']] as const) {
        await r.request('connect', { id: ID, apiKey, baseUrl }).catch(() => {})
        look()
      }
      for (const { key, url } of r.host.sent) units.add(`${key} at ${url.startsWith(RELAY) ? RELAY : VENDOR}`)
      const allowed = [`good at ${VENDOR}`, `better at ${RELAY}`, `mistyped at ${RELAY}`]
      expect([...units].filter(unit => !allowed.includes(unit)), `${kind} ${nth}`).toEqual([])
    }
  }
})
