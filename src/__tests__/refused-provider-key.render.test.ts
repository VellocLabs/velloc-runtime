// @vitest-environment happy-dom
/**
 * A key typed over a working connection (F-12): the Models page over the
 * registered `providers` handler. The working one stays whichever write fails.
 */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import type { BrowserLlmCatalog } from '../browser/bridge/protocol/nexus_llm'
import { SettingsBridgeContext } from '../browser/webview/nexusSettingsBridge'
import { ModelsSection } from '../browser/webview/settings/sections/ModelsSection'
import type { NexusProviderConfig } from '../settings/settingsTypes'
import { sealed } from './_helpers/mergingHost'
import { createBuiltInProviderActions } from '../browser/webview/settings/sections/models/builtInProviderActions'
import { wipeSettingsMemos } from '../settings/settingsStore'
import { providersRig, SETTINGS, unitOf } from './_helpers/providersRig'

const ID = 'openrouter'
const ONE = 'https://one.example.test/v1'
const TWO = 'https://two.example.test/v1'
const WORKING: NexusProviderConfig = {
  apiKey: sealed('good'), trust: 'trusted', lastVerification: { providerId: ID, verifiedAtMs: 1 },
}
const catalog: BrowserLlmCatalog = {
  providers: [{ id: ID, label: 'Router', iconSvg: '', enabled: true, defaultModelId: 'm', models: [{ id: 'm', label: 'M', enabled: true }] }],
}

async function openPage(answer: Parameters<typeof providersRig>[1] = ({ key }) => ({ status: key === 'good' ? 200 : 401 })) {
  const rig = await providersRig({ [ID]: WORKING }, answer)
  const transport = {
    request: async ({ route }: { route: { action: string } }) => ({
      ok: true,
      result: route.action === 'list'
        ? { providers: [{ id: ID, name: 'Router', type: 'cloud', authMode: 'api_key', hasDefaultBaseUrl: true }] }
        : {},
    }),
    subscribeEvents: () => () => {},
  } as unknown as BrowserBridgeTransport
  render(createElement(SettingsBridgeContext.Provider, { value: rig.bridge }, createElement(ModelsSection, { catalog, transport })))
  fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
  await screen.findByTestId('models-base-url')
  vi.useFakeTimers()
  const field = (name: string) => screen.getByTestId(`models-${name}`) as HTMLInputElement
  return {
    ...rig, field,
    unit: () => unitOf(rig.stored()[ID]),
    type: (name: string, value: string) => fireEvent.change(field(name), { target: { value } }),
    pass: (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) }),
  }
}

beforeEach(() => { for (const level of ['warn', 'log', 'info', 'debug'] as const) vi.spyOn(console, level).mockImplementation(() => {}) })
afterEach(() => { vi.useRealTimers(); cleanup(); vi.restoreAllMocks() })

const FAILURES = ['nothing', ...['write', 'publish'].flatMap(kind => [1, 2, 3, 4].map(nth => `${kind} ${nth}`))]

describe.each([ONE, TWO])('two refused keys, the second at %s', second => {
  it.each(FAILURES)('leave the working connection when %s fails', async failing => {
    const page = await openPage()
    let count = 0
    const maybeFail = (kind: string) => () => {
      if (failing.startsWith(kind) && failing === `${kind} ${++count}`) throw new Error('held by another program')
    }
    page.beforeWrite(maybeFail('write'))
    page.host.beforePublish(maybeFail('publish'))
    page.type('base-url', ONE)
    page.type('api-key', 'first')
    await page.pass(3000)
    if (second !== ONE) page.type('base-url', second)
    page.type('api-key', 'second')
    await page.pass(3000)
    expect(screen.queryAllByText('Failed'), 'the error is shown').not.toHaveLength(0)
    const asked = page.host.sent.length
    await page.pass(5000)
    expect(page.host.sent.length, 'the same pair is not tried again').toBe(asked)

    expect(page.unit()).toBe('good at the vendor, trusted')
    expect(unitOf(page.host.entries[ID])).toContain('good at')
    expect(page.host.sent.filter(({ key, url }) => key === 'good' && !url.includes('openrouter.ai'))).toEqual([])
    expect([page.field('api-key').value, page.field('base-url').value], 'there to be corrected').toEqual(['second', second])
  })
})

