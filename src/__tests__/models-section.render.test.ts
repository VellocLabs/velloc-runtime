// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'

import { ModelsSection } from '../browser/webview/settings/sections/ModelsSection'
import { settleEchoedOrder } from '../browser/webview/settings/sections/models/providerOrder'
import type { ModelsLandingRequest } from '../browser/webview/settings/sections/models/modelsPageLanding'
import { SettingsBridgeContext } from '../browser/webview/nexusSettingsBridge'
import type { NexusSettingsBridge } from '../browser/webview/nexusSettingsBridge'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import type { BrowserLlmCatalog, BrowserLlmProvider } from '../browser/bridge/protocol/nexus_llm'
import type { ProviderAuthProviderInfo } from '../browser/bridge/protocol/providerAuth'
import { entryId } from '../config/nexusModelConfig/modelEntries'
import type { NexusProviderConfig } from '../settings/settingsTypes'
import { OPENCODE_ZEN_USER_AGENT } from '../config/opencodeZen'
import { hasUnsavedEdits } from '../glic/unsavedEditsGate'
import { RUNTIME_CHECK_ANSWER_MS } from '../browser/webview/settings/clients'
import { connectModelState, endConnect, requestConnect } from '../browser/webview/connectModel'
import { groupProviders } from '../browser/webview/settings/sections/models/providerGroups'
import { QWEN_CODE_PROVIDER_MODEL_CONFIG } from '../config/nexusModelConfig/providers/qwenCode/config'

// OpenCode Zen is switched off in the product (`OPENCODE_ZEN_ENABLED`); the
// preset flow below switches it on through this getter.
const zenSwitch = vi.hoisted(() => ({ enabled: false }))
vi.mock('../config/opencodeZen', async importOriginal => {
  const actual = await importOriginal<typeof import('../config/opencodeZen')>()
  return {
    ...actual,
    get OPENCODE_ZEN_ENABLED() {
      return zenSwitch.enabled
    },
  }
})

/**
 * ModelsSection: the Base URL placeholder is the selected provider's default; there is no "Save" button; typing an
 * API key auto-connects (providers.upsert, then providers.verify with the stored key, then providers.setActive).
 */

const OPENAI_BASE_URL = 'https://api.openai.com/v1'

const catalog: BrowserLlmCatalog = {
  providers: [
    {
      id: 'openai',
      label: 'OpenAI',
      iconSvg: '',
      enabled: true,
      defaultModelId: 'gpt-x',
      models: [{ id: 'gpt-x', label: 'GPT X', enabled: true }],
    },
  ],
}

type Calls = {
  /** The host's DRAFT-key probe (`providerAuth.verify`). */
  verify: number
  /** The runtime's check of a connection, stored once it passed (`providers.connect`). */
  connect: number
  upsert: number
  setActive: number
  remove: number
}

function makeHarness(initialConfigs: Record<string, NexusProviderConfig> = {}) {
  const calls: Calls = { verify: 0, connect: 0, upsert: 0, setActive: 0, remove: 0 }
  const upserts: { id: string; config: NexusProviderConfig; patch?: boolean; onlyAt?: string }[] = []
  const connects: Array<NexusProviderConfig & { id: string }> = []
  let configs: Record<string, NexusProviderConfig> = { ...initialConfigs }
  // A `providers.changed` broadcast the test raises by hand: nothing orders it against `providers.list` responses,
  // so one raised by an earlier write can arrive after a later write. Every subscriber hears it.
  const subscribers = new Set<(envelope: unknown) => void>()
  const onEvent = (envelope: unknown) => {
    for (const subscriber of [...subscribers]) subscriber(envelope)
  }
  const emitProvidersChanged = (payload: Record<string, NexusProviderConfig>) => {
    onEvent({
      route: { capability: 'providers', action: 'changed' },
      payload: { configs: payload, activeProviderId },
    })
  }
  let activeProviderId: string | undefined = Object.keys(initialConfigs)[0]

  // Host DIRECT bridge: providerAuth.list (registry) + providerAuth.verify.
  const transport = {
    request: vi.fn(async (req: { route: { action: string } }) => {
      switch (req.route.action) {
        case 'list':
          return {
            ok: true,
            result: {
              providers: [
                {
                  id: 'openai',
                  name: 'OpenAI',
                  type: 'cloud',
                  authMode: 'apiKey',
                  baseUrl: OPENAI_BASE_URL,
                  hasDefaultBaseUrl: true,
                },
              ],
            },
          }
        case 'verify':
          calls.verify += 1
          return { ok: true, result: { success: true, verifiedAtMs: 123 } }
        default:
          return { ok: true, result: {} }
      }
    }),
    subscribeEvents: () => () => {},
  } as unknown as BrowserBridgeTransport

  // Worker settings bridge: providers.list / upsert / setActive (+ events).
  const bridge = {
    request: vi.fn(
      async (
        route: { action: string },
        payload: { id?: string; config?: NexusProviderConfig; patch?: boolean; onlyAt?: string },
      ) => {
        switch (route.action) {
          case 'list':
            return { configs, activeProviderId }
          case 'upsert':
            calls.upsert += 1
            upserts.push({ ...payload, id: payload.id!, config: payload.config! })
            configs = { ...configs, [payload.id!]: { ...(payload.patch ? configs[payload.id!] : {}), ...payload.config! } }
            activeProviderId = activeProviderId ?? payload.id
            return { ok: true, configs, activeProviderId }
          case 'remove': {
            calls.remove += 1
            const next = { ...configs }
            delete next[payload.id!]
            configs = next
            activeProviderId = undefined
            return { ok: true, configs, activeProviderId }
          }
          case 'setActive':
            calls.setActive += 1
            activeProviderId = payload.id
            return { ok: true, configs, activeProviderId }
          case 'connect': {
            calls.connect += 1
            const { id, ...connection } = payload as NexusProviderConfig & { id: string }
            connects.push({ id, ...connection })
            configs = { ...configs, [id]: { ...configs[id], ...connection, lastVerification: { providerId: id, verifiedAtMs: 456 } } }
            activeProviderId = activeProviderId ?? id
            // The runtime tells of the write before the check's listing is in and the request is answered.
            emitProvidersChanged(Object.fromEntries(Object.entries(configs).map(([each, { apiKey, ...rest }]) =>
              [each, apiKey ? { ...rest, hasApiKey: true } : rest])))
            await new Promise(resolve => setTimeout(resolve, 20))
            return { ok: true, verifiedAtMs: 456 }
          }
          default:
            return {}
        }
      },
    ),
    subscribeEvents: (listener: (envelope: unknown) => void) => {
      subscribers.add(listener)
      return () => {
        subscribers.delete(listener)
      }
    },
  } as unknown as NexusSettingsBridge

  return { calls, upserts, connects, transport, bridge, emitProvidersChanged }
}

type BridgeRequestMock = Mock<(route: { action: string }, payload: unknown) => Promise<any>>

/** Answer with keys sealed, as the worker adapter does: a stored key reads back as `hasApiKey` only. */
function sealKeysInResponses(bridge: NexusSettingsBridge) {
  const request = bridge.request as unknown as BridgeRequestMock
  const inner = request.getMockImplementation()!
  request.mockImplementation(async (route, payload) => {
    const res = await inner(route, payload)
    if (!res?.configs) return res
    const configs: Record<string, NexusProviderConfig> = {}
    for (const [id, { apiKey, ...rest }] of Object.entries(res.configs as Record<string, NexusProviderConfig>)) {
      configs[id] = apiKey ? { ...rest, hasApiKey: true } : rest
    }
    return { ...res, configs }
  })
}

afterEach(() => {
  cleanup()
  zenSwitch.enabled = false
  ;(globalThis as { __nexusUnsavedEdits?: number }).__nexusUnsavedEdits = 0
})

/**
 * The page opens on the home list of added providers; the editor is reached
 * through a row's Settings button…
 */
async function openProviderSettings(id: string) {
  fireEvent.click(await screen.findByTestId(`models-provider-settings-${id}`))
}

/** …or through the "Add provider" dropdown. */
async function addProviderFromMenu(itemTestId: string) {
  fireEvent.keyDown(await screen.findByTestId('models-add-provider'), {
    key: 'Enter',
  })
  fireEvent.click(await screen.findByTestId(itemTestId))
}

const oauthCatalog: BrowserLlmCatalog = {
  providers: [
    {
      id: 'chatgpt-pro',
      label: 'ChatGPT Pro',
      iconSvg: '',
      enabled: true,
      defaultModelId: 'gpt-5.5',
      models: [{ id: 'gpt-5.5', label: 'GPT-5.5', enabled: true }],
    },
  ],
}

/**
 * Harness for an OAuth (sign-in) provider like ChatGPT Pro. `beginOAuth`
 * returns a user code; `oauthStatus` reports NOT connected on the first poll
 * and connected on the second, mimicking the device-code dance completing in
 * the background. Connection state lives only in this fake broker registry —
 * settings.json (`providers.list`) never carries it — which is exactly why the
 * worker `providers.changed` broadcast never fires for OAuth.
 */
