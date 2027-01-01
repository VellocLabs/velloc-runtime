import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import { SHARED_PROVIDER_ICON_SVG } from '../config/sharedProviderId'
import { setSharedProviderDefinitions } from '../config/nexusModelConfig/providers'
import { dropSharedProviderListing, resetRuntimeProviders, setRuntimeProviderConfigs, setSharedProviderListing } from '../models/drivers/runtimeProviders'
import { DISPLAY_NAME_MAX, withDisplayNames } from '../models/usage/displayNames'
import { CREATE_STATEMENTS, DISPLAY_NAMES_MAX, REQUEST_LOG_SCHEMA_VERSION } from '../models/usage/requestLogSchema'
import { RequestLogStore, type RequestLogQuery, type RequestLogRow } from '../models/usage/requestLogStore'
import { attachRequestLogBridge, recordRequest, requestLogIdle, resetRequestLog } from '../models/usage/requestLogWriter'
import { NEXUS_MODEL_CONFIG } from '../config/nexusModelConfig'
import { publishHostProviderIcons, resetHostProviderIcons } from '../config/hostProviderIcons'
import type { BrowserLlmCatalog } from '../browser/bridge/protocol/nexus_llm'
import { resetProviderModelPool } from '../config/nexusModelConfig/providerModelPool'
import { runtimeAppUsage, serveUsageCall } from '../mods/app/appUsageCalls'

type SqlValue = null | number | string

const SHARE = 'shared.2a710f2cba25'
const MODEL = 'O5ZM6aj1a9jsCxDOECSnXg'
const T0 = Date.UTC(2031, 2, 10)
const RANGE = { from: T0, to: T0 + 3_600_000 }

let db: DatabaseSync
let transport: BrowserBridgeTransport
/** SQL the host refuses. */
let refused: RegExp | undefined
const port = () => transport

const send = (over: Partial<RequestLogRow> = {}): RequestLogRow => ({
  startedMs: T0 + 60_000,
  durationMs: 5,
  provider: SHARE,
  model: MODEL,
  usage: { inputTokens: 3, outputTokens: 2 },
  outcome: 'ok',
  ...over,
})

const hostAnswer = (action: string, payload: { sql?: string; params?: SqlValue[]; statements?: { sql: string; params?: SqlValue[] }[] }): unknown => {
  if (action === 'userHome') return '/home/tester'
  if (action === 'exists') return false
  if (action === 'query') {
    if (refused?.test(payload.sql!)) throw new Error('refused')
    const statement = db.prepare(payload.sql!)
    statement.setReturnArrays(true)
    const rows = statement.all(...(payload.params ?? []))
    return { rows, rowCount: rows.length, truncated: false }
  }
  if (action !== 'batch') return { ok: true }
  db.exec('BEGIN')
  const results = payload.statements!.map(({ sql, params }) => ({ rowsAffected: Number(db.prepare(sql).run(...(params ?? [])).changes) }))
  db.exec('COMMIT')
  return { results }
}

/** The person has the share, called `provider`, which offers one model, called `model`. */
function share(provider: string, model: string): void {
  setRuntimeProviderConfigs({ [SHARE]: { source: 'shared', displayName: provider } })
  setSharedProviderDefinitions([
    { config: { providerId: SHARE, filterMode: 'passthrough', models: [] }, label: provider, iconSvg: SHARED_PROVIDER_ICON_SVG, sharedBy: 'Ada', runtimeOnly: true },
  ])
  setSharedProviderListing(SHARE, [{ id: MODEL, name: model, supportsTools: true }])
}

function removeShare(): void {
  setSharedProviderDefinitions([])
  dropSharedProviderListing(SHARE)
  resetProviderModelPool()
  setRuntimeProviderConfigs({})
}

const ask = (by: RequestLogQuery['by']) => runtimeAppUsage({ ...RANGE, by }, port)
const firstBucket = async () => {
  const answer = await ask('hour')
  await requestLogIdle()
  if (answer.by !== 'hour') throw new Error(answer.by)
  return answer.buckets[0]!
}
const kept = () => db.prepare('SELECT provider, model, name FROM display_names ORDER BY model').all().map(row => ({ ...row }))

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  refused = undefined
  transport = {
    request: async (request: { route: { action: string }; payload: object }) => {
      try {
        return { ok: true, result: hostAnswer(request.route.action, request.payload) }
      } catch (error) {
        return { ok: false, error: { code: 'SQLITE_ERROR', message: String(error) } }
      }
    },
  } as unknown as BrowserBridgeTransport
  attachRequestLogBridge(transport)
})