it('the error goes with the refused key: the connection still works', async () => {
  const page = await openPage()
  page.type('api-key', 'first')
  await page.pass(3000)
  expect(screen.queryAllByText('Failed')).not.toHaveLength(0)
  page.type('api-key', '')
  expect(screen.queryAllByText('Failed')).toHaveLength(0)
})

it('a refused key and its error stay when something else of the provider changes', async () => {
  const page = await openPage()
  page.type('api-key', 'first')
  await page.pass(3000)
  expect(screen.queryAllByText('Failed')).not.toHaveLength(0)
  fireEvent.click(page.field('trust-official'))
  await page.pass(3000)
  expect(page.field('api-key').value).toBe('first')
  expect(screen.queryAllByText('Failed')).not.toHaveLength(0)
  expect(page.unit()).toBe('good at the vendor, untrusted')
  expect(page.host.sent.map(({ key }) => key), 'not tried again').toEqual(['first'])
})

it('a key stays typed, and its error comes, when the providers change during its check', async () => {
  let release = () => {}
  const page = await openPage(async ({ key }) => {
    if (key === 'first') await new Promise<void>(resolve => { release = resolve })
    return { status: 401 }
  })
  page.type('api-key', 'first')
  await page.pass(2000)
  await act(async () => { await page.request('upsert', { id: 'ollama', config: { baseUrl: 'http://localhost:11434' } }) })
  await page.pass(1000)
  await act(async () => release())
  await page.pass(3000)
  expect(page.field('api-key').value).toBe('first')
  expect(screen.queryAllByText('Failed')).not.toHaveLength(0)
})

it('a key that was stored leaves the field', async () => {
  const page = await openPage(() => ({ status: 200, body: '{"data":[]}' }))
  page.type('api-key', 'second')
  await page.pass(5000)
  expect(page.unit()).toBe('second at the vendor, trusted')
  expect(page.field('api-key').value).toBe('')
  expect(page.host.sent.filter(({ key }) => key === 'second').length).toBeLessThan(3)
})

it('a key stored after the page gave up on its check leaves the field, with the error', async () => {
  const page = await openPage(() => ({ status: 200, body: '{"data":[]}' }))
  const request = page.bridge.request.bind(page.bridge) as (route: { action: string }, payload: unknown) => Promise<unknown>
  page.bridge.request = (async (route: { action: string }, payload: unknown) => {
    if (route.action !== 'connect') return request(route, payload)
    setTimeout(() => void request(route, payload), 2000)
    return { ok: false, errorCode: 'network_timeout', kept: false }
  }) as never
  page.type('api-key', 'second')
  await page.pass(1500)
  expect(screen.queryAllByText('Failed')).not.toHaveLength(0)
  await page.pass(5000)
  expect(page.unit()).toBe('second at the vendor, trusted')
  expect(page.field('api-key').value).toBe('')
  expect(screen.queryAllByText('Failed')).toHaveLength(0)
})

describe('a connection stored while its form was closed and opened again', () => {
  const storeMeanwhile = async () => {
    let release = () => {}
    const page: Awaited<ReturnType<typeof openPage>> = await openPage(async ({ key }) => {
      if (key === 'second' && page.host.sent.filter(sent => sent.key === 'second').length === 1) await new Promise<void>(resolve => { release = resolve })
      return { status: 200, body: '{"data":[]}' }
    })
    page.type('base-url', ONE)
    page.type('api-key', 'second')
    await page.pass(2000)
    fireEvent.click(screen.getByText('Providers'))
    await page.pass(100)
    fireEvent.click(screen.getByTestId(`models-provider-settings-${ID}`))
    await page.pass(100)
    await act(async () => release())
    await page.pass(6000)
    return page
  }

  it('never has its key sent to the address before', async () => {
    const page = await storeMeanwhile()
    expect(page.field('base-url').value).toBe(ONE)
    expect(page.unit()).toBe(`second at ${ONE}, untrusted`)
    expect(page.host.sent.filter(({ key, url }) => key === 'second' && !url.startsWith(ONE))).toEqual([])
  })
})