function makeOAuthHarness({ starts = true, isFinished = true }: { starts?: boolean; isFinished?: boolean } = {}) {
  let statusPolls = 0
  const transport = {
    request: vi.fn(async (req: { route: { action: string } }) => {
      switch (req.route.action) {
        case 'list':
          return {
            ok: true,
            result: {
              providers: [
                {
                  id: 'chatgpt-pro',
                  name: 'ChatGPT Pro',
                  type: 'cloud',
                  authMode: 'oauth',
                  connected: isFinished && statusPolls >= 2,
                },
              ],
            },
          }
        case 'beginOAuth':
          return !starts ? { ok: false, error: { code: 'LLM_ERROR', message: 'no network' } } : {
            ok: true,
            result: {
              success: true,
              userCode: 'ABCD-1234',
              verificationUri: 'https://auth.example/device',
            },
          }
        case 'oauthStatus':
          statusPolls += 1
          return { ok: true, result: { connected: isFinished && statusPolls >= 2 } }
        default:
          return { ok: true, result: {} }
      }
    }),
    subscribeEvents: () => () => {},
  } as unknown as BrowserBridgeTransport

  // Worker settings bridge: OAuth never persists a config here, so `list`
  // stays empty and no `providers.changed` is broadcast.
  const bridge = {
    request: vi.fn(async (route: { action: string }) => {
      if (route.action === 'list') return { configs: {}, activeProviderId: undefined }
      return {}
    }),
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge

  return { transport, bridge }
}

/** Ollama, which answers at its usual address once `running` is set. */
function makeLocalHarness(activeProviderId?: string, isProven = false) {
  const state = { running: false, asked: [] as unknown[], holds: ['text-embed:latest', 'local-a:14b', 'local-b'], active: [] as string[] }
  const upserts: NexusProviderConfig[] = []
  let configs: Record<string, NexusProviderConfig> = {}
  const url = 'http://localhost:11434'
  const transport = {
    request: vi.fn(async (req: { route: { action: string }; payload: { updates?: unknown } }) => {
      if (req.route.action === 'list') {
        return { ok: true, result: { providers: [{ id: 'ollama', name: 'Ollama', type: 'local', authMode: 'api_key', baseUrl: url, hasDefaultBaseUrl: true },
          ...(activeProviderId ? [{ id: activeProviderId, name: 'In use', type: 'cloud', authMode: 'api_key', isVerified: isProven }] : [])] } }
      }
      if (req.route.action === 'verify') {
        state.asked.push(req.payload.updates)
        return { ok: true, result: state.running ? { success: true, verifiedAtMs: 1, models: state.holds.map(id => ({ id })) } : { success: false, errorCode: 'discovery_no_models' } }
      }
      return { ok: true, result: {} }
    }),
    subscribeEvents: () => () => {},
  } as unknown as BrowserBridgeTransport
  const bridge = {
    request: vi.fn(async (route: { action: string }, payload: { id: string; config: NexusProviderConfig }) => {
      if (route.action === 'upsert') {
        upserts.push(payload.config)
        configs = { ...configs, [payload.id]: payload.config }
      }
      if (route.action === 'remove') configs = {}
      if (route.action === 'modelFamilies') return { ok: true, families: [] }
      if (route.action === 'setActive') state.active.push(payload.id)
      return { ok: true, configs, activeProviderId }
    }),
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge
  const ollama: BrowserLlmCatalog = { providers: [{
    id: 'ollama', label: 'Ollama', iconSvg: '', enabled: true, defaultModelId: 'local-a',
    models: [{ id: 'local-a', label: 'Local A', enabled: true }],
  }] }
  return { state, upserts, url, transport, bridge, ollama }
}

describe('ModelsSection auto-connect', () => {
  it('asks a provider on this computer as its form opens, says where none answered, and connects on Check again', async () => {
    const { state, upserts, url, transport, bridge, ollama } = makeLocalHarness()
    render(createElement(
      SettingsBridgeContext.Provider,
      { value: bridge },
      createElement(ModelsSection, { catalog: ollama, transport }),
    ))
    await addProviderFromMenu('models-provider-select-option-ollama')
    expect(await screen.findByText(new RegExp(`No model was found at ${url}`))).toBeTruthy()
    expect(state.asked).toHaveLength(1)
    expect(upserts, 'nothing is stored for a server that did not answer').toHaveLength(0)

    state.running = true
    fireEvent.click(screen.getByTestId('models-check-again'))
    await waitFor(() => expect(upserts).toHaveLength(1))
    expect(upserts[0]!.baseUrl).toBe(url)
    expect(upserts[0]!.modelEntries?.map(entry => entry.id), 'only what it holds and can chat with is offered').toEqual(['local-a:14b', 'local-b'])
    expect(upserts[0]!.defaultModel, 'and the first of them is used').toBe(entryId(upserts[0]!.modelEntries![0]!))
    await waitFor(() => expect(screen.queryByTestId('models-check-again')).toBeNull())
    // Longer than an edit waits: the stored address is no edit, and a reset is not undone.
    const settled = () => act(() => new Promise(resolve => setTimeout(resolve, 900)))
    await settled()
    expect(state.asked).toHaveLength(2)
    expect(state.active).toEqual(['ollama'])

    fireEvent.click(screen.getByRole('button', { name: 'Reset connection' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Reset connection' }))
    await screen.findByTestId('models-check-again')
    await settled()
    expect(state.asked).toHaveLength(2)
    expect(upserts).toHaveLength(1)
  })

  it('adds a provider on this computer only with a model to chat with, and keeps its models with its address', async () => {
    const inUse = catalog.providers[0]!
    const { state, upserts, transport, bridge, ollama } = makeLocalHarness(inUse.id)
    Object.assign(state, { running: true, holds: ['text-embed:latest'] })
    render(createElement(
      SettingsBridgeContext.Provider,
      { value: bridge },
      createElement(ModelsSection, { catalog: { providers: [...ollama.providers, inUse] }, transport }),
    ))
    await addProviderFromMenu('models-provider-select-option-ollama')
    await screen.findByText(/No model was found at/)
    expect(upserts).toHaveLength(0)

    state.holds = ['local-b', 'local-a:14b', 'local-a:14b']
    fireEvent.click(screen.getByTestId('models-check-again'))
    await waitFor(() => expect(upserts).toHaveLength(1))
    expect(upserts[0]!.modelEntries?.map(entry => entry.id)).toEqual(['local-b', 'local-a:14b'])
    await waitFor(() => expect(screen.queryByTestId('models-check-again')).toBeNull())
    expect(state.active, 'the key in use was never proven').toEqual(['ollama'])

    const address = screen.getByTestId('models-base-url')
    fireEvent.change(address, { target: { value: 'http://127.0.0.1:11434/' } })
    state.holds = ['local-c']
    await waitFor(() => expect(upserts).toHaveLength(2), { timeout: 3000 })
    expect(upserts[1]!.modelEntries?.map(entry => entry.id), 'the same server keeps its models').toEqual(['local-b', 'local-a:14b'])
    fireEvent.change(address, { target: { value: 'http://box:11434' } })
    const ofBox = () => upserts.filter(config => config.baseUrl === 'http://box:11434')
    await waitFor(() => expect(ofBox()).toHaveLength(1), { timeout: 3000 })
    expect(ofBox()[0]!.modelEntries?.map(entry => entry.id)).toEqual(['local-c'])
    const asked = state.asked.length
    fireEvent.change(address, { target: { value: '' } })
    await act(() => new Promise(resolve => setTimeout(resolve, 900)))
    expect(state.asked, 'a cleared address asks nobody').toHaveLength(asked)
  })

  it('leaves the default with a provider that is proven', async () => {
    const inUse = catalog.providers[0]!
    const { state, upserts, transport, bridge, ollama } = makeLocalHarness(inUse.id, true)
    state.running = true
    render(createElement(
      SettingsBridgeContext.Provider,
      { value: bridge },
      createElement(ModelsSection, { catalog: { providers: [...ollama.providers, inUse] }, transport }),
    ))
    await addProviderFromMenu('models-provider-select-option-ollama')
    await waitFor(() => expect(upserts).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('models-check-again')).toBeNull())
    expect(state.active).toEqual([])
  })

  it('shows the per-provider default base URL, has no Save button, and auto-connects on key entry', async () => {
    const { calls, upserts, connects, transport, bridge } = makeHarness()

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await addProviderFromMenu('models-provider-select-option-openai')

    // Bug 1: the Base URL placeholder is the selected provider's default,
    // surfaced once the registry round-trips (proves it is not the old
    // hard-coded Ollama URL).
    const baseUrlInput = await screen.findByPlaceholderText(OPENAI_BASE_URL)
    expect(baseUrlInput).toBeTruthy()

    // Bug 2: no explicit Save button.
    expect(screen.queryByRole('button', { name: /^save$/i })).toBeNull()

    // Typing a key auto-connects and promotes active. A provider verified in
    // the runtime is checked and stored there, in one request.
    const keyInput = await screen.findByPlaceholderText('Enter your API key')
    fireEvent.change(keyInput, { target: { value: 'sk-test' } })

    await waitFor(() => expect(calls.connect).toBeGreaterThan(0), {
      timeout: 3000,
    })
    await waitFor(() => expect(calls.setActive).toBeGreaterThan(0))
    expect(connects[0]!.apiKey).toBe('sk-test')
    expect(upserts, 'the page writes nothing itself').toEqual([])
    expect(calls.verify).toBe(0)
  })

  /**
   * A trust flip persists on its own (no verify probe, no setActive). The control is the "Official connection"
   * checkbox beside the API key, starting at the domain-derived default; both directions write an explicit marker.
   */
  it('persists a trust change immediately, in both directions', async () => {
    const { calls, upserts, transport, bridge } = makeHarness({
      openai: { hasApiKey: true, lastVerification: { providerId: 'openai', verifiedAtMs: 1 } },
    })

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await openProviderSettings('openai')

    // The toggle shows the RESOLVED value, so an unset built-in provider
    // reads as an official connection without any stored marker.
    const toggle = (await screen.findByTestId(
      'models-trust-official',
    )) as HTMLInputElement
    expect(toggle.checked).toBe(true)

    fireEvent.click(toggle)

    await waitFor(() => expect(calls.upsert).toBe(1))
    expect(upserts[0]!.id).toBe('openai')
    expect(upserts[0]!.config.trust).toBe('untrusted')
    // Trust is not a credential: no probe, and no promotion to active.
    expect(calls.verify).toBe(0)
    expect(calls.setActive).toBe(0)
    // `""` would tell the upsert adapter to CLEAR the stored key.
    expect(upserts[0]!.config.apiKey).toBeUndefined()
    await waitFor(() =>
      expect(
        (screen.getByTestId('models-trust-official') as HTMLInputElement).checked,
      ).toBe(false),
    )

    // Back on writes the explicit 'trusted' marker - the checkbox has no third
    // "unset" state to fall back to.
    fireEvent.click(screen.getByTestId('models-trust-official'))
    await waitFor(() => expect(calls.upsert).toBe(2))
    expect(upserts[1]!.config.trust).toBe('trusted')
  })

  it('a trust flip carries nothing but the marker, for the stored address alone', async () => {
    const verified = { providerId: 'openai', verifiedAtMs: 1 }
    const { calls, upserts, transport, bridge } = makeHarness({
      openai: { hasApiKey: true, lastVerification: verified },
    })
    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await openProviderSettings('openai')
    const toggle = await screen.findByTestId('models-trust-official')
    const keyInput = await screen.findByLabelText('API key')
    // A new key typed, and the box flipped before the debounce probes it.
    fireEvent.change(keyInput, { target: { value: 'sk-unverified' } })
    fireEvent.click(toggle)
    await waitFor(() => expect(calls.upsert).toBeGreaterThanOrEqual(1))
    expect(upserts[0]).toEqual({ id: 'openai', config: { trust: 'untrusted' }, patch: true, onlyAt: '' })
  })

  it('a Base URL edit on a connected provider saves through the probe although the key field is empty', async () => {
    const { connects, transport, bridge } = makeHarness({
      openai: {
        hasApiKey: true,
        baseUrl: 'https://api.openai.com/v1',
        trust: 'trusted',
        lastVerification: { providerId: 'openai', verifiedAtMs: 1 },
      },
    })
    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await openProviderSettings('openai')
    const baseUrl = await screen.findByTestId('models-base-url')
    fireEvent.change(baseUrl, { target: { value: 'https://api.openai.com/v2' } })
    await waitFor(() => expect(connects).toHaveLength(1), { timeout: 3000 })
    // No key named: the stored one is checked at the new address.
    expect(connects[0]).toEqual({ id: 'openai', baseUrl: 'https://api.openai.com/v2', trust: 'trusted' })
  })

  /**
   * A connected provider already reads "Connected" and "Saved"; once a replacement key is stored the field
   * empties, so the page says the new key landed — until the next keystroke or another provider.
   */
  it('confirms a replacement key once it is stored, and drops the note on the next edit', async () => {
    const { calls, transport, bridge } = makeHarness({
      openai: {
        hasApiKey: true,
        baseUrl: 'https://api.openai.com/v1',
        trust: 'trusted',
        lastVerification: { providerId: 'openai', verifiedAtMs: 1 },
      },
    })
    sealKeysInResponses(bridge)
    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await openProviderSettings('openai')
    const keyInput = await screen.findByTestId('models-api-key')
    const keyState = () => screen.getByTestId('models-api-key-state')
    expect(screen.queryByTestId('models-api-key-replaced')).toBeNull()
    expect(keyState().textContent).toBe('Saved')

    // The key row moves at the first keystroke, not only once the save lands.
    fireEvent.change(keyInput, { target: { value: 'sk-new' } })
    expect(screen.queryByTestId('models-api-key-replaced')).toBeNull()
    expect(keyState().textContent).toBe('Saving…')
    expect(keyState().dataset.state).toBe('saving')
    await waitFor(() => expect(calls.setActive).toBeGreaterThan(0), { timeout: 3000 })
    const notice = await screen.findByTestId('models-api-key-replaced')
    expect(notice.textContent).toBe('New key saved.')
    expect(keyState().textContent).toBe('Updated')
    expect(keyState().dataset.state).toBe('updated')
    expect(keyInput.dataset.state).toBe('updated')

    fireEvent.change(keyInput, { target: { value: 'sk-n' } })
    expect(screen.queryByTestId('models-api-key-replaced')).toBeNull()
    expect(keyState().textContent).toBe('Saving…')
    expect(keyInput.dataset.state).toBeUndefined()
  })

  it('takes a key back into the form when it was turned down, and tries that same one no more by itself', async () => {
    const { calls, upserts, transport, bridge, emitProvidersChanged } = makeHarness()
    const request = bridge.request as unknown as BridgeRequestMock
    const passThrough = request.getMockImplementation()!
    request.mockImplementation(async (route, payload) => {
      if (route.action !== 'connect') return passThrough(route, payload)
      calls.connect += 1
      return { ok: false, errorCode: 'auth_unauthorized', kept: false }
    })
    sealKeysInResponses(bridge)
    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await addProviderFromMenu(`models-provider-select-option-${catalog.providers[0]!.id}`)
    expect(screen.queryByText('No provider configured'), 'no state to tell yet').toBeNull()
    const keyInput = (await screen.findByTestId('models-api-key')) as HTMLInputElement
    vi.useFakeTimers()
    try {
      const pass = () => act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      fireEvent.change(keyInput, { target: { value: 'sk-one' } })
      await pass()
      expect(calls.connect).toBe(1)
      expect(keyInput.value, 'there to be corrected').toBe('sk-one')
      act(() => emitProvidersChanged({}))
      await pass()
      expect(calls.connect, 'another change asks nobody again').toBe(1)
      fireEvent.change(keyInput, { target: { value: 'sk-two' } })
      await pass()
      expect(calls.connect).toBe(2)
      fireEvent.change(keyInput, { target: { value: '' } })
      fireEvent.change(keyInput, { target: { value: 'sk-two' } })
      await pass()
      expect(calls.connect, 'entered anew, it is').toBe(3)
      expect(upserts).toEqual([])
      expect(keyInput.isConnected, 'the form stays open').toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends a check that nobody answers, so that the next one runs', async () => {
    const { calls, transport, bridge } = makeHarness()
    const request = bridge.request as unknown as BridgeRequestMock
    const passThrough = request.getMockImplementation()!
    request.mockImplementation((route, payload) =>
      route.action === 'connect' && calls.connect++ === 0 ? new Promise(() => {}) : passThrough(route, payload))
    sealKeysInResponses(bridge)
    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await addProviderFromMenu(`models-provider-select-option-${catalog.providers[0]!.id}`)
    const keyInput = await screen.findByTestId('models-api-key')
    vi.useFakeTimers()
    try {
      fireEvent.change(keyInput, { target: { value: 'sk-one' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      fireEvent.change(keyInput, { target: { value: 'sk-two' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
      expect(calls.setActive, 'one at a time').toBe(0)
      await act(async () => { await vi.advanceTimersByTimeAsync(RUNTIME_CHECK_ANSWER_MS) })
      expect(calls.setActive).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says nothing about a replacement key the probe rejected', async () => {
    const { calls, transport, bridge } = makeHarness({
      openai: {
        hasApiKey: true,
        baseUrl: 'https://api.openai.com/v1',
        trust: 'trusted',
        lastVerification: { providerId: 'openai', verifiedAtMs: 1 },
      },
    })
    const request = bridge.request as unknown as BridgeRequestMock
    const passThrough = request.getMockImplementation()!
    request.mockImplementation(async (route, payload) => {
      if (route.action === 'connect') {
        calls.connect += 1
        return { ok: false, errorCode: 'auth_invalid_key', kept: false }
      }
      return passThrough(route, payload)
    })
    sealKeysInResponses(bridge)
    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await openProviderSettings('openai')
    fireEvent.change(await screen.findByTestId('models-api-key'), { target: { value: 'sk-bad' } })
    await waitFor(() => expect(calls.connect).toBeGreaterThan(0), { timeout: 3000 })
    expect(calls.upsert).toBe(0)
    await waitFor(() => expect(screen.getByTestId('models-api-key-state').dataset.state).toBe('saved'))
    expect(screen.queryByTestId('models-api-key-replaced')).toBeNull()
  })

  /**
   * The base URL decides the checkbox; the user may override it; a later URL edit decides again.
   */
  it('re-derives the official-connection box from the base URL, and lets the user override until the URL changes again', async () => {
    const { transport, bridge } = makeHarness({
      openai: { hasApiKey: true, lastVerification: { providerId: 'openai', verifiedAtMs: 1 } },
    })

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await openProviderSettings('openai')

    const box = () =>
      screen.getByTestId('models-trust-official') as HTMLInputElement
    await screen.findByTestId('models-trust-official')
    expect(box().checked).toBe(true)

    // Off-domain URL -> derived untrusted, with no click on the box at all.
    const baseUrl = screen.getByTestId('models-base-url')
    fireEvent.change(baseUrl, { target: { value: 'https://relay.example.test/v1' } })
    await waitFor(() => expect(box().checked).toBe(false))

    // The user says otherwise, and their answer stands.
    fireEvent.click(box())
    await waitFor(() => expect(box().checked).toBe(true))

    // …until the URL changes again, when the domain decides afresh.
    fireEvent.change(baseUrl, { target: { value: 'https://other-relay.test/v1' } })
    await waitFor(() => expect(box().checked).toBe(false))

    // And back onto the vendor's own domain re-ticks it.
    fireEvent.change(baseUrl, { target: { value: 'https://api.openai.com/v1' } })
    await waitFor(() => expect(box().checked).toBe(true))
  })

  /** A marker speaks for one address, so it reaches disk with that address and never before. */
  describe('the marker of an address that is not saved yet', () => {
    const ID = catalog.providers[0]!.id
    const RELAY = 'https://relay.example.test/v1'
    const open = async (stored: NexusProviderConfig, refuse = false) => {
      const harness = makeHarness({ openai: { hasApiKey: true, lastVerification: { providerId: 'openai', verifiedAtMs: 1 }, ...stored } })
      const request = harness.bridge.request as unknown as BridgeRequestMock
      const passThrough = request.getMockImplementation()!
      request.mockImplementation(async (route, payload) => {
        if (!refuse || route.action !== 'connect') return passThrough(route, payload)
        harness.connects.push(payload as never)
        return { ok: false, errorCode: 'network_timeout', kept: false }
      })
      render(
        createElement(
          SettingsBridgeContext.Provider,
          { value: harness.bridge },
          createElement(ModelsSection, { catalog, transport: harness.transport }),
        ),
      )
      await openProviderSettings('openai')
      await screen.findByTestId('models-base-url')
      return {
        ...harness,
        address: screen.getByTestId('models-base-url') as HTMLInputElement,
        key: screen.getByTestId('models-api-key') as HTMLInputElement,
        box: () => screen.getByTestId('models-trust-official') as HTMLInputElement,
      }
    }
    const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })

    it.each([[OPENAI_BASE_URL, RELAY, false], [RELAY, OPENAI_BASE_URL, true]])('goes from %s to %s with it', async (from, to, isOfficial) => {
      const { address, box, connects, upserts } = await open({ baseUrl: from })
      expect(box().checked).toBe(!isOfficial)
      type(address, to)
      expect(box().checked, 'the box follows the typed address').toBe(isOfficial)
      await waitFor(() => expect(connects).toHaveLength(1), { timeout: 3000 })
      expect(connects[0]).toEqual({ id: 'openai', baseUrl: to, trust: isOfficial ? 'trusted' : 'untrusted' })
      expect(upserts).toEqual([])
    })

    it('waits for the address when the box is ticked beside it, and goes with it', async () => {
      const { address, box, connects, upserts } = await open({ baseUrl: OPENAI_BASE_URL })
      type(address, RELAY)
      fireEvent.click(box())
      expect(box().checked).toBe(true)
      await waitFor(() => expect(connects).toHaveLength(1), { timeout: 3000 })
      expect(connects[0]).toMatchObject({ baseUrl: RELAY, trust: 'trusted' })
      expect(upserts, 'never the stored address').toEqual([])
    })

    it('is worked out from the address last typed, also after the key', async () => {
      const { address, key, connects } = await open({ baseUrl: OPENAI_BASE_URL, trust: 'trusted' })
      type(key, 'sk-new')
      type(address, RELAY)
      await waitFor(() => expect(connects).toHaveLength(1), { timeout: 3000 })
      expect(connects[0]).toEqual({ id: 'openai', apiKey: 'sk-new', baseUrl: RELAY, trust: 'untrusted' })
    })

    it('is the one of the box when that changed during the check', async () => {
      const { address, box, bridge, connects, upserts } = await open({ baseUrl: OPENAI_BASE_URL })
      const request = bridge.request as unknown as BridgeRequestMock
      const passThrough = request.getMockImplementation()!
      let release = () => {}
      request.mockImplementation(async (route, payload) => {
        if (route.action === 'connect') await new Promise<void>(resolve => { release = resolve })
        return passThrough(route, payload)
      })
      type(address, RELAY)
      await waitFor(() => expect(request.mock.calls.some(([route]) => route.action === 'connect')).toBe(true), { timeout: 3000 })
      fireEvent.click(box())
      await act(async () => release())
      await waitFor(() => expect(upserts).toEqual([{ id: ID, config: { trust: 'trusted' }, patch: true, onlyAt: RELAY }]))
      expect(connects[0]!.trust).toBe('untrusted')
      expect(box().checked).toBe(true)
    })

    it('is kept for the provider also when a check ends unanswered and its connection is stored late', async () => {
      const { address, box, bridge, upserts } = await open({ baseUrl: OPENAI_BASE_URL })
      const request = bridge.request as unknown as BridgeRequestMock
      const passThrough = request.getMockImplementation()!
      let giveUp: (() => void) | undefined
      let asked: Parameters<typeof passThrough> | undefined
      request.mockImplementation(async (route, payload) => {
        if (route.action !== 'connect') return passThrough(route, payload)
        asked = [route, payload]
        await new Promise<void>(resolve => { giveUp = resolve })
        return { ok: false, errorCode: 'network_timeout', kept: false }
      })
      type(address, RELAY)
      await waitFor(() => expect(giveUp).toBeDefined(), { timeout: 3000 })
      fireEvent.click(box())
      await act(async () => giveUp!())
      await act(async () => { await passThrough(...asked!) })
      await waitFor(() => expect(upserts).toEqual([{ id: ID, config: { trust: 'trusted' }, patch: true, onlyAt: RELAY }]))
    })

    it('is kept while the form is left and opened again during the check', async () => {
      const { address, box, bridge, upserts } = await open({ baseUrl: OPENAI_BASE_URL })
      const request = bridge.request as unknown as BridgeRequestMock
      const passThrough = request.getMockImplementation()!
      let release: (() => void) | undefined
      request.mockImplementation(async (route, payload) => {
        if (route.action === 'connect') await new Promise<void>(resolve => { release = resolve })
        return passThrough(route, payload)
      })
      type(address, RELAY)
      await waitFor(() => expect(release).toBeDefined(), { timeout: 3000 })
      fireEvent.click(box())
      fireEvent.click(screen.getByText('Providers'))
      await openProviderSettings(ID)
      await act(async () => release!())
      await waitFor(() => expect(upserts).toEqual([{ id: ID, config: { trust: 'trusted' }, patch: true, onlyAt: RELAY }]))
    })

    it('is kept for the address being checked while another is typed', async () => {
      const { address, box, bridge, upserts } = await open({ baseUrl: OPENAI_BASE_URL })
      const request = bridge.request as unknown as BridgeRequestMock
      const passThrough = request.getMockImplementation()!
      let release: (() => void) | undefined
      request.mockImplementation(async (route, payload) => {
        if (route.action === 'connect' && !release) await new Promise<void>(resolve => { release = resolve })
        return passThrough(route, payload)
      })
      type(address, RELAY)
      await waitFor(() => expect(release).toBeDefined(), { timeout: 3000 })
      fireEvent.click(box())
      type(address, OPENAI_BASE_URL)
      fireEvent.click(box())
      type(address, `${RELAY}/other`)
      await act(async () => release!())
      await waitFor(() => expect(upserts).toContainEqual({ id: ID, config: { trust: 'trusted' }, patch: true, onlyAt: RELAY }))
    })

    it('is written as soon as its address is stored, before the check has answered', async () => {
      const { address, box, bridge, upserts } = await open({ baseUrl: OPENAI_BASE_URL })
      const request = bridge.request as unknown as BridgeRequestMock
      const passThrough = request.getMockImplementation()!
      let isAsked = false
      let store: (() => void) | undefined
      request.mockImplementation(async (route, payload) => {
        if (route.action !== 'connect') return passThrough(route, payload)
        isAsked = true
        await new Promise<void>(resolve => { store = resolve })
        await passThrough(route, payload)
        return new Promise(() => {})
      })
      type(address, RELAY)
      await waitFor(() => expect(isAsked).toBe(true), { timeout: 3000 })
      fireEvent.click(box())
      await act(async () => store!())
      await waitFor(() => expect(upserts).toEqual([{ id: ID, config: { trust: 'trusted' }, patch: true, onlyAt: RELAY }]))
      await waitFor(() => expect(box().checked).toBe(true))
    })

    it('is the one written by itself once the address is stored, while the check is still answering', async () => {
      const { address, box, bridge, upserts } = await open({ baseUrl: OPENAI_BASE_URL })
      const request = bridge.request as unknown as BridgeRequestMock
      const passThrough = request.getMockImplementation()!
      let release: (() => void) | undefined
      request.mockImplementation(async (route, payload) => {
        const answer = await passThrough(route, payload)
        if (route.action === 'connect') await new Promise<void>(resolve => { release = resolve })
        return answer
      })
      type(address, RELAY)
      await waitFor(() => expect(release).toBeDefined(), { timeout: 3000 })
      expect(box().checked).toBe(false)
      fireEvent.click(box())
      const written = [{ id: ID, config: { trust: 'trusted' }, patch: true, onlyAt: RELAY }]
      await waitFor(() => expect(upserts).toEqual(written))
      await act(async () => release!())
      await act(() => new Promise(resolve => setTimeout(resolve, 100)))
      expect(upserts).toEqual(written)
      expect(box().checked).toBe(true)
    })

    it('is not that of the address before, on the way there and back', async () => {
      const { address, box, connects, upserts } = await open({ baseUrl: RELAY, trust: 'untrusted' })
      for (const [count, to] of [OPENAI_BASE_URL, RELAY].entries()) {
        type(address, to)
        await waitFor(() => expect(connects).toHaveLength(count + 1), { timeout: 3000 })
        await act(() => new Promise(resolve => setTimeout(resolve, 100)))
      }
      expect(connects.map(connect => connect.trust)).toEqual(['trusted', 'untrusted'])
      expect(upserts, 'nobody ticked the box').toEqual([])
      expect(box().checked).toBe(false)
    })

    it('has its own write beside a new key alone, which does not carry it', async () => {
      const { box, key, connects, upserts } = await open({ baseUrl: OPENAI_BASE_URL, trust: 'trusted' })
      fireEvent.click(box())
      await waitFor(() => expect(upserts).toHaveLength(1))
      // The reload that follows the write is in.
      await act(() => new Promise(resolve => setTimeout(resolve, 100)))
      type(key, 'sk-new')
      await waitFor(() => expect(connects).toHaveLength(1), { timeout: 3000 })
      expect(connects[0]).toEqual({ id: ID, apiKey: 'sk-new', baseUrl: OPENAI_BASE_URL })
      expect(upserts).toEqual([{ id: ID, config: { trust: 'untrusted' }, patch: true, onlyAt: OPENAI_BASE_URL }])
    })

    it('is written also beside a stored address with a space at its end', async () => {
      const { box, upserts } = await open({ baseUrl: `${RELAY} `, trust: 'trusted' })
      fireEvent.click(box())
      await waitFor(() => expect(upserts).toEqual([{ id: ID, config: { trust: 'untrusted' }, patch: true, onlyAt: `${RELAY} ` }]))
    })

    it('is the stored one again when the stored address is', async () => {
      const { address, box } = await open({ baseUrl: OPENAI_BASE_URL, trust: 'untrusted' })
      type(address, RELAY)
      type(address, OPENAI_BASE_URL)
      expect(box().checked).toBe(false)
    })

    it.each(['', ' '])('never leaves the stored key with an address typed for another, the field at "%s"', async emptied => {
      const { address, key, box, connects } = await open({ baseUrl: OPENAI_BASE_URL }, true)
      type(address, RELAY)
      type(key, 'sk-theirs')
      await waitFor(() => expect(connects).toHaveLength(1), { timeout: 3000 })
      await screen.findAllByText('Failed')
      expect(address.value, 'a key still typed keeps its address').toBe(RELAY)
      type(key, emptied)
      await act(() => new Promise(resolve => setTimeout(resolve, 1500)))
      expect(connects, 'the stored key is not tried there').toHaveLength(1)
      expect([address.value, box().checked]).toEqual([RELAY, false])
      type(key, 'sk-theirs-again')
      await waitFor(() => expect(connects).toHaveLength(2), { timeout: 3000 })
      expect(connects[1]).toMatchObject({ apiKey: 'sk-theirs-again', baseUrl: RELAY, trust: 'untrusted' })
    })

    it.each(['fails', 'finds another address'])('goes back in the box when its write %s', async how => {
      const { bridge, box } = await open({ baseUrl: OPENAI_BASE_URL })
      const request = bridge.request as unknown as BridgeRequestMock
      const passThrough = request.getMockImplementation()!
      request.mockImplementation(async (route, payload) => {
        if (route.action !== 'upsert') return passThrough(route, payload)
        if (how === 'fails') throw new Error('held by another program')
        return { ok: true, configs: {}, skipped: true }
      })
      fireEvent.click(box())
      expect(box().checked).toBe(false)
      await waitFor(() => expect(box().checked).toBe(true))
    })
  })

  /**
   * A reset drops the user's trust choice, including the enforced-trust pin: the reconnected config carries no
   * marker and resolves to the domain-derived default.
   */
  it('drops the enforced trust on a reset, so the reconnected config derives afresh', async () => {
    const stored: NexusProviderConfig = {
      hasApiKey: true,
      baseUrl: OPENAI_BASE_URL,
      lastVerification: { providerId: 'openai', verifiedAtMs: 1 },
    }
    const { calls, upserts, connects, transport, bridge, emitProvidersChanged } =
      makeHarness({ openai: stored })

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await openProviderSettings('openai')

    // 1. The user unticks the box: 'untrusted' reaches disk, and the page
    //    starts enforcing it.
    fireEvent.click(await screen.findByTestId('models-trust-official'))
    await waitFor(() => expect(calls.upsert).toBe(1))
    expect(upserts[0]!.config.trust).toBe('untrusted')

    // 2. Reset connection — the config is removed from disk.
    fireEvent.click(screen.getByRole('button', { name: 'Reset connection' }))
    const confirms = await screen.findAllByRole('button', {
      name: 'Reset connection',
    })
    fireEvent.click(confirms[confirms.length - 1]!)
    await waitFor(() => expect(calls.remove).toBe(1))

    // 3. The provider is set up again. A plain reconnect stores the key and
    //    nothing else — no trust marker, and no base URL override.
    const reconnected: NexusProviderConfig = {
      hasApiKey: true,
      lastVerification: { providerId: 'openai', verifiedAtMs: 2 },
    }
    await act(async () => {
      emitProvidersChanged({ openai: reconnected })
    })

    // The box shows the derived default for a vendor endpoint — trusted — not
    // the choice the reset dropped.
    await waitFor(() =>
      expect(
        (screen.getByTestId('models-trust-official') as HTMLInputElement).checked,
      ).toBe(true),
    )

    // …and the URL derivation compares against that same answer, so pointing
    // the provider at a relay still flips it.
    fireEvent.change(screen.getByTestId('models-base-url'), {
      target: { value: 'https://relay.example.test/v1' },
    })
    await waitFor(() => expect(connects).toHaveLength(1), { timeout: 3000 })
    expect(connects[0]!.trust).toBe('untrusted')
  })

  /**
   * The same clobber, reached the other way: the user ticks the checkbox while
   * the base URL is half-typed. The trust write reloads the provider list, and
   * before the reseed guard that reload threw the edit away.
   */
  it('keeps an in-progress base URL when the checkbox is ticked mid-edit', async () => {
    const { transport, bridge } = makeHarness({
      openai: {
        hasApiKey: true,
        baseUrl: 'https://api.openai.com/v1',
        lastVerification: { providerId: 'openai', verifiedAtMs: 1 },
      },
    })

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await openProviderSettings('openai')

    const baseUrl = (await screen.findByTestId(
      'models-base-url',
    )) as HTMLInputElement
    fireEvent.change(baseUrl, { target: { value: 'https://gw.example.test/v' } })
    fireEvent.click(screen.getByTestId('models-trust-official'))

    await waitFor(() =>
      expect(
        (screen.getByTestId('models-trust-official') as HTMLInputElement).checked,
      ).toBe(true),
    )
    expect(
      (screen.getByTestId('models-base-url') as HTMLInputElement).value,
    ).toBe('https://gw.example.test/v')
  })

  /**
   * "Remove saved key" is gone: it did a subset of what "Reset connection"
   * does, and two controls for one intent is how a user ends up with a
   * half-cleared provider (key gone, base URL still pointing at a relay).
   */
  it('holds the background updater’s reload while a built-in form is dirty, and not on the home list', async () => {
    const { transport, bridge } = makeHarness()
    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await screen.findByTestId('models-add-provider')
    expect(hasUnsavedEdits()).toBe(false)
    await addProviderFromMenu('models-provider-select-option-openai')
    const baseUrl = await screen.findByPlaceholderText(OPENAI_BASE_URL)
    expect(hasUnsavedEdits()).toBe(false)

    fireEvent.change(baseUrl, { target: { value: 'https://relay.example/v1' } })
    expect(hasUnsavedEdits()).toBe(true)
    fireEvent.change(baseUrl, { target: { value: '' } })
    expect(hasUnsavedEdits()).toBe(false)
  })

  it('offers no separate remove-saved-key button', async () => {
    const { transport, bridge } = makeHarness({
      openai: { hasApiKey: true, lastVerification: { providerId: 'openai', verifiedAtMs: 1 } },
    })

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport }),
      ),
    )
    await openProviderSettings('openai')

    await screen.findByTestId('models-api-key')
    expect(screen.queryByTestId('models-remove-api-key')).toBeNull()
  })

  // Regression: OAuth sign-in (e.g. ChatGPT Pro) connects on the C++ broker
  // and never round-trips through the worker `providers.*` capability, so it
  // never broadcasts `providers.changed`. Without an explicit
  // `onProviderConnected` signal the shell's model catalog stays stale and the
  // quick model picker misses the just-connected provider until an unrelated
  // focus/visibility refresh — the reported bug. This proves the OAuth success
  // path notifies the shell so it can refresh the catalog immediately.
  it('notifies onProviderConnected when an OAuth provider finishes signing in', async () => {
    const { transport, bridge } = makeOAuthHarness()
    const onProviderConnected = vi.fn()

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, {
          catalog: oauthCatalog,
          transport,
          onProviderConnected,
        }),
      ),
    )
    await addProviderFromMenu('models-provider-select-option-chatgpt-pro')

    // Registry round-trip reveals authMode:'oauth' → the sign-in button.
    const signInButton = await screen.findByRole('button', {
      name: /sign in/i,
    })

    // Drive the device-code poll: NOT connected on the first poll (t≈2s),
    // connected on the second (t≈4s), so advance past both.
    vi.useFakeTimers()
    try {
      fireEvent.click(signInButton)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
    } finally {
      vi.useRealTimers()
    }

    expect(onProviderConnected).toHaveBeenCalledTimes(1)
    // The sign-in window closed itself; the page says what happened.
    expect(screen.getByTestId('custom-provider-added-notice').textContent).toBe(`Signed in to ${oauthCatalog.providers[0]!.label}`)
  })

  it('says where a sign-in goes on while it waits, and after Cancel still shows one finished in its window', async () => {
    const { transport, bridge } = makeOAuthHarness()
    const onProviderConnected = vi.fn()
    render(createElement(
      SettingsBridgeContext.Provider,
      { value: bridge },
      createElement(ModelsSection, { catalog: oauthCatalog, transport, onProviderConnected }),
    ))
    await addProviderFromMenu(`models-provider-select-option-${oauthCatalog.providers[0]!.id}`)
    const start = await screen.findByTestId('models-sign-in')
    vi.useFakeTimers()
    try {
      fireEvent.click(start)
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      expect(document.body.textContent).toContain('in the window that opened')
      expect(document.body.textContent).toContain('ABCD-1234')
      fireEvent.click(screen.getByTestId('models-sign-in-cancel'))
      expect((screen.getByTestId('models-sign-in') as HTMLButtonElement).disabled).toBe(false)
      expect(document.body.textContent).not.toContain('ABCD-1234')
      expect(onProviderConnected).not.toHaveBeenCalled()
      await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    } finally {
      vi.useRealTimers()
    }
    expect(onProviderConnected).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('models-sign-in'), 'the page shows it as connected').toBeNull()
    expect(screen.queryByTestId('custom-provider-added-notice'), 'nobody waits for it any more').toBeNull()
  })

  it('follows the last of two sign-ins to one provider alone', async () => {
    const { transport, bridge } = makeOAuthHarness()
    const onProviderConnected = vi.fn()
    render(createElement(
      SettingsBridgeContext.Provider,
      { value: bridge },
      createElement(ModelsSection, { catalog: oauthCatalog, transport, onProviderConnected }),
    ))
    await addProviderFromMenu(`models-provider-select-option-${oauthCatalog.providers[0]!.id}`)
    const start = await screen.findByTestId('models-sign-in')
    const polls = () => vi.mocked(transport.request).mock.calls.filter(([sent]) => (sent.route.action as string) === 'oauthStatus').length
    vi.useFakeTimers()
    try {
      fireEvent.click(start)
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      fireEvent.click(screen.getByTestId('models-sign-in-cancel'))
      fireEvent.click(screen.getByTestId('models-sign-in'))
      await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
      expect(polls()).toBe(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    } finally {
      vi.useRealTimers()
    }
    expect(onProviderConnected).toHaveBeenCalledTimes(1)
    expect(screen.getAllByTestId('custom-provider-added-notice')).toHaveLength(1)
  })

  it('goes on following a sign-in when a second one could not be started', async () => {
    const { transport, bridge } = makeOAuthHarness()
    const request = transport.request as unknown as Mock<(sent: { route: { action: string } }) => Promise<any>>
    const passThrough = request.getMockImplementation()!
    let begun = 0
    request.mockImplementation(async sent =>
      sent.route.action === 'beginOAuth' && ++begun > 1 ? { ok: false, error: { code: 'LLM_ERROR', message: 'no' } } : passThrough(sent))
    const onProviderConnected = vi.fn()
    render(createElement(
      SettingsBridgeContext.Provider,
      { value: bridge },
      createElement(ModelsSection, { catalog: oauthCatalog, transport, onProviderConnected }),
    ))
    await addProviderFromMenu(`models-provider-select-option-${oauthCatalog.providers[0]!.id}`)
    const start = await screen.findByTestId('models-sign-in')
    vi.useFakeTimers()
    try {
      fireEvent.click(start)
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      fireEvent.click(screen.getByTestId('models-sign-in-cancel'))
      fireEvent.click(screen.getByTestId('models-sign-in'))
      await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    } finally {
      vi.useRealTimers()
    }
    expect(onProviderConnected).toHaveBeenCalledTimes(1)
  })

  it('counts a sign-in that is finished after the page was left', async () => {
    const { transport, bridge } = makeOAuthHarness()
    const { unmount } = render(createElement(
      SettingsBridgeContext.Provider,
      { value: bridge },
      createElement(ModelsSection, { catalog: oauthCatalog, transport }),
    ))
    const id = oauthCatalog.providers[0]!.id
    await addProviderFromMenu(`models-provider-select-option-${id}`)
    const start = await screen.findByTestId('models-sign-in')
    vi.useFakeTimers()
    try {
      fireEvent.click(start)
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      unmount()
      expect(connectModelState().unproven).toEqual([id])
      await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    } finally {
      vi.useRealTimers()
    }
    expect(connectModelState().unproven).toEqual([])
  })

  it('waits ten minutes for a sign-in, then says that nobody finished it', async () => {
    const { transport, bridge } = makeOAuthHarness({ isFinished: false })
    render(createElement(
      SettingsBridgeContext.Provider,
      { value: bridge },
      createElement(ModelsSection, { catalog: oauthCatalog, transport }),
    ))
    await addProviderFromMenu(`models-provider-select-option-${oauthCatalog.providers[0]!.id}`)
    const start = await screen.findByTestId('models-sign-in')
    vi.useFakeTimers()
    try {
      fireEvent.click(start)
      await act(async () => { await vi.advanceTimersByTimeAsync(9 * 60_000) })
      expect(screen.queryByTestId('models-sign-in-cancel'), 'still waiting').not.toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(2 * 60_000) })
    } finally {
      vi.useRealTimers()
    }
    expect(screen.queryByTestId('models-sign-in-cancel')).toBeNull()
    expect(screen.getByText('Connection failed')).toBeTruthy()
  })

  it('says so when a sign-in cannot be started', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { transport, bridge } = makeOAuthHarness({ starts: false })
    render(createElement(
      SettingsBridgeContext.Provider,
      { value: bridge },
      createElement(ModelsSection, { catalog: oauthCatalog, transport }),
    ))
    await addProviderFromMenu(`models-provider-select-option-${oauthCatalog.providers[0]!.id}`)
    fireEvent.click(await screen.findByTestId('models-sign-in'))
    expect(await screen.findByText(/sign-in could not be started/)).toBeTruthy()
    expect((screen.getByTestId('models-sign-in') as HTMLButtonElement).disabled).toBe(false)
  })
})