afterEach(async () => {
  await requestLogIdle()
  resetRequestLog()
  setSharedProviderDefinitions([])
  resetRuntimeProviders()
  resetProviderModelPool()
  resetHostProviderIcons()
})

describe('the names beside the ids of a usage answer', () => {
  it('names a shared provider and its model, the ids and figures unchanged', async () => {
    share('Ada', 'Atlas Large 5')
    recordRequest(send())
    await requestLogIdle()
    expect(await firstBucket()).toMatchObject({ provider: SHARE, model: MODEL, providerName: 'Ada', modelName: 'Atlas Large 5', requests: 1, inputTokens: 3 })
  })

  it('names the rows of every grouping that holds a model, and what a switch left', async () => {
    share('Ada', 'Atlas Large 5')
    recordRequest(send({ provider: 'acme', model: 'acme-large', router: { provider: 'mod.router', row: 'auto' }, switchedFrom: { provider: SHARE, model: MODEL, kind: 'rate_limited' } }))
    recordRequest(send())
    await requestLogIdle()
    const names = { providerName: 'Ada', modelName: 'Atlas Large 5' }
    const day = await ask('day')
    expect(day.by === 'day' && day.buckets.find(row => row.provider === SHARE)).toMatchObject(names)
    const request = await ask('request')
    expect(request.by === 'request' && request.requests.find(row => row.provider === SHARE)).toMatchObject(names)
    const moved = await ask('switch')
    const row = moved.by === 'switch' ? moved.switches[0]! : undefined
    expect(row?.from).toEqual({ provider: SHARE, model: MODEL, ...names })
    // Nobody knows what this one is called.
    expect(Object.keys(row!).filter(key => key.endsWith('Name'))).toEqual([])
  })

  it('takes the name a provider of any other kind has in the settings, and its models by their exact id', async () => {
    setRuntimeProviderConfigs({
      'my-server': { isCustomProvider: true, displayName: 'Office server', customModels: [{ modelId: 'swift-4', displayName: 'Swift 4' }] },
      'mod.acme.two': { source: 'mod', name: 'Acme, second account' },
    })
    const row = (provider: string, model: string) => ({ startedMs: T0, durationMs: 1, callId: 1, hop: 1, provider, model, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })
    const { answer } = withDisplayNames({ by: 'request', requests: [row('my-server', 'swift-4'), row('my-server', 'swift-4-mini'), row('mod.acme.two', 'm'), row('openrouter', 'm')] }, [])
    expect(answer.by === 'request' && answer.requests.map(({ providerName, modelName }) => [providerName, modelName])).toEqual([
      ['Office server', 'Swift 4'],
      ['Office server', undefined],
      ['Acme, second account', undefined],
      ['OpenRouter', undefined],
    ])
  })

  it('takes the name the client gives a provider of its own, and the curated name of exactly the version used', async () => {
    // Any curated family that names an older version beside its newest.
    const curated = NEXUS_MODEL_CONFIG.providers.flatMap(({ providerId, models }) =>
      models.flatMap(row => Object.entries(row.versions ?? {}).flatMap(([version, { id, name }]) => (row.family && id && name && id.includes(version) ? [{ providerId, version, id, name }] : []))),
    )[0]!
    const unknown = curated.id.replace(curated.version, `${curated.version.split('.')[0]}.99`)
    setRuntimeProviderConfigs({ [curated.providerId]: {} })
    publishHostProviderIcons({ providers: [{ id: curated.providerId, label: 'Client name', models: [] }] } as unknown as BrowserLlmCatalog)
    for (const model of [curated.id, unknown]) recordRequest(send({ provider: curated.providerId, model }))
    await requestLogIdle()
    const answer = await ask('hour')
    const names = new Map(answer.by === 'hour' ? answer.buckets.map(row => [row.model, [row.providerName, row.modelName]]) : [])
    expect(names.get(curated.id)).toEqual(['Client name', curated.name])
    // A version nobody named takes no neighbour's name.
    expect(names.get(unknown)).toEqual(['Client name', undefined])
  })

  it('leaves an answer without models as it is', () => {
    const answer = { by: 'purpose' as const, purposes: [], truncated: false }
    expect(withDisplayNames(answer, [{ provider: SHARE, model: '', name: 'Ada' }])).toEqual({ answer, learned: [] })
  })

  it('takes no name that repeats the id or is too long to show', async () => {
    share(SHARE, 'x'.repeat(DISPLAY_NAME_MAX + 1))
    recordRequest(send())
    await requestLogIdle()
    const bucket = await firstBucket()
    expect('providerName' in bucket || 'modelName' in bucket).toBe(false)
    expect(kept()).toEqual([])
  })

  it('reaches a router\'s settings app for its own rows alone', async () => {
    share('Ada', 'Atlas Large 5')
    recordRequest(send())
    recordRequest(send({ provider: 'openrouter', model: 'm', router: { provider: 'mod.router', row: 'auto' } }))
    await requestLogIdle()
    const answer = await serveUsageCall({ router: 'mod.router' }, 'query', [{ ...RANGE, by: 'hour' }], query => runtimeAppUsage(query, port))
    expect(answer.by === 'hour' && answer.buckets.map(row => [row.provider, row.providerName])).toEqual([['openrouter', 'OpenRouter']])
    expect(JSON.stringify(answer)).not.toContain('Ada')
  })
})