it.each([
  ['taken back is not sent to an address typed since', 'second', TWO],
  ['that is stored goes back with the address typed back', '', ''],
])('a key %s', async (_what, key, after) => {
  let release: (() => void) | undefined
  const page = await openPage(async ({ url }) => {
    if (url.startsWith(ONE) && !release) await new Promise<void>(resolve => { release = resolve })
    return { status: 200, body: '{"data":[]}' }
  })
  page.type('base-url', ONE)
  if (key) page.type('api-key', key)
  await page.pass(2000)
  expect(release).toBeDefined()
  if (key) page.type('api-key', '')
  page.type('base-url', after)
  await act(async () => release!())
  await page.pass(6000)
  expect(page.field('base-url').value).toBe(after)
  expect(page.host.sent.filter(({ url }) => url.startsWith(TWO))).toEqual([])
  expect(page.unit()).toBe(key ? `second at ${ONE}, untrusted` : 'good at the vendor, trusted')
})

it('an address typed and taken back at once follows the one stored elsewhere', async () => {
  const page = await openPage(() => ({ status: 200, body: '{"data":[]}' }))
  page.type('base-url', ONE)
  page.type('base-url', '')
  await act(async () => { await page.request('upsert', { id: ID, config: { apiKey: 'other', baseUrl: TWO }, patch: true }) })
  await page.pass(5000)
  expect(page.field('base-url').value).toBe(TWO)
  expect(page.unit()).toContain(`other at ${TWO}`)
  expect(page.host.sent.filter(({ key, url }) => key === 'other' && !url.startsWith(TWO))).toEqual([])
})

it('a key stored elsewhere does not go to an address typed over another connection', async () => {
  const page = await openPage(() => ({ status: 200, body: '{"data":[]}' }))
  page.type('base-url', ONE)
  await act(async () => { await page.request('upsert', { id: ID, config: { apiKey: 'other', baseUrl: TWO }, patch: true }) })
  await page.pass(5000)
  expect(page.unit()).toContain(`other at ${TWO}`)
  expect(page.host.sent.filter(({ url }) => url.startsWith(ONE))).toEqual([])
})

it('a key stored elsewhere that the page was not told of yet goes nowhere, without an error', async () => {
  const page = await openPage(() => ({ status: 200, body: '{"data":[]}' }))
  page.type('base-url', ONE)
  // As another window's write, before its event arrives.
  const file = JSON.parse(page.files.get(SETTINGS)!)
  file.providers.configs[ID].apiKey = sealed('other')
  page.files.set(SETTINGS, JSON.stringify(file))
  wipeSettingsMemos()
  await page.pass(6000)
  expect(page.host.sent).toEqual([])
  expect(page.unit()).toBe('other at the vendor, trusted')
  expect(screen.queryAllByText('Failed')).toHaveLength(0)
  expect(page.field('base-url').value, 'still there, not saved').toBe(ONE)
})

it('a form with nothing unsaved in it follows the address stored elsewhere', async () => {
  const page = await openPage(() => ({ status: 200, body: '{"data":[]}' }))
  const moveTo = (baseUrl: string) => act(async () => { await page.request('upsert', { id: ID, config: { baseUrl }, patch: true }) })
  page.type('base-url', ONE)
  await page.pass(5000)
  expect(page.unit()).toBe(`good at ${ONE}, untrusted`)
  await moveTo(TWO)
  await page.pass(100)
  expect(page.field('base-url').value).toBe(TWO)
  page.type('api-key', 'mine')
  await moveTo(ONE)
  await page.pass(100)
  expect(page.field('base-url').value, 'beside the typed key').toBe(TWO)
  page.type('api-key', '')
  expect(page.field('base-url').value).toBe(ONE)
})

it('a key whose address is changed during its check goes on to that address', async () => {
  let release: (() => void) | undefined
  const page = await openPage(async ({ url }) => {
    if (url.startsWith(ONE) && !release) await new Promise<void>(resolve => { release = resolve })
    return { status: 200, body: '{"data":[]}' }
  })
  page.type('base-url', ONE)
  page.type('api-key', 'second')
  await page.pass(2000)
  page.type('base-url', TWO)
  await act(async () => release!())
  await page.pass(6000)
  expect(page.unit()).toBe(`second at ${TWO}, untrusted`)
  expect(page.field('api-key').value).toBe('')
})