/**
 * Harness for a USER-CREATED custom provider. `providers.list` returns one
 * configured custom provider and points `activeProviderId` at it, so the page
 * opens straight into the custom editor — driving the portaled radix dropdown
 * isn't reliable in happy-dom, so the "+ Custom provider" entry point and
 * the dropdown grouping are covered by e2e instead.
 */
const CUSTOM_ID = 'custom-abc-provider'

function makeCustomProviderHarness(opts: { redactedKey?: boolean } = {}) {
  const calls = { verify: 0, upsert: 0, remove: 0 }
  const verifiedProviderIds: string[] = []
  const verifyUpdates: Array<Record<string, unknown>> = []
  const verifyKeyProviderIds: Array<string | undefined> = []
  const upserts: Array<{ id: string; config: NexusProviderConfig }> = []
  let configs: Record<string, NexusProviderConfig> = {
    [CUSTOM_ID]: {
      isCustomProvider: true,
      displayName: 'ABC Provider',
      providerIcon: 'generic',
      apiCompatibility: 'openai',
      baseUrl: 'https://api.abc.example/v1',
      // `redactedKey`: the view the WebUI really gets — the worker swaps a
      // stored key for `hasApiKey` (providersBridgeAdapter), so the draft
      // never carries it.
      ...(opts.redactedKey ? { hasApiKey: true } : { apiKey: 'sk-abc' }),
      defaultModel: 'abc-coder-v2',
      customModels: [
        {
          modelId: 'abc-coder-v2',
          displayName: 'ABC Coder',
          contextWindow: 262144,
          maxOutputTokens: 65536,
          capabilities: { toolCalling: true },
        },
      ],
    },
  }
  let activeProviderId: string | undefined = CUSTOM_ID

  const transport = {
    request: vi.fn(
      async (req: {
        route: { action: string }
        payload: {
          providerId?: string
          updates?: Record<string, unknown>
          keyProviderId?: string
        }
      }) => {
        switch (req.route.action) {
          case 'list':
            return {
              ok: true,
              result: {
                providers: [
                  {
                    id: 'openai',
                    name: 'OpenAI',
                    type: 'cloud',
                    authMode: 'apiKey',
                    baseUrl: OPENAI_BASE_URL,
                    hasDefaultBaseUrl: true,
                  },
                ],
              },
            }
          case 'verify':
            calls.verify += 1
            verifiedProviderIds.push(req.payload.providerId!)
            verifyUpdates.push(req.payload.updates ?? {})
            verifyKeyProviderIds.push(req.payload.keyProviderId)
            return {
              ok: true,
              result: {
                success: true,
                verifiedAtMs: 99,
                modelCount: 8,
                models: [{ id: 'abc-coder-v2' }, { id: 'abc-fast' }],
              },
            }
          default:
            return { ok: true, result: {} }
        }
      },
    ),
    subscribeEvents: () => () => {},
  } as unknown as BrowserBridgeTransport

  const bridge = {
    request: vi.fn(
      async (
        route: { action: string },
        payload: { id?: string; config?: NexusProviderConfig; patch?: boolean; onlyAt?: string },
      ) => {
        switch (route.action) {
          case 'list':
            return { configs, activeProviderId }
          case 'upsert':
            calls.upsert += 1
            upserts.push({ id: payload.id!, config: payload.config! })
            configs = { ...configs, [payload.id!]: payload.config! }
            return { ok: true, configs, activeProviderId }
          case 'remove': {
            calls.remove += 1
            const next = { ...configs }
            delete next[payload.id!]
            configs = next
            activeProviderId = undefined
            return { ok: true, configs, activeProviderId }
          }
          case 'setActive':
            activeProviderId = payload.id
            return { ok: true, configs, activeProviderId }
          default:
            return {}
        }
      },
    ),
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge

  return {
    calls,
    upserts,
    verifiedProviderIds,
    verifyUpdates,
    verifyKeyProviderIds,
    transport,
    bridge,
  }
}

/** Host catalog WITHOUT the custom provider — the shell splices it in via
 *  `BrowserHostBridge.getModelCatalog`, which the settings page never calls. */
const builtInOnlyCatalog: BrowserLlmCatalog = {
  providers: [
    {
      id: 'openai',
      label: 'OpenAI',
      iconSvg: '',
      enabled: true,
      defaultModelId: 'gpt-x',
      models: [{ id: 'gpt-x', label: 'GPT X', enabled: true }],
    },
    // The backend execution slot. It must NOT appear as a selectable
    // "Custom endpoint" provider any more — the custom-provider flow replaced
    // it.
    {
      id: 'custom-openai',
      label: 'Custom (OpenAI-compatible)',
      iconSvg: '',
      enabled: false,
      models: [],
    },
  ],
}

describe('ModelsSection custom provider', () => {
  it('opens a configured custom provider in the custom editor, not the built-in form', async () => {
    const { calls, transport, bridge } = makeCustomProviderHarness()

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog: builtInOnlyCatalog, transport }),
      ),
    )
    await openProviderSettings(CUSTOM_ID)

    const nameInput = (await screen.findByTestId(
      'custom-provider-name',
    )) as HTMLInputElement
    expect(nameInput.value).toBe('ABC Provider')
    expect(
      (screen.getByTestId('custom-provider-base-url') as HTMLInputElement).value,
    ).toBe('https://api.abc.example/v1')
    // The configured model renders as a row with its limits summarised.
    expect(screen.getByTestId('custom-model-row-abc-coder-v2')).toBeTruthy()
    expect(screen.getByText(/256K context/)).toBeTruthy()
    // Custom providers are deletable, never "reset".
    expect(screen.getByTestId('custom-provider-delete')).toBeTruthy()
    // The built-in editor's fields are absent…
    expect(screen.queryByTestId('models-base-url')).toBeNull()
    // Auto-discovery fires when the editor opens on a valid base URL (the
    // auto-discover effect in ModelsSection.tsx) — and not before: the home
    // list selects nothing — so the harness sees one verify call. Custom providers still save EXPLICITLY (no
    // auto-connect debounce), so upsert remains 0.
    expect(calls.verify).toBe(1)
    expect(calls.upsert).toBe(0)
  })

  it('lays the two API-compatibility radios out on one row', async () => {
    // RadioGroup's base class is `grid`. tailwind-merge only drops a class from
    // the SAME group, so `flex-row` (flex-direction) never displaced `grid`
    // (display) — the two options rendered stacked, one per line. The override
    // has to say `flex` explicitly.
    const { transport, bridge } = makeCustomProviderHarness()

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog: builtInOnlyCatalog, transport }),
      ),
    )
    await openProviderSettings(CUSTOM_ID)

    const group = (await screen.findByTestId('custom-compat-openai')).closest(
      '[data-slot="radio-group"]',
    ) as HTMLElement | null
    expect(group).not.toBeNull()
    expect(group!.querySelector('[data-testid="custom-compat-anthropic"]')).not.toBeNull()
    const classes = group!.className.split(/\s+/)
    expect(classes).toContain('flex')
    expect(classes).toContain('flex-row')
    expect(classes).not.toContain('grid')
  })

  it('saves explicitly, persisting the custom marker and model list', async () => {
    const { calls, upserts, transport, bridge } = makeCustomProviderHarness()

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog: builtInOnlyCatalog, transport }),
      ),
    )
    await openProviderSettings(CUSTOM_ID)

    const submit = (await screen.findByTestId(
      'custom-provider-submit',
    )) as HTMLButtonElement
    // Nothing changed yet → Save changes is inert.
    expect(submit.disabled).toBe(true)

    fireEvent.change(screen.getByTestId('custom-provider-base-url'), {
      target: { value: 'https://api.abc.example/v2/' },
    })
    await waitFor(() => expect(submit.disabled).toBe(false))
    // Still no write until the user asks for one — no debounce auto-save.
    expect(calls.upsert).toBe(0)

    fireEvent.click(submit)
    await waitFor(() => expect(calls.upsert).toBe(1))
    expect(upserts[0].id).toBe(CUSTOM_ID)
    expect(upserts[0].config).toMatchObject({
      isCustomProvider: true,
      displayName: 'ABC Provider',
      apiCompatibility: 'openai',
      // Trailing slash normalised away.
      baseUrl: 'https://api.abc.example/v2',
      defaultModel: 'abc-coder-v2',
      enabledModels: ['abc-coder-v2'],
    })
    expect(upserts[0].config.customModels).toHaveLength(1)
  })

  it('starts a pre-filled OpenCode Zen draft from the dropdown and saves it with the typed key', async () => {
    zenSwitch.enabled = true
    const { upserts, verifyUpdates, transport, bridge } =
      makeCustomProviderHarness()

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog: builtInOnlyCatalog, transport }),
      ),
    )
    await addProviderFromMenu('models-add-opencode-zen')


    const nameInput = (await screen.findByTestId(
      'custom-provider-name',
    )) as HTMLInputElement
    await waitFor(() => expect(nameInput.value).toBe('OpenCode Zen'))
    expect(
      (screen.getByTestId('custom-provider-base-url') as HTMLInputElement).value,
    ).toBe('https://opencode.ai/zen/v1')
    expect(screen.getByTestId('custom-model-row-big-pickle')).toBeTruthy()
    expect(screen.getByTestId('custom-provider-opencode-zen-hint')).toBeTruthy()
    // The keyless draft's discovery probe goes out as OpenCode would: the
    // anonymous key and OpenCode's User-Agent, not the slot's stored one.
    await waitFor(() =>
      expect(verifyUpdates).toContainEqual({
        api_key: 'public',
        base_url: 'https://opencode.ai/zen/v1',
        user_agent: OPENCODE_ZEN_USER_AGENT,
      }),
    )

    fireEvent.change(screen.getByTestId('custom-provider-api-key'), {
      target: { value: 'zen-key' },
    })
    const submit = screen.getByTestId(
      'custom-provider-submit',
    ) as HTMLButtonElement
    await waitFor(() => expect(submit.disabled).toBe(false))
    fireEvent.click(submit)

    await waitFor(() => expect(upserts).toHaveLength(1))
    expect(upserts[0].id).not.toBe(CUSTOM_ID)
    expect(upserts[0].config).toMatchObject({
      isCustomProvider: true,
      displayName: 'OpenCode Zen',
      apiCompatibility: 'openai',
      baseUrl: 'https://opencode.ai/zen/v1',
      apiKey: 'zen-key',
      defaultModel: 'big-pickle',
      trust: 'untrusted',
    })
  })

  it('tests the connection through the dialect backend slot, never the custom id', async () => {
    const { calls, verifiedProviderIds, verifyUpdates, transport, bridge } =
      makeCustomProviderHarness()

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog: builtInOnlyCatalog, transport }),
      ),
    )
    await openProviderSettings(CUSTOM_ID)

    fireEvent.click(await screen.findByTestId('custom-provider-test'))

    await waitFor(() => expect(calls.verify).toBe(2))
    // The auto-discover effect already called verify once on mount; the "Test
    // connection" button triggers a second one. `custom-abc-provider` is not
    // constructible by the C++ provider factory; probing it directly would
    // always fail, so both calls go to the backend slot.
    expect(verifiedProviderIds).toEqual(['custom-openai', 'custom-openai'])
    // A non-Zen endpoint probes with the host default User-Agent, sent as ''
    // so the slot's stored one (another provider's) is not reused.
    for (const updates of verifyUpdates) {
      expect(updates.user_agent).toBe('')
    }
    await waitFor(() =>
      expect(
        screen.getByTestId('custom-provider-test-status').textContent,
      ).toMatch(/Connection successful/),
    )
  })

  it('probes a saved provider with its STORED key by naming the record', async () => {
    // The WebUI holds only `hasApiKey` for a saved record, and the probe is
    // addressed to the shared backend slot — whose stored key is not this
    // provider's. Before the fix the probe went out with api_key '' and no
    // record id, so the host could never find the right key.
    const { calls, verifiedProviderIds, verifyUpdates, verifyKeyProviderIds, transport, bridge } =
      makeCustomProviderHarness({ redactedKey: true })

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog: builtInOnlyCatalog, transport }),
      ),
    )
    await openProviderSettings(CUSTOM_ID)
    fireEvent.click(await screen.findByTestId('custom-provider-test'))

    // Both the auto-discover probe and "Test connection".
    await waitFor(() => expect(calls.verify).toBe(2))
    expect(verifiedProviderIds).toEqual(['custom-openai', 'custom-openai'])
    expect(verifyKeyProviderIds).toEqual([CUSTOM_ID, CUSTOM_ID])
    for (const updates of verifyUpdates) expect(updates.api_key).toBe('')

    // A key typed into the draft is probed as typed (the host uses the
    // record's key only when the draft's is empty).
    fireEvent.change(screen.getByTestId('custom-provider-api-key'), {
      target: { value: 'sk-new' },
    })
    fireEvent.click(screen.getByTestId('custom-provider-test'))
    await waitFor(() => expect(calls.verify).toBe(3))
    expect(verifyUpdates[2].api_key).toBe('sk-new')
  })

  it('names no key record while creating a provider', async () => {
    zenSwitch.enabled = true
    const { verifyUpdates, verifyKeyProviderIds, transport, bridge } =
      makeCustomProviderHarness()

    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog: builtInOnlyCatalog, transport }),
      ),
    )
    await addProviderFromMenu('models-add-opencode-zen')
    await waitFor(() =>
      expect(verifyUpdates).toContainEqual(
        expect.objectContaining({ api_key: 'public' }),
      ),
    )
    expect(verifyKeyProviderIds.every((id) => id === undefined)).toBe(true)
  })
})