describe('the names the log keeps', () => {
  it('name a share that was removed after it was used', async () => {
    share('Ada', 'Atlas Large 5')
    recordRequest(send())
    await requestLogIdle()
    removeShare()
    expect(await firstBucket()).toMatchObject({ provider: SHARE, model: MODEL, providerName: 'Ada', modelName: 'Atlas Large 5' })
  })

  it('are learned by a read for rows written before names were kept', async () => {
    recordRequest(send())
    await requestLogIdle()
    expect(kept()).toEqual([])
    share('Ada', 'Atlas Large 5')
    expect(await firstBucket()).toMatchObject({ providerName: 'Ada' })
    removeShare()
    expect(await firstBucket()).toMatchObject({ providerName: 'Ada', modelName: 'Atlas Large 5' })
  })

  it('give way to the name in use, which is then the one kept', async () => {
    share('Ada', 'Atlas Large 5')
    recordRequest(send())
    await requestLogIdle()
    share('Ada at work', 'Atlas Large 6')
    expect(await firstBucket()).toMatchObject({ providerName: 'Ada at work', modelName: 'Atlas Large 6' })
    expect(kept()).toEqual([
      { provider: SHARE, model: '', name: 'Ada at work' },
      { provider: SHARE, model: MODEL, name: 'Atlas Large 6' },
    ])
  })

  it('outlast the entry of a provider whose type is still known, and no name of the type takes their place', async () => {
    setRuntimeProviderConfigs({ openrouter: { name: 'Work account' } })
    recordRequest(send({ provider: 'openrouter', model: 'm' }))
    await requestLogIdle()
    setRuntimeProviderConfigs({})
    recordRequest(send({ provider: 'openrouter', model: 'm' }))
    await requestLogIdle()
    expect((await firstBucket()).providerName).toBe('Work account')
    expect(kept()).toEqual([{ provider: 'openrouter', model: '', name: 'Work account' }])
  })

  it('are bounded, the ones written longest ago going first', async () => {
    const store = new RequestLogStore({ transport: port, dbPath: '/home/tester/.velloc/usage/usage.sqlite' })
    await store.keepNames(Array.from({ length: DISPLAY_NAMES_MAX }, (_, i) => ({ provider: 'p', model: `m${i}`, name: `n${i}` })))
    await store.keepNames([{ provider: 'p', model: 'm0', name: 'renamed' }, { provider: 'p', model: 'one more', name: 'n' }])
    const names = await store.keptNames()
    expect(names).toHaveLength(DISPLAY_NAMES_MAX)
    expect(names.find(row => row.model === 'm0')?.name).toBe('renamed')
    expect(names.some(row => row.model === 'm1')).toBe(false)
  })

  it('cost an answer nothing but the names when they cannot be read', async () => {
    recordRequest(send())
    await requestLogIdle()
    refused = /display_names/
    expect(await firstBucket()).toMatchObject({ provider: SHARE, requests: 1 })
  })

  it('are added to a file without them, whose version stays the same for an older build', async () => {
    for (const sql of CREATE_STATEMENTS) if (!sql.includes('display_names')) db.exec(sql)
    share('Ada', 'Atlas Large 5')
    recordRequest(send())
    await requestLogIdle()
    expect(kept()).toHaveLength(2)
    expect({ ...db.prepare("SELECT value FROM log_meta WHERE key = 'schema_version'").get() }).toEqual({ value: REQUEST_LOG_SCHEMA_VERSION })
  })
})