it('an address stored elsewhere does not get a key typed for the one before', async () => {
  const page = await openPage(({ key }) => ({ status: key === 'good' ? 200 : 401 }))
  page.type('api-key', 'mine')
  await act(async () => { await page.request('upsert', { id: ID, config: { baseUrl: TWO }, patch: true }) })
  await page.pass(5000)
  expect(page.host.sent.filter(({ key, url }) => key === 'mine' && url.startsWith(TWO))).toEqual([])
})

it('a refused key stays when the provider is connected with another one elsewhere', async () => {
  const page = await openPage()
  page.type('api-key', 'first')
  await page.pass(3000)
  await act(async () => {
    await page.request('upsert', { id: ID, config: { apiKey: 'other', lastVerification: { providerId: ID, verifiedAtMs: 9 } }, patch: true })
  })
  await page.pass(3000)
  expect(page.field('api-key').value).toBe('first')
  expect(screen.queryAllByText('Failed')).not.toHaveLength(0)
})

it('a save, a reset and a failed box change touch only the form they began in', async () => {
  let form: NexusProviderConfig = { apiKey: 'same', trust: 'untrusted' }
  let isShown = true
  const ref = <T>(current: T) => ({ current })
  let isRefusing = false
  const { save, saveTrust, doReset } = createBuiltInProviderActions({
    selectedId: ID, form, saved: WORKING, savingRef: ref(false), formRef: ref(form), hasStoredKey: true, local: undefined,
    enforcedTrust: ref(null), failed: ref(null), typedOver: ref(null), resets: ref(0), waitingTrust: ref(new Map()),
    bridge: { request: async () => {
      if (isRefusing) throw new Error('held by another program')
      return { ok: true, configs: {} }
    } },
    transport: { request: async () => ({ ok: true, result: {} }) }, isShown: () => isShown,
    setForm: (change: NexusProviderConfig | ((current: NexusProviderConfig) => NexusProviderConfig)) => {
      form = typeof change === 'function' ? change(form) : change
    },
    setSaving: () => {}, setVerifyError: () => {}, setKeyStoredFor: () => {}, setResetOpen: () => {}, reload: async () => {}, loadRegistry: async () => {},
  } as unknown as Parameters<typeof createBuiltInProviderActions>[0])
  isShown = false
  await save()
  await doReset()
  isRefusing = true
  // The box itself changes at once; its form is left before the write fails.
  isShown = true
  const change = saveTrust('untrusted')
  form = { apiKey: 'same', trust: 'untrusted' }
  isShown = false
  await change
  isRefusing = false
  expect(form, 'the form of the provider opened meanwhile').toEqual({ apiKey: 'same', trust: 'untrusted' })
  isShown = true
  await save()
  expect(form.apiKey).toBeUndefined()
})

it('no error comes for a key taken back while it was checked', async () => {
  let release = () => {}
  const page = await openPage(async ({ key }) => {
    if (key === 'first') await new Promise<void>(resolve => { release = resolve })
    return { status: 401 }
  })
  page.type('api-key', 'first')
  await page.pass(2000)
  page.type('api-key', '')
  await act(async () => release())
  await page.pass(3000)
  expect(page.host.sent.map(({ key }) => key)).toEqual(['first'])
  expect(screen.queryAllByText('Failed')).toHaveLength(0)
})

it('an address of spaces starts no check', async () => {
  const page = await openPage()
  page.type('base-url', '  ')
  await page.pass(5000)
  expect(page.host.sent).toEqual([])
})

it('an address typed while a key is checked never gets that key', async () => {
  let release = () => {}
  const page = await openPage(async ({ key }) => {
    if (key === 'first') await new Promise<void>(resolve => { release = resolve })
    return { status: 401 }
  })
  page.type('base-url', ONE)
  page.type('api-key', 'first')
  await page.pass(2000)
  page.type('api-key', '')
  page.type('base-url', TWO)
  await act(async () => release())
  await page.pass(5000)
  expect(page.unit()).toBe('good at the vendor, trusted')
  expect(page.host.sent.filter(({ key, url }) => key === 'first' && !url.startsWith(ONE))).toEqual([])
})