/**
 * The home page: three built-ins in different states (`openai` configured, `anthropic` only broker-verified,
 * `gemini` not set up) plus a custom provider; "added" reads both sources and the Add menu offers the rest.
 */
const homeCatalog: BrowserLlmCatalog = {
  providers: [
    { id: 'openai', label: 'OpenAI', iconSvg: '', enabled: true, models: [] },
    { id: 'anthropic', label: 'Anthropic', iconSvg: '', enabled: true, models: [] },
    { id: 'gemini', label: 'Gemini', iconSvg: '', enabled: true, models: [] },
    // The backend execution slot is never a provider of its own.
    { id: 'custom-openai', label: 'Custom (OpenAI-compatible)', iconSvg: '', enabled: false, models: [] },
  ],
}

function makeHomeHarness(
  initialOrder: string[] = [],
  configOverrides: Record<string, NexusProviderConfig> = {},
  /** `providers.freshModelIds` answers by provider id (absent = a failure). */
  freshModelIds: Record<string, unknown> = {},
) {
  const calls = {
    verify: 0,
    remove: [] as string[],
    reset: [] as string[],
    setOrder: [] as string[][],
    setActive: [] as string[],
    fresh: [] as string[],
  }
  let order = initialOrder
  let anthropicVerified = true
  let configs: Record<string, NexusProviderConfig> = {
    openai: {
      hasApiKey: true,
      lastVerification: { providerId: 'openai', verifiedAtMs: 1 },
    },
    // A bare "Official connection" marker, written by ticking the box before
    // any key: NOT a setup. The quick picker leaves gemini out, so the list
    // must too — the user saw it listed while the picker showed nothing.
    gemini: { trust: 'trusted' },
    [CUSTOM_ID]: {
      isCustomProvider: true,
      displayName: 'ABC Provider',
      providerIcon: 'generic',
      apiCompatibility: 'openai',
      baseUrl: 'https://api.abc.example/v1',
      defaultModel: 'abc-coder-v2',
      customModels: [
        {
          modelId: 'abc-coder-v2',
          contextWindow: 262144,
          maxOutputTokens: 65536,
        },
      ],
    },
    ...configOverrides,
  }
  let activeProviderId = 'openai'

  const transport = {
    request: vi.fn(
      async (req: { route: { action: string }; payload: { providerId?: string } }) => {
        switch (req.route.action) {
          case 'list':
            return {
              ok: true,
              result: {
                providers: [
                  { id: 'openai', name: 'OpenAI', type: 'cloud', authMode: 'apiKey', hasDefaultBaseUrl: true },
                  {
                    id: 'anthropic',
                    name: 'Anthropic',
                    type: 'cloud',
                    authMode: 'apiKey',
                    hasDefaultBaseUrl: true,
                    isVerified: anthropicVerified,
                    hasStoredApiKey: anthropicVerified,
                  },
                  { id: 'gemini', name: 'Gemini', type: 'cloud', authMode: 'apiKey', hasDefaultBaseUrl: true },
                ],
              },
            }
          case 'reset':
            calls.reset.push(req.payload.providerId!)
            if (req.payload.providerId === 'anthropic') anthropicVerified = false
            return { ok: true, result: { success: true } }
          case 'verify':
            calls.verify += 1
            return { ok: true, result: { success: true, models: [] } }
          default:
            return { ok: true, result: {} }
        }
      },
    ),
    subscribeEvents: () => () => {},
  } as unknown as BrowserBridgeTransport

  // `holdLists()` parks every later `providers.list` AFTER it took its
  // snapshot, until the returned release runs — a read in flight while a
  // `providers.changed` lands.
  let listHold: Promise<void> | null = null
  const holdLists = () => {
    let release!: () => void
    listHold = new Promise<void>(r => {
      release = r
    })
    return () => {
      listHold = null
      release()
    }
  }
  let onEvent: ((envelope: unknown) => void) | null = null
  const emitChanged = (payload: {
    order?: string[]
    reason?: string
  }) => {
    if (payload.order) order = payload.order
    onEvent?.({
      route: { capability: 'providers', action: 'changed' },
      payload: { configs, activeProviderId, ...payload },
    })
  }

  const bridge = {
    request: vi.fn(
      async (route: { action: string }, payload: { id?: string; order?: string[] }) => {
        switch (route.action) {
          case 'list': {
            const snapshot = { configs, activeProviderId, order }
            if (listHold) await listHold
            return snapshot
          }
          case 'setOrder':
            calls.setOrder.push(payload.order!)
            order = payload.order!
            return { ok: true, order }
          case 'setActive':
            calls.setActive.push(payload.id!)
            activeProviderId = payload.id!
            return { ok: true, configs, activeProviderId }
          case 'remove': {
            calls.remove.push(payload.id!)
            const next = { ...configs }
            delete next[payload.id!]
            configs = next
            return { ok: true, configs, activeProviderId }
          }
          case 'freshModelIds':
            calls.fresh.push(payload.id!)
            return freshModelIds[payload.id!] ?? { ok: false, error: 'unreachable' }
          default:
            return { ok: true, configs, activeProviderId }
        }
      },
    ),
    subscribeEvents: (listener: (envelope: unknown) => void) => {
      onEvent = listener
      return () => {
        onEvent = null
      }
    },
  } as unknown as NexusSettingsBridge

  return { calls, transport, bridge, holdLists, emitChanged }
}

function renderHome(
  h: ReturnType<typeof makeHomeHarness>,
  catalog: BrowserLlmCatalog = homeCatalog,
) {
  render(
    createElement(
      SettingsBridgeContext.Provider,
      { value: h.bridge },
      createElement(ModelsSection, { catalog, transport: h.transport }),
    ),
  )
}

/** Open a home-list row's "⋯" menu. */
async function openRowMenu(id: string) {
  fireEvent.keyDown(await screen.findByTestId(`models-provider-menu-${id}`), {
    key: 'Enter',
  })
  await screen.findByTestId(`models-provider-delete-${id}`)
}

/** Open the Add menu and return the test ids of what it offers. */
async function readAddMenu(): Promise<string[]> {
  fireEvent.keyDown(await screen.findByTestId('models-add-provider'), { key: 'Enter' })
  await screen.findByTestId('models-add-custom-provider')
  return Array.from(document.querySelectorAll('[role="option"]')).map(
    el => el.getAttribute('data-testid') ?? '',
  )
}

describe('ModelsSection home page', () => {
  it('lists the added providers (settings.json AND broker-only) and opens on no editor', async () => {
    const h = makeHomeHarness()
    renderHome(h)

    // The broker-only provider has to wait for the registry round-trip.
    await screen.findByTestId('models-provider-row-anthropic')
    expect(screen.getByTestId('models-provider-row-openai')).toBeTruthy()
    expect(screen.getByTestId(`models-provider-row-${CUSTOM_ID}`)).toBeTruthy()
    // Not set up anywhere → not on the list; the backend slot never is.
    expect(screen.queryByTestId('models-provider-row-gemini')).toBeNull()
    expect(screen.queryByTestId('models-provider-row-custom-openai')).toBeNull()

    // Every row carries Settings and a "⋯" menu — and no Remove button of
    // its own: Remove lives in the menu, so no row is a red trash can.
    for (const id of ['openai', 'anthropic', CUSTOM_ID]) {
      expect(screen.getByTestId(`models-provider-settings-${id}`)).toBeTruthy()
      expect(screen.getByTestId(`models-provider-menu-${id}`)).toBeTruthy()
      expect(screen.queryByTestId(`models-provider-delete-${id}`)).toBeNull()
    }
    // The active provider is marked; a connected built-in says so, quietly —
    // muted text, not a coloured badge.
    expect(screen.getByTestId('models-provider-default-openai').textContent).toBe('Default')
    const status = screen.getByTestId('models-provider-status-anthropic')
    expect(status.dataset.status).toBe('connected')
    expect(status.textContent).toBe('Connected')
    expect(status.hasAttribute('data-variant')).toBe(false)
    // Each row says how it connects; a custom provider carries no status.
    expect(screen.getByTestId('models-provider-kind-openai').textContent).toBe('API key')
    expect(screen.getByTestId(`models-provider-kind-${CUSTOM_ID}`).textContent).toBe(
      'Custom endpoint',
    )
    expect(screen.queryByTestId(`models-provider-status-${CUSTOM_ID}`)).toBeNull()
    // One heading: the page title, with no second "Your providers" over the list.
    expect(screen.getByText('Model Providers')).toBeTruthy()
    expect(screen.queryByText('Your providers')).toBeNull()

    // Home opens NO editor — and so runs no custom provider's discovery probe.
    expect(screen.queryByTestId('models-base-url')).toBeNull()
    expect(screen.queryByTestId('custom-provider-name')).toBeNull()
    expect(h.calls.verify).toBe(0)
  })

  it('offers only the built-ins not yet added, and always the two create actions', async () => {
    zenSwitch.enabled = true
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')

    expect(await readAddMenu()).toEqual([
      'models-provider-select-option-gemini',
      // A custom provider already exists, and adding another is still offered.
      'models-add-custom-provider',
      'models-add-opencode-zen',
    ])
  })

  it('lists every provider in the order of the first steps: subscriptions, keys, then what names no provider', async () => {
    const h = makeHomeHarness()
    const catalog: BrowserLlmCatalog = {
      providers: [
        ...homeCatalog.providers,
        { id: 'openrouter', label: 'OpenRouter', iconSvg: '', enabled: false, models: [] },
        { id: 'vercel-ai-gateway', label: 'Vercel AI Gateway', iconSvg: '', enabled: false, models: [] },
      ],
    }
    renderHome(h, catalog)
    await screen.findByTestId('models-provider-row-anthropic')

    expect(await readAddMenu()).toEqual([
      'models-provider-select-option-gemini',
      'models-provider-select-option-openrouter',
      'models-provider-select-option-vercel-ai-gateway',
      'models-add-custom-provider',
    ])
    const keyed = screen.getByTestId('models-add-group-keyOrLocal')
    const more = screen.getByTestId('models-add-group-more')
    expect(keyed.textContent).toContain('API key or local model')
    expect(keyed.textContent).toContain('OpenRouter')
    expect(more.textContent).toContain('More models')
    expect(more.querySelectorAll('[role="option"]')).toHaveLength(1)
    expect(more.previousElementSibling?.className).toContain('bg-border')
    // Opened by hand: nothing is pointed out.
    expect(document.querySelector('[data-framed]')).toBeNull()
  })

  it('sorts what can be added, and leaves out what is not offered any more', () => {
    const entry = (id: string, more: object = {}) => ({ id, label: id, iconSvg: '', enabled: false, models: [], ...more }) as unknown as BrowserLlmProvider
    const retired = QWEN_CODE_PROVIDER_MODEL_CONFIG.providerId
    const info = (value: object) => value as ProviderAuthProviderInfo
    const groups = groupProviders(
      [entry('mod.acme.main', { mod: {} }), entry('home'), entry('openrouter'), entry('keyed'), entry('plan'), entry(retired)],
      { home: info({ type: 'local' }), plan: info({ authMode: 'oauth' }), [retired]: info({ authMode: 'oauth' }), 'mod.acme.main': info({ authMode: 'oauth' }) },
    )
    expect(groups.subscription.map(({ id }) => id)).toEqual(['plan'])
    expect(groups.keyOrLocal.map(({ id }) => id)).toEqual(['keyed', 'openrouter', 'home', 'mod.acme.main'])
  })

  it('keeps the row of a provider not offered any more, which can be removed and is not offered again', async () => {
    const id = QWEN_CODE_PROVIDER_MODEL_CONFIG.providerId
    const h = makeHomeHarness([], { [id]: { hasApiKey: true, lastVerification: { providerId: id, verifiedAtMs: 1 } } })
    renderHome(h, { ...homeCatalog, providers: [...homeCatalog.providers, { ...homeCatalog.providers[0]!, id, label: 'Retired' }] })
    await screen.findByTestId(`models-provider-row-${id}`)
    await openRowMenu(id)
    fireEvent.click(screen.getByTestId(`models-provider-delete-${id}`))
    fireEvent.click(await screen.findByTestId('models-provider-remove-confirm'))
    await waitFor(() => expect(h.calls.remove).toEqual([id]))
    await waitFor(() => expect(screen.queryByTestId(`models-provider-row-${id}`)).toBeNull())
    expect(await readAddMenu()).not.toContain(`models-provider-select-option-${id}`)
  })

  it('softens the ends of the menu behind which the list goes on', async () => {
    renderHome(makeHomeHarness())
    await readAddMenu()
    const box = screen.getByTestId('models-add-group-more').closest('[data-radix-select-viewport]') as HTMLElement
    const ends = () => ['top', 'bottom'].filter(at => screen.getByTestId(`models-add-cut-${at}`).hasAttribute('data-cut'))
    Object.defineProperty(box, 'clientHeight', { value: 200 })
    Object.defineProperty(box, 'scrollHeight', { value: 500 })
    for (const [scrolled, expected] of [[0, ['bottom']], [100, ['top', 'bottom']], [300, ['top']]] as const) {
      box.scrollTop = scrolled
      fireEvent.scroll(box)
      expect(ends()).toEqual(expected)
    }
  })

  it('shows the list, not the menu, when every provider of the way asked for is added', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-add-provider')
    try {
      // This harness knows no provider one signs in to.
      act(() => requestConnect('subscription'))
      await waitFor(() => expect(connectModelState().request).toBeNull())
      expect(screen.queryByTestId('models-add-provider-menu')).toBeNull()
    } finally {
      act(() => endConnect())
    }
  })

  it('points out the group a session asked for, puts the focus there, and stops after a few seconds', async () => {
    const h = makeHomeHarness()
    act(() => requestConnect('keyOrLocal'))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderHome(h)
      const group = await screen.findByTestId('models-add-group-keyOrLocal')
      expect(group.hasAttribute('data-framed')).toBe(true)
      expect(document.querySelectorAll('[data-framed]')).toHaveLength(1)
      expect(screen.getByTestId('models-add-custom-provider'), 'the rest is there too').toBeTruthy()
      await waitFor(() => expect(group.contains(document.activeElement)).toBe(true))
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
      expect(document.querySelector('[data-framed]')).toBeNull()
      expect(screen.getByTestId('models-add-group-keyOrLocal'), 'the menu stays open').toBeTruthy()
    } finally {
      vi.useRealTimers()
      act(() => endConnect())
    }
  })

  it('offers no OpenCode Zen row while Zen is switched off', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')

    expect(await readAddMenu()).toEqual([
      'models-provider-select-option-gemini',
      'models-add-custom-provider',
    ])
  })

  it('opens an editor with no provider switcher, and goes back to the list', async () => {
    const h = makeHomeHarness()
    renderHome(h)

    await openProviderSettings('openai')
    await screen.findByTestId('models-base-url')
    expect(screen.getByTestId('models-editing-provider').textContent).toContain('OpenAI')
    // Neither the old switcher nor the home list is reachable from here.
    expect(screen.queryByTestId('models-provider-select')).toBeNull()
    expect(screen.queryByTestId('models-add-provider')).toBeNull()
    expect(screen.queryByTestId('models-provider-list')).toBeNull()

    // The provider name IS the heading: no "Provider connection" title over
    // it, and the way back reads "Providers".
    expect(screen.getByTestId('models-editing-provider').tagName).toBe('H1')
    expect(screen.queryByText('Model Providers')).toBeNull()
    expect(screen.getByTestId('models-back-to-providers').textContent).toBe('Providers')

    // A stored key is said ONCE: "Saved" beside the label, a replace
    // placeholder, one plain hint — and never "verified".
    expect(screen.getByTestId('models-api-key-state').textContent).toBe('Saved')
    expect(
      (screen.getByTestId('models-api-key') as HTMLInputElement).placeholder,
    ).toBe('Enter a new key to replace the saved key')
    expect(screen.getByText('Stored securely on this device.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/verified key/i)

    fireEvent.click(screen.getByTestId('models-back-to-providers'))
    await screen.findByTestId('models-provider-list')
    expect(screen.getByText('Model Providers')).toBeTruthy()
    expect(screen.queryByTestId('models-base-url')).toBeNull()

    // A built-in picked from the Add menu opens the same editor.
    await addProviderFromMenu('models-provider-select-option-gemini')
    expect(
      (await screen.findByTestId('models-editing-provider')).textContent,
    ).toContain('Gemini')
    await screen.findByTestId('models-api-key')
    // No key stored for it yet: no "Saved" marker.
    expect(screen.queryByTestId('models-api-key-state')).toBeNull()
  })

  it('removes a built-in from the list: broker reset + settings removal, and it is offered again', async () => {
    const h = makeHomeHarness()
    renderHome(h)

    await openRowMenu('anthropic')
    fireEvent.click(screen.getByTestId('models-provider-delete-anthropic'))
    fireEvent.click(await screen.findByTestId('models-provider-remove-confirm'))

    await waitFor(() =>
      expect(screen.queryByTestId('models-provider-row-anthropic')).toBeNull(),
    )
    expect(h.calls.reset).toEqual(['anthropic'])
    expect(h.calls.remove).toEqual(['anthropic'])
    expect(await readAddMenu()).toContain('models-provider-select-option-anthropic')
  })

  it('deletes a custom provider from the list', async () => {
    const h = makeHomeHarness()
    renderHome(h)

    await openRowMenu(CUSTOM_ID)
    fireEvent.click(screen.getByTestId(`models-provider-delete-${CUSTOM_ID}`))
    // The custom wording: the whole provider goes, not just its key.
    await screen.findByText('Delete "ABC Provider"?')
    fireEvent.click(screen.getByTestId('custom-provider-delete-confirm'))

    await waitFor(() =>
      expect(screen.queryByTestId(`models-provider-row-${CUSTOM_ID}`)).toBeNull(),
    )
    expect(h.calls.remove).toEqual([CUSTOM_ID])
    // Custom providers are never offered back as a built-in row.
    expect(await readAddMenu()).not.toContain(
      `models-provider-select-option-${CUSTOM_ID}`,
    )
  })

  it('shows Settings as an icon button with a tooltip, not a text label or a menu item', async () => {
    const h = makeHomeHarness()
    renderHome(h)

    const settings = await screen.findByTestId('models-provider-settings-anthropic')
    expect(settings.textContent).toBe('')
    expect(settings.querySelector('svg')).toBeTruthy()
    expect(settings.getAttribute('title')).toBe('Anthropic settings')
    expect(settings.getAttribute('aria-label')).toBe('Anthropic settings')

    // The "⋯" menu no longer repeats it.
    await openRowMenu('anthropic')
    expect(screen.queryByTestId('models-provider-menu-settings-anthropic')).toBeNull()
  })

  it('sets a provider as default from its menu; the default row offers it disabled', async () => {
    const h = makeHomeHarness()
    renderHome(h)

    await openRowMenu('openai')
    const current = screen.getByTestId('models-provider-set-default-openai')
    expect(current.textContent).toBe('Default provider')
    expect(current.hasAttribute('data-disabled')).toBe(true)
    fireEvent.keyDown(current, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByTestId('models-provider-set-default-openai')).toBeNull(),
    )

    await openRowMenu('anthropic')
    const item = screen.getByTestId('models-provider-set-default-anthropic')
    expect(item.textContent).toBe('Set as default')
    fireEvent.click(item)

    await waitFor(() => expect(h.calls.setActive).toEqual(['anthropic']))
    await screen.findByTestId('models-provider-default-anthropic')
    expect(screen.queryByTestId('models-provider-default-openai')).toBeNull()
    // No editor was opened to get there.
    expect(screen.queryByTestId('models-base-url')).toBeNull()
  })

  it('flags a built-in that is not connected, and will not make it the default', async () => {
    // A key saved but never verified: added, not connected.
    const h = makeHomeHarness([], { openai: { hasApiKey: true } })
    renderHome(h)

    const status = await screen.findByTestId('models-provider-status-openai')
    expect(status.dataset.status).toBe('not-connected')
    expect(status.textContent).toBe('Not connected')

    await openRowMenu('anthropic')
    fireEvent.click(screen.getByTestId('models-provider-set-default-anthropic'))
    await waitFor(() => expect(h.calls.setActive).toEqual(['anthropic']))
    await screen.findByTestId('models-provider-default-anthropic')

    await openRowMenu('openai')
    const item = screen.getByTestId('models-provider-set-default-openai')
    expect(item.textContent).toBe('Set as default')
    expect(item.hasAttribute('data-disabled')).toBe(true)
    fireEvent.click(item)
    expect(h.calls.setActive).toEqual(['anthropic'])
  })

  it('says of a provider whose key cannot be read what to do, and does not call it connected', async () => {
    const verified = { providerId: 'acme', verifiedAtMs: 1 }
    const named = (id: string, label: string) => ({ id, label, iconSvg: '', enabled: true, models: [] })
    const h = makeHomeHarness([], {
      acme: { hasApiKey: true, lastVerification: verified, unreadableKey: 'keyring' },
      zenith: { hasApiKey: true, lastVerification: { ...verified, providerId: 'zenith' }, unreadableKey: 'unreadable' },
      [CUSTOM_ID]: {
        isCustomProvider: true, displayName: 'ABC Provider', baseUrl: 'https://api.abc.example/v1',
        defaultModel: 'abc-coder-v2', hasApiKey: true, unreadableKey: 'unreadable',
      },
    })
    renderHome(h, { providers: [named('acme', 'Acme'), named('zenith', 'Zenith')] })

    const status = await screen.findByTestId('models-provider-status-acme')
    expect(status.dataset.status).toBe('key-unreadable')
    expect(status.textContent).toBe('Key can\'t be read')
    const todo = screen.getByTestId('models-provider-todo-acme')
    expect(todo.textContent).toMatch(/^Unlock your system's keyring and restart /)
    expect(todo.className).toContain('truncate')
    expect(todo.title).toContain('It is not lost')
    for (const id of ['zenith', CUSTOM_ID]) {
      expect(screen.getByTestId(`models-provider-status-${id}`).dataset.status).toBe('key-unreadable')
      expect(screen.getByTestId(`models-provider-todo-${id}`).textContent).toBe('Enter the key again')
    }

    await openRowMenu('acme')
    expect(screen.getByTestId('models-provider-set-default-acme').hasAttribute('data-disabled')).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.click(screen.getByTestId('models-provider-settings-acme'))
    expect(await screen.findByText(/keyring is locked, so the saved key can't be opened now/)).toBeTruthy()
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('leads from a connected provider with no model picked to adding some', async () => {
    const row = (id: string, label: string) => ({
      id, label, iconSvg: '', enabled: false, models: [],
      mod: { state: 'ready', plugin: label, version: '1.0.0', configId: label, displayName: label, credentialMethods: ['apiKey'], secrets: [] },
    })
    const picked = [{ family: 'acme-large', version: 'latest', id: 'acme-large' }]
    const h = makeHomeHarness([], {
      'mod.acme.main': { source: 'mod', hasApiKey: true },
      'mod.zenith.main': { source: 'mod', hasApiKey: true, modelEntries: picked },
    })
    renderHome(h, { providers: [row('mod.acme.main', 'Acme'), row('mod.zenith.main', 'Zenith')] } as unknown as BrowserLlmCatalog)

    const add = await screen.findByTestId('models-provider-add-models-mod.acme.main')
    expect(add.textContent).toBe('Add models')
    expect(screen.queryByTestId('models-provider-models-mod.acme.main')).toBeNull()
    expect(screen.getByTestId('models-provider-status-mod.acme.main').dataset.status).toBe('connected')
    // Picked, but not offered now: the count says so.
    expect(screen.queryByTestId('models-provider-add-models-mod.zenith.main')).toBeNull()
    expect(screen.getByTestId('models-provider-models-mod.zenith.main').dataset.count).toBe('0')
    fireEvent.click(add)
    expect(await screen.findByTestId('mod-provider-status')).toBeTruthy()
  })

  it('guards the way back from a dirty custom draft, and Discard lands on the list', async () => {
    const h = makeHomeHarness()
    renderHome(h)

    await openProviderSettings(CUSTOM_ID)
    fireEvent.change(await screen.findByTestId('custom-provider-name'), {
      target: { value: 'ABC Renamed' },
    })

    fireEvent.click(screen.getByTestId('models-back-to-providers'))
    fireEvent.click(await screen.findByTestId('custom-provider-keep-editing'))
    expect(
      (screen.getByTestId('custom-provider-name') as HTMLInputElement).value,
    ).toBe('ABC Renamed')

    fireEvent.click(screen.getByTestId('models-back-to-providers'))
    fireEvent.click(await screen.findByTestId('custom-provider-discard-confirm'))
    await screen.findByTestId('models-provider-list')

    // Reopening starts from the stored record, not the discarded edit.
    await openProviderSettings(CUSTOM_ID)
    await waitFor(() =>
      expect(
        (screen.getByTestId('custom-provider-name') as HTMLInputElement).value,
      ).toBe('ABC Provider'),
    )
  })

  // The background updater reloads a HIDDEN page (glic/unsavedEditsGate.ts);
  // a half-filled provider form lives only in this page, so a dirty editor
  // holds the reload and a clean one releases it.
  it('holds the background updater’s reload while a custom draft is dirty', async () => {
    const h = makeHomeHarness()
    renderHome(h)

    await openProviderSettings(CUSTOM_ID)
    const name = (await screen.findByTestId('custom-provider-name')) as HTMLInputElement
    await waitFor(() => expect(name.value).toBe('ABC Provider'))
    expect(hasUnsavedEdits()).toBe(false)

    fireEvent.change(name, { target: { value: 'ABC Renamed' } })
    expect(hasUnsavedEdits()).toBe(true)
    // Typed back to the stored value: nothing left to lose.
    fireEvent.change(name, { target: { value: 'ABC Provider' } })
    expect(hasUnsavedEdits()).toBe(false)
  })
})

/**
 * Reordering the home list — by DRAG only (there are no up/down buttons), with
 * the arrow keys on the grip as the pointer-free path. The stored order is
 * what the quick model picker follows (`provider-order.test.ts`).
 */
describe('ModelsSection provider order', () => {
  const rowIds = () =>
    Array.from(document.querySelectorAll('[data-testid^="models-provider-row-"]')).map(
      el => el.getAttribute('data-testid')!.replace('models-provider-row-', ''),
    )

  it('lists the rows in the stored order', async () => {
    renderHome(makeHomeHarness([CUSTOM_ID, 'anthropic']))
    await screen.findByTestId('models-provider-row-anthropic')
    expect(rowIds()).toEqual([CUSTOM_ID, 'anthropic', 'openai'])
  })

  /**
   * The drag is pointer-driven from the grip (native HTML5 drag-and-drop was
   * unreliable inside the embedded guest page — the user's first try did not
   * move anything). The grip holds pointer capture, so the target row is found
   * from the pointer position: stubbed here, since the test DOM has no layout.
   */
  const pointerOver = (targetId: string) =>
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(
      screen.getByTestId(`models-provider-row-${targetId}`),
    )

  it('drags a row by its grip, moves it live, and stores the order on release', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')
    expect(rowIds()).toEqual(['openai', 'anthropic', CUSTOM_ID])

    const grip = screen.getByTestId(`models-provider-grip-${CUSTOM_ID}`)
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 })
    const spy = pointerOver('openai')
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 5, clientY: 5 })
    // The row moves under the pointer before anything is written.
    expect(rowIds()).toEqual([CUSTOM_ID, 'openai', 'anthropic'])
    expect(h.calls.setOrder).toEqual([])

    fireEvent.pointerUp(grip, { pointerId: 1 })
    spy.mockRestore()
    await waitFor(() =>
      expect(h.calls.setOrder).toEqual([[CUSTOM_ID, 'openai', 'anthropic']]),
    )
    expect(rowIds()).toEqual([CUSTOM_ID, 'openai', 'anthropic'])
  })

  it('writes nothing when the pointer is cancelled mid-drag', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')

    const grip = screen.getByTestId(`models-provider-grip-${CUSTOM_ID}`)
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 })
    const spy = pointerOver('openai')
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 5, clientY: 5 })
    fireEvent.pointerCancel(grip, { pointerId: 1 })
    spy.mockRestore()

    expect(rowIds()).toEqual(['openai', 'anthropic', CUSTOM_ID])
    expect(h.calls.setOrder).toEqual([])
  })

  it('writes nothing for a press and release that moved nothing, with no stored order', async () => {
    // No `providers.order` yet: writing the list as shown would freeze
    // today's order for a click on the grip.
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')

    const grip = screen.getByTestId(`models-provider-grip-${CUSTOM_ID}`)
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 })
    fireEvent.pointerUp(grip, { pointerId: 1 })
    // …nor for a drag that ends back where it started.
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 })
    let spy = pointerOver('openai')
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 5, clientY: 5 })
    spy.mockRestore()
    spy = pointerOver('anthropic')
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 5, clientY: 50 })
    spy.mockRestore()
    spy = pointerOver(CUSTOM_ID)
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 5, clientY: 90 })
    spy.mockRestore()
    expect(rowIds()).toEqual(['openai', 'anthropic', CUSTOM_ID])
    fireEvent.pointerUp(grip, { pointerId: 1 })

    await new Promise(r => setTimeout(r, 0))
    expect(h.calls.setOrder).toEqual([])
    expect(document.querySelector('[data-provider-dragging]')).toBeNull()
  })

  it('finishes a drag released away from the grip, which may have lost capture', async () => {
    // Moving a row DOWN re-inserts its own node, and Chromium then releases
    // the grip's pointer capture: the release lands on whatever is under the
    // pointer, not on the grip.
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')

    const grip = screen.getByTestId('models-provider-grip-openai')
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 })
    const spy = pointerOver('anthropic')
    const elsewhere = screen.getByTestId('models-provider-row-anthropic')
    fireEvent.pointerMove(elsewhere, { pointerId: 1, clientX: 5, clientY: 50 })
    expect(rowIds()).toEqual(['anthropic', 'openai', CUSTOM_ID])
    expect(
      screen.getByTestId('models-provider-row-openai').hasAttribute('data-provider-dragging'),
    ).toBe(true)
    fireEvent.pointerUp(elsewhere, { pointerId: 1 })
    spy.mockRestore()

    await waitFor(() =>
      expect(h.calls.setOrder).toEqual([['anthropic', 'openai', CUSTOM_ID]]),
    )
    expect(document.querySelector('[data-provider-dragging]')).toBeNull()
  })

  it('moves a row once for several moves over the same row before the layout catches up', async () => {
    // Under load several pointermoves can be dispatched before the list
    // re-lays out, so each one hit-tests the same row at its old place.
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId(`models-provider-row-${CUSTOM_ID}`)
    const [top, middle] = rowIds()

    const grip = screen.getByTestId(`models-provider-grip-${top}`)
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 })
    const spy = pointerOver(middle!)
    for (let i = 0; i < 4; i++) {
      fireEvent.pointerMove(grip, { pointerId: 1, clientX: 5 + i, clientY: 50 })
    }
    expect(rowIds()).toEqual([middle, top, CUSTOM_ID])
    fireEvent.pointerUp(grip, { pointerId: 1 })
    spy.mockRestore()

    await waitFor(() => expect(h.calls.setOrder).toEqual([[middle, top, CUSTOM_ID]]))
  })

  it('moves a row back over the row it passed once the pointer has been over its own row', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId(`models-provider-row-${CUSTOM_ID}`)
    const [top, middle] = rowIds()

    const grip = screen.getByTestId(`models-provider-grip-${top}`)
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 })
    for (const [over, y] of [[middle!, 50], [top!, 50], [middle!, 5]] as const) {
      const spy = pointerOver(over)
      fireEvent.pointerMove(grip, { pointerId: 1, clientX: 5, clientY: y })
      spy.mockRestore()
    }
    expect(rowIds()).toEqual([top, middle, CUSTOM_ID])
    fireEvent.pointerUp(grip, { pointerId: 1 })

    await new Promise(r => setTimeout(r, 0))
    expect(h.calls.setOrder).toEqual([])
  })

  it('does not pick a row up from anywhere but its grip', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')

    // A press and a move on the row's Settings button: nothing moves.
    const settings = screen.getByTestId('models-provider-settings-anthropic')
    fireEvent.pointerDown(settings, { button: 0, pointerId: 1 })
    const spy = pointerOver('openai')
    fireEvent.pointerMove(settings, { pointerId: 1, clientX: 5, clientY: 5 })
    fireEvent.pointerUp(settings, { pointerId: 1 })
    spy.mockRestore()

    expect(rowIds()).toEqual(['openai', 'anthropic', CUSTOM_ID])
    expect(h.calls.setOrder).toEqual([])
  })

  // A `providers.list` answered after a newer `providers.changed` used to
  // put the older order back on screen.
  it('keeps a providers.changed order over a list read it overtook', async () => {
    const h = makeHomeHarness()
    const release = h.holdLists()
    renderHome(h)
    await waitFor(() =>
      expect(
        (h.bridge.request as ReturnType<typeof vi.fn>).mock.calls.some(
          c => (c[0] as { action: string }).action === 'list',
        ),
      ).toBe(true),
    )
    // The read went out with no stored order; a reorder elsewhere lands first.
    act(() => h.emitChanged({ order: [CUSTOM_ID, 'anthropic', 'openai'], reason: 'order' }))
    release()
    await screen.findByTestId('models-provider-row-anthropic')
    await new Promise(r => setTimeout(r, 0))
    expect(rowIds()).toEqual([CUSTOM_ID, 'anthropic', 'openai'])
  })

  // The host echoes every order write as a `providers.changed`. The page
  // keeps a newer written order on screen when an older write's echo
  // arrives, even mid-drag: a drop compares its order against the list, so
  // a list moved back to the older order would make the drop look current
  // and write nothing.
  it('keeps a drop whose order an older write echoed late would have put back on screen', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    const [idA, idB] = homeCatalog.providers.map(p => p.id)
    await screen.findByTestId(`models-provider-row-${idB}`)
    expect(rowIds()).toEqual([idA, idB, CUSTOM_ID])

    const drag = async (id: string, onto: string) => {
      const grip = screen.getByTestId(`models-provider-grip-${id}`)
      fireEvent.pointerDown(grip, { button: 0, pointerId: 1 })
      const spy = pointerOver(onto)
      fireEvent.pointerMove(grip, { pointerId: 1, clientX: 5, clientY: 5 })
      spy.mockRestore()
      return grip
    }
    const drop = (grip: HTMLElement) => fireEvent.pointerUp(grip, { pointerId: 1 })

    // Two drags, neither echoed yet.
    drop(await drag(idB, idA))
    const first = [idB, idA, CUSTOM_ID]
    await waitFor(() => expect(h.calls.setOrder).toEqual([first]))
    drop(await drag(idA, idB))
    const second = [idA, idB, CUSTOM_ID]
    await waitFor(() => expect(h.calls.setOrder).toEqual([first, second]))

    // A third drag back to the first order; the first write's echo lands
    // while it is in flight.
    const grip = await drag(idA, idB)
    expect(rowIds()).toEqual(first)
    act(() => h.emitChanged({ order: first, reason: 'order' }))
    drop(grip)
    await waitFor(() => expect(h.calls.setOrder).toEqual([first, second, first]))
    expect(rowIds()).toEqual(first)

    // The second write's echo is older than what the list shows too.
    act(() => h.emitChanged({ order: second, reason: 'order' }))
    expect(rowIds()).toEqual(first)
    // The third's settles it…
    act(() => h.emitChanged({ order: first, reason: 'order' }))
    expect(rowIds()).toEqual(first)
    // …and an order written elsewhere is shown again.
    const elsewhere = [CUSTOM_ID, idB, idA]
    act(() => h.emitChanged({ order: elsewhere, reason: 'order' }))
    expect(rowIds()).toEqual(elsewhere)
    expect(h.calls.setOrder).toHaveLength(3)
  })

  // Drag, drag back, drag again writes [A, B, A]; the echoes arrive in write
  // order. The first echo is A's OLDEST write, not its newest: reading it as
  // the newest would settle the list at once, and B's echo would then pass
  // as another surface's order and move the list back to B.
  it('settles an echo against the oldest equal write', () => {
    const a = ['a', 'b']
    const b = ['b', 'a']
    const written = [a, b, a]
    expect(settleEchoedOrder(written, a)).toBe(false)
    expect(written).toEqual([b, a])
    expect(settleEchoedOrder(written, b)).toBe(false)
    expect(written).toEqual([a])
    expect(settleEchoedOrder(written, a)).toBe(true)
    expect(written).toEqual([])
    // Nothing written: any order is another surface's and shows.
    expect(settleEchoedOrder(written, b)).toBe(true)
  })

  it('shows no order a write of this page has not settled, until its echo arrives', () => {
    const a = ['a', 'b', 'c']
    const stored = ['c', 'b', 'a']
    const written = [a]
    // A change of something else carries the stored order from before the write.
    expect(settleEchoedOrder(written, stored)).toBe(false)
    expect(written).toEqual([a])
    expect(settleEchoedOrder(written, a)).toBe(true)
    expect(settleEchoedOrder(written, stored)).toBe(true)
  })

  it('keeps a drop on screen when another change lands before its echo', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    const [idA, idB] = homeCatalog.providers.map(p => p.id)
    await screen.findByTestId(`models-provider-row-${idB}`)
    const before = [idA, idB, CUSTOM_ID]
    expect(rowIds()).toEqual(before)

    const grip = screen.getByTestId(`models-provider-grip-${idB}`)
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 })
    const spy = pointerOver(idA)
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 5, clientY: 5 })
    spy.mockRestore()
    fireEvent.pointerUp(grip, { pointerId: 1 })
    const dropped = [idB, idA, CUSTOM_ID]
    await waitFor(() => expect(h.calls.setOrder).toEqual([dropped]))

    // A config save elsewhere fans out the order stored before the drop.
    act(() => h.emitChanged({ order: before }))
    expect(rowIds()).toEqual(dropped)
    act(() => h.emitChanged({ order: dropped, reason: 'order' }))
    expect(rowIds()).toEqual(dropped)
    act(() => h.emitChanged({ order: before, reason: 'order' }))
    expect(rowIds()).toEqual(before)
  })

  // H5: holding or tapping an arrow is one gesture — one write, not one per
  // keypress (each write fans `providers.changed` out to every surface).
  it('writes an arrow-key gesture once, when the keys go still', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')

    const grip = () => screen.getByTestId(`models-provider-grip-${CUSTOM_ID}`)
    fireEvent.keyDown(grip(), { key: 'ArrowUp' })
    fireEvent.keyDown(grip(), { key: 'ArrowUp' })
    // The row moves at once…
    expect(rowIds()).toEqual([CUSTOM_ID, 'openai', 'anthropic'])
    // …and the order is written once, for the whole gesture.
    await waitFor(() =>
      expect(h.calls.setOrder).toEqual([[CUSTOM_ID, 'openai', 'anthropic']]),
    )
    await new Promise(r => setTimeout(r, 450))
    expect(h.calls.setOrder).toHaveLength(1)
  })

  it('writes a pending arrow-key order when the grip loses focus, and nothing for a round trip', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')

    const grip = () => screen.getByTestId('models-provider-grip-anthropic')
    // Up then down: back where it began — nothing to write.
    fireEvent.keyDown(grip(), { key: 'ArrowUp' })
    fireEvent.keyDown(grip(), { key: 'ArrowDown' })
    fireEvent.blur(grip())
    expect(h.calls.setOrder).toEqual([])

    fireEvent.keyDown(grip(), { key: 'ArrowUp' })
    fireEvent.blur(grip())
    // Written on blur, without waiting for the keys to go still.
    expect(h.calls.setOrder).toEqual([['anthropic', 'openai', CUSTOM_ID]])
  })

  it('moves a row with the arrow keys on its grip', async () => {
    const h = makeHomeHarness()
    renderHome(h)
    await screen.findByTestId('models-provider-row-anthropic')

    fireEvent.keyDown(screen.getByTestId('models-provider-grip-anthropic'), {
      key: 'ArrowUp',
    })
    await waitFor(() =>
      expect(h.calls.setOrder).toEqual([['anthropic', 'openai', CUSTOM_ID]]),
    )
    // Already first: another ArrowUp writes nothing.
    fireEvent.keyDown(screen.getByTestId('models-provider-grip-anthropic'), {
      key: 'ArrowUp',
    })
    expect(h.calls.setOrder).toHaveLength(1)
  })
})

/**
 * The Models page hosts Session models as its second group (`footer`). It is
 * about choosing among the added providers' models, so it shows only on the
 * home list and only once a provider is added — never under an empty list,
 * and never inside one provider's editor.
 */
describe('ModelsSection footer (Session models group)', () => {
  const footer = createElement('div', { 'data-testid': 'models-footer' })

  it('shows under a non-empty provider list and hides inside the editor', async () => {
    const h = makeHomeHarness()
    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: h.bridge },
        createElement(ModelsSection, { catalog: homeCatalog, transport: h.transport, footer }),
      ),
    )
    await screen.findByTestId('models-provider-row-openai')
    expect(screen.getByTestId('models-footer')).toBeTruthy()

    await openProviderSettings('openai')
    await screen.findByTestId('models-base-url')
    expect(screen.queryByTestId('models-footer')).toBeNull()
  })

  it('stays hidden while no provider is added', async () => {
    const { bridge, transport } = makeHarness()
    render(
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport, footer }),
      ),
    )
    await screen.findByTestId('models-provider-list-empty')
    expect(screen.queryByTestId('models-footer')).toBeNull()
  })
})

// The home page's per-row model count: the picker's models for the provider,
// checked against the provider's listing fetched EACH TIME the home page
// shows; red only when that fresh listing confirmed none of them.
describe('ModelsSection home page — available model counts', () => {
  const countCatalog: BrowserLlmCatalog = {
    providers: [
      {
        id: 'openai', label: 'OpenAI', iconSvg: '', enabled: true,
        models: [
          { id: 'gpt-6-astra', label: 'GPT-6 Astra', enabled: true },
          { id: 'gpt-6-sol', label: 'GPT-6 Sol', enabled: true },
          { id: 'gpt-old', label: 'Old', enabled: false },
        ],
      },
      {
        id: 'anthropic', label: 'Anthropic', iconSvg: '', enabled: true,
        models: [{ id: 'claude-haiku-4-5', label: 'Haiku', enabled: true }],
      },
      { id: 'gemini', label: 'Gemini', iconSvg: '', enabled: true, models: [] },
      {
        id: CUSTOM_ID, label: 'ABC Provider', iconSvg: '', enabled: true,
        models: [{ id: 'abc-coder-v2', label: 'ABC Coder', enabled: true }],
      },
    ],
  }
  const count = (id: string) => screen.getByTestId(`models-provider-models-${id}`)

  it('counts what the fresh listing still has; red only for a CONFIRMED zero', async () => {
    const h = makeHomeHarness([], {}, {
      // One of the two picker models is still listed.
      openai: { ok: true, ids: ['gpt-6-astra', 'gpt-7'] },
      // A fresh listing without the curated model: confirmed gone.
      anthropic: { ok: true, ids: ['claude-opus-5'] },
      // CUSTOM_ID: the fetch fails → the picker's own count, unconfirmed.
    })
    renderHome(h, countCatalog)
    await screen.findByTestId('models-provider-row-anthropic')
    await waitFor(() => expect(count('anthropic').dataset.confirmed).toBe('true'))
    await waitFor(() => expect(count('openai').dataset.confirmed).toBe('true'))

    expect(count('openai').textContent).toBe('1 model available')
    expect(count('openai').className).not.toContain('text-destructive')

    expect(count('anthropic').textContent).toBe('0 models available')
    expect(count('anthropic').className).toContain('text-destructive')
    expect(count('anthropic').getAttribute('title'))
      .toBe("The provider's latest model list no longer includes any of these models.")

    expect(count(CUSTOM_ID).dataset.confirmed).toBe('false')
    expect(count(CUSTOM_ID).textContent).toBe('1 model available')
    expect(count(CUSTOM_ID).className).not.toContain('text-destructive')
    expect([...h.calls.fresh].sort()).toEqual(['anthropic', CUSTOM_ID, 'openai'].sort())
  })

  it('a zero the listing did not confirm is never red (failed or empty listing)', async () => {
    const h = makeHomeHarness([], {}, {
      openai: { ok: true, ids: [] },
      anthropic: { ok: false, error: 'HTTP 503' },
    })
    renderHome(h, {
      providers: countCatalog.providers.map(p => (p.id === 'anthropic' ? { ...p, models: [] } : p)),
    })
    await screen.findByTestId('models-provider-row-anthropic')
    await waitFor(() => expect(h.calls.fresh).toContain('anthropic'))
    expect(count('anthropic').textContent).toBe('0 models available')
    expect(count('anthropic').dataset.confirmed).toBe('false')
    expect(count('anthropic').className).not.toContain('text-destructive')
    expect(count('openai').dataset.confirmed).toBe('false')
    expect(count('openai').textContent).toBe('2 models available')
  })

  it("a built-in's curated id matches the vendor's dated snapshot or models/ name; a custom pick must match verbatim", async () => {
    const h = makeHomeHarness([], {}, {
      openai: { ok: true, ids: ['models/gpt-6-astra', 'gpt-6-sol-2026-09-01'] },
      anthropic: { ok: true, ids: ['claude-haiku-4-5-20251001'] },
      [CUSTOM_ID]: { ok: true, ids: ['abc-coder-v2-20260101'] },
    })
    renderHome(h, countCatalog)
    await screen.findByTestId('models-provider-row-anthropic')
    await waitFor(() => expect(count(CUSTOM_ID).dataset.confirmed).toBe('true'))
    expect(count('openai').textContent).toBe('2 models available')
    expect(count('anthropic').textContent).toBe('1 model available')
    expect(count(CUSTOM_ID).textContent).toBe('0 models available')
    expect(count(CUSTOM_ID).className).toContain('text-destructive')
  })

  it('re-fetches every listing when the home page shows again', async () => {
    const h = makeHomeHarness([], {}, { openai: { ok: true, ids: ['gpt-6-astra'] } })
    renderHome(h, countCatalog)
    await screen.findByTestId('models-provider-row-openai')
    await waitFor(() => expect(h.calls.fresh.filter(id => id === 'openai')).toHaveLength(1))
    fireEvent.click(screen.getByTestId('models-provider-settings-openai'))
    await screen.findByTestId('models-back-to-providers')
    fireEvent.click(screen.getByTestId('models-back-to-providers'))
    await waitFor(() => expect(h.calls.fresh.filter(id => id === 'openai')).toHaveLength(2))
  })
})

describe('ModelsSection — the quick picker\'s gear deep link', () => {
  it('opens the requested provider\'s editor, with its model entries once connected; a new request lands again', async () => {
    const { transport, bridge } = makeHarness({
      openai: { hasApiKey: true, lastVerification: { providerId: 'openai', verifiedAtMs: 1 } },
    })
    const tree = (seq: number) =>
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog, transport, openProviderRequest: { providerId: 'openai', seq } }),
      )
    const view = render(tree(1))
    expect((await screen.findByTestId('models-editing-provider')).textContent).toContain('OpenAI')
    expect(await screen.findByTestId('model-entries')).toBeTruthy()

    fireEvent.click(screen.getByTestId('models-back-to-providers'))
    await screen.findByTestId('models-provider-home')
    // The same request re-rendered does not reopen it…
    view.rerender(tree(1))
    expect(screen.queryByTestId('models-editing-provider')).toBeNull()
    // …a new one does.
    view.rerender(tree(2))
    expect((await screen.findByTestId('models-editing-provider')).textContent).toContain('OpenAI')
  })
})

describe('ModelsSection — empty-provider guidance', () => {
  const emptyCatalog = {
    ...catalog,
    providers: catalog.providers.map(provider => ({ ...provider, enabled: false })),
  }

  function setup(...args: [] | [BrowserLlmCatalog | null | undefined]) {
    const initialCatalog = args.length ? args[0] : emptyCatalog
    const { transport, bridge } = makeHarness({})
    const tree = (value: BrowserLlmCatalog | null | undefined) =>
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(ModelsSection, { catalog: value, transport }),
      )
    return { ...render(tree(initialCatalog)), tree }
  }

  it('opens and highlights the menu on a normal visit; selecting a provider opens its editor', async () => {
    setup()
    const menu = await screen.findByTestId('models-add-provider-menu')
    expect(menu.className).toContain('nexus-provider-guidance')
    expect(screen.getByTestId('models-add-custom-provider')).toBeTruthy()
    fireEvent.click(screen.getByTestId(`models-provider-select-option-${catalog.providers[0].id}`))
    expect((await screen.findByTestId('models-editing-provider')).textContent).toContain(catalog.providers[0].label)
    expect(screen.queryByTestId('models-add-provider-menu')).toBeNull()
  })

  it('does not reopen after dismissal or flash on manual reopen, but guides a fresh visit again', async () => {
    const view = setup()
    await screen.findByTestId('models-add-provider-menu')
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('models-add-provider-menu')).toBeNull())
    view.rerender(view.tree({ ...emptyCatalog }))
    expect(screen.queryByTestId('models-add-provider-menu')).toBeNull()
    fireEvent.click(screen.getByTestId('models-add-provider'))
    expect((await screen.findByTestId('models-add-provider-menu')).className).not.toContain('nexus-provider-guidance')
    view.unmount()
    setup()
    expect((await screen.findByTestId('models-add-provider-menu')).className).toContain('nexus-provider-guidance')
  })

  it.each([null, undefined])('waits for the catalog instead of treating %s as empty', async value => {
    const view = setup(value)
    await screen.findByTestId('models-provider-home')
    expect(screen.queryByTestId('models-add-provider-menu')).toBeNull()
    view.rerender(view.tree(emptyCatalog))
    expect(await screen.findByTestId('models-add-provider-menu')).toBeTruthy()
  })

  it('does not guide a configured provider even when it has no models', async () => {
    setup({ ...catalog, providers: catalog.providers.map(provider => ({ ...provider, models: [] })) })
    await screen.findByTestId('models-provider-home')
    expect(screen.queryByTestId('models-add-provider-menu')).toBeNull()
  })

  it.each(['apiKey', 'oauth', 'empty', 'unavailable'] as const)(
    'waits for the initial broker registry before guiding a %s result', async outcome => {
      const { transport, bridge } = makeHarness({})
      let resolveRegistry!: (value: unknown) => void
      let rejectRegistry!: (reason: Error) => void
      const registry = new Promise((resolve, reject) => {
        resolveRegistry = resolve
        rejectRegistry = reject
      })
      vi.mocked(transport.request).mockImplementationOnce(
        () => registry as ReturnType<BrowserBridgeTransport['request']>,
      )
      const provider = catalog.providers[0]
      render(createElement(SettingsBridgeContext.Provider, { value: bridge },
        createElement(ModelsSection, {
          catalog: { providers: [{ ...provider, enabled: false, models: [] }] },
          transport,
        }),
      ))
      await screen.findByTestId('models-provider-list-empty')
      expect(screen.queryByTestId('models-add-provider-menu')).toBeNull()
      await act(async () => {
        if (outcome === 'unavailable') {
          rejectRegistry(new Error('Route unavailable'))
        } else {
          resolveRegistry({ ok: true, result: { providers: [{
            id: provider.id,
            name: provider.label,
            type: 'cloud',
            authMode: outcome === 'oauth' ? 'oauth' : 'apiKey',
            hasStoredApiKey: outcome === 'apiKey',
            isVerified: outcome === 'apiKey',
            connected: outcome === 'oauth',
          }] } })
        }
      })
      if (outcome === 'apiKey' || outcome === 'oauth') {
        await screen.findByTestId(`models-provider-row-${provider.id}`)
        expect(screen.queryByTestId('models-add-provider-menu')).toBeNull()
      } else {
        expect((await screen.findByTestId('models-add-provider-menu')).className)
          .toContain('nexus-provider-guidance')
      }
    },
  )

  it('leaves an explicit provider editor deep link intact', async () => {
    const { transport, bridge } = makeHarness({})
    render(createElement(SettingsBridgeContext.Provider, { value: bridge },
      createElement(ModelsSection, { catalog: emptyCatalog, transport, openProviderRequest: { providerId: catalog.providers[0].id, seq: 1 } }),
    ))
    expect((await screen.findByTestId('models-editing-provider')).textContent).toContain(catalog.providers[0].label)
    expect(screen.queryByTestId('models-add-provider-menu')).toBeNull()
  })
})

describe('ModelsSection — a landing a router\'s settings app asked for', () => {
  const WRITES = ['upsert', 'remove', 'setActive', 'setOrder', 'reset']

  it('lands once per request on an editor, the add menu, the custom form or the list, writing nothing, and keeps unsaved edits', async () => {
    // The harness's first provider is set up; its third is only offered by the add menu.
    const [setUp, , addable] = homeCatalog.providers
    const h = makeHomeHarness()
    const tree = (landingRequest: ModelsLandingRequest | null) =>
      createElement(
        SettingsBridgeContext.Provider,
        { value: h.bridge },
        createElement(ModelsSection, { catalog: homeCatalog, transport: h.transport, landingRequest }),
      )
    const view = render(tree(null))
    await screen.findByTestId('models-provider-list')

    view.rerender(tree({ seq: 1, target: { kind: 'definition', definition: addable.id } }))
    expect((await screen.findByTestId('models-editing-provider')).textContent).toContain(addable.label)
    fireEvent.click(screen.getByTestId('models-back-to-providers'))
    await screen.findByTestId('models-provider-list')
    expect(screen.queryByTestId(`models-provider-row-${addable.id}`)).toBeNull()

    view.rerender(tree({ seq: 2, target: { kind: 'provider', provider: setUp.id } }))
    expect((await screen.findByTestId('models-editing-provider')).textContent).toContain(setUp.label)
    fireEvent.click(screen.getByTestId('models-back-to-providers'))
    await screen.findByTestId('models-provider-list')
    // The same request again does not land again.
    view.rerender(tree({ seq: 2, target: { kind: 'provider', provider: setUp.id } }))
    expect(screen.queryByTestId('models-editing-provider')).toBeNull()

    view.rerender(tree({ seq: 3, target: { kind: 'addMenu' } }))
    await screen.findByTestId('models-add-custom-provider')

    view.rerender(tree({ seq: 4, target: { kind: 'custom' } }))
    expect(((await screen.findByTestId('custom-provider-base-url')) as HTMLInputElement).value).toBe('')

    view.rerender(tree({ seq: 5, target: { kind: 'home' } }))
    await screen.findByTestId('models-provider-list')

    // Unsaved edits in the open editor: the request is dropped and the edits stay.
    await openProviderSettings(CUSTOM_ID)
    fireEvent.change(await screen.findByTestId('custom-provider-name'), { target: { value: 'ABC Renamed' } })
    view.rerender(tree({ seq: 6, target: { kind: 'provider', provider: setUp.id } }))
    await act(async () => {})
    expect((screen.getByTestId('custom-provider-name') as HTMLInputElement).value).toBe('ABC Renamed')

    const actions = (h.bridge.request as unknown as BridgeRequestMock).mock.calls.map(([route]) => route.action)
    expect(actions.filter(action => WRITES.includes(action))).toEqual([])
  })
})
