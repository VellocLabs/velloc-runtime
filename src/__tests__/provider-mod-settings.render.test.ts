// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { ModelsSection } from '../browser/webview/settings/sections/ModelsSection'
import { SettingsBridgeContext } from '../browser/webview/nexusSettingsBridge'
import type { NexusSettingsBridge } from '../browser/webview/nexusSettingsBridge'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import type { BrowserLlmCatalog, BrowserLlmProvider } from '../browser/bridge/protocol/nexus_llm'
import { connectModelState } from '../browser/webview/connectModel'
import { I18nProvider } from '../browser/webview/i18n'
import type { NexusProviderConfig } from '../settings/settingsTypes'

/**
 * The Settings -> Models page for a provider a plugin adds, drawn from the
 * catalog row's `mod` field alone: its name, credential methods, prompts with
 * `when` rules, declared secrets and settings, and the plugin-missing state.
 * The bridge is a fake of the worker's `providers.*` actions.
 */

const ID = 'mod.acme.main'

function modRow(over: Partial<NonNullable<BrowserLlmProvider['mod']>> = {}, label = 'Acme'): BrowserLlmProvider {
  return {
    id: ID,
    label,
    iconSvg: '<svg viewBox="0 0 1 1"></svg>',
    enabled: false,
    models: [],
    mod: {
      state: 'ready',
      plugin: 'acme',
      version: '1.2.0',
      configId: 'acme@inline',
      displayName: { en: 'Acme AI', de: 'Acme KI' },
      credentialMethods: ['apiKey', 'anonymous', 'login'],
      secrets: [{ name: 'refresh_token', label: { en: 'Refresh token', de: 'Auffrischtoken' }, hint: { en: 'Optional' } }],
      settings: {
        region: {
          type: 'string',
          title: { en: 'Region', de: 'Region (de)' },
          description: { en: 'Where it runs' },
          options: ['us', 'eu'],
        },
      },
      prompts: [
        {
          type: 'select',
          key: 'plan',
          message: { en: 'Plan', de: 'Tarif' },
          options: [
            { label: { en: 'Free', de: 'Gratis' }, value: 'free' },
            { label: 'Team', value: 'team' },
          ],
        },
        {
          type: 'text',
          key: 'team_id',
          message: 'Team id',
          pattern: '^t-[0-9]+$',
          when: { key: 'plan', op: 'eq', value: 'team' },
        },
        { type: 'text', key: 'api_key', message: { en: 'Acme key', de: 'Acme-Schlüssel' }, secret: true },
      ],
      ...over,
    },
  }
}

function harness(
  initialConfigs: Record<string, NexusProviderConfig>,
  catalog: BrowserLlmCatalog,
  options: Record<string, unknown> = {},
  verifyResult: Record<string, unknown> = { ok: true, verifiedAtMs: 1 },
) {
  /** What the page asked to have checked and stored. */
  const connects: Array<NexusProviderConfig & { id: string; options?: Record<string, unknown> }> = []
  let configs = { ...initialConfigs }
  const upserts: NexusProviderConfig[] = []
  const optionWrites: Array<Record<string, unknown>> = []
  const removes: string[] = []
  // The plugin's stored options, as `setModOptions` leaves them.
  let stored: Record<string, unknown> = { ...options }
  const bridge = {
    request: vi.fn(async (route: { action: string }, payload: Record<string, unknown>) => {
      switch (route.action) {
        case 'list':
          return { configs, activeProviderId: undefined }
        case 'upsert': {
          const config = payload.config as NexusProviderConfig
          upserts.push(config)
          // The worker's redacted view: a key as `hasApiKey`, secrets as names.
          const { apiKey, secrets, ...rest } = config
          const prev = configs[payload.id as string] ?? {}
          const names = [...new Set([...(prev.storedSecrets ?? []), ...Object.keys(secrets ?? {})])]
          configs = {
            ...configs,
            [payload.id as string]: {
              ...rest,
              ...(apiKey || prev.hasApiKey ? { hasApiKey: true } : {}),
              ...(names.length > 0 ? { storedSecrets: names } : {}),
            },
          }
          return { ok: true, configs }
        }
        case 'modOptions':
          return { ok: true, options: stored, storedSensitive: [] }
        case 'setModOptions': {
          optionWrites.push(payload)
          const owned = new Set(payload.owned as string[])
          stored = {
            ...Object.fromEntries(Object.entries(stored).filter(([name]) => !owned.has(name))),
            ...(payload.values as Record<string, unknown>),
          }
          return { ok: true }
        }
        case 'remove': {
          removes.push(payload.id as string)
          const { [payload.id as string]: _gone, ...rest } = configs
          configs = rest
          return { ok: true, configs }
        }
        case 'connect': {
          connects.push(payload as never)
          if (verifyResult.ok) {
            const { id, secrets, options } = connects.at(-1)!
            const names = [...new Set([...(configs[id]?.storedSecrets ?? []), ...Object.keys(secrets ?? {})])]
            configs = { ...configs, [id]: { source: 'mod', ...configs[id], hasApiKey: true, ...(names.length > 0 ? { storedSecrets: names } : {}) } }
            stored = { ...stored, ...(options?.values as Record<string, unknown> | undefined) }
          }
          return verifyResult
        }
        case 'modelFamilies':
          return { ok: true, families: [] }
        default:
          return {}
      }
    }),
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge
  const transport = {
    request: vi.fn(async () => ({ ok: true, result: { providers: [] } })),
    subscribeEvents: () => () => {},
  } as unknown as BrowserBridgeTransport
  return { bridge, transport, upserts, optionWrites, removes, connects, catalog }
}

function mount(h: ReturnType<typeof harness>, locale = 'en') {
  render(
    createElement(
      I18nProvider,
      { locale },
      createElement(
        SettingsBridgeContext.Provider,
        { value: h.bridge },
        createElement(ModelsSection, { catalog: h.catalog, transport: h.transport }),
      ),
    ),
  )
}

afterEach(() => {
  cleanup()
  ;(globalThis as { __nexusUnsavedEdits?: number }).__nexusUnsavedEdits = 0
})

const withRow = (row: BrowserLlmProvider): BrowserLlmCatalog => ({ providers: [row] })

async function openFromAddMenu() {
  fireEvent.keyDown(await screen.findByTestId('models-add-provider'), { key: 'Enter' })
  fireEvent.click(await screen.findByTestId(`models-provider-select-option-${ID}`))
}

describe('Add provider menu', () => {
  it('lists a plugin\'s provider by the vendor name in the person\'s language, with those that take a key', async () => {
    mount(harness({}, withRow(modRow())), 'de')
    fireEvent.keyDown(await screen.findByTestId('models-add-provider'), { key: 'Enter' })
    const item = await screen.findByTestId(`models-provider-select-option-${ID}`)
    expect(item.textContent).toContain('Acme KI')
    expect(screen.getByTestId('models-add-group-keyOrLocal').contains(item)).toBe(true)
  })

  it('does not list a provider whose plugin is missing (it has no way to be added)', async () => {
    mount(harness({}, withRow(modRow({ state: 'plugin-missing' }))))
    fireEvent.keyDown(await screen.findByTestId('models-add-provider'), { key: 'Enter' })
    await screen.findByTestId('models-add-custom-provider')
    expect(screen.queryByTestId(`models-provider-select-option-${ID}`)).toBeNull()
  })
})

describe('credentials form', () => {
  it('shows the methods, hides a prompt until its when rule holds, and validates the pattern', async () => {
    const h = harness({ [ID]: { source: 'mod', modVersion: '1.2.0', account: 'zed' } }, withRow(modRow()))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    expect(await screen.findByTestId('mod-provider-editor')).toBeTruthy()
    expect(screen.getByTestId('models-editing-provider').textContent).toContain('Acme AI')
    for (const m of ['apiKey', 'anonymous', 'login']) expect(screen.getByTestId(`mod-method-${m}`)).toBeTruthy()
    expect(screen.getByTestId('mod-provider-origin').textContent).toContain('acme')

    // team_id waits for plan = team.
    expect(screen.queryByTestId('mod-prompt-team_id')).toBeNull()
    fireEvent.change(screen.getByTestId('mod-prompt-plan'), { target: { value: 'team' } })
    const teamId = await screen.findByTestId('mod-prompt-team_id')
    fireEvent.change(teamId, { target: { value: 'nope' } })
    fireEvent.change(screen.getByTestId('mod-prompt-api_key'), { target: { value: 'sk-1' } })
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
    expect((await screen.findByTestId('mod-prompt-team_id-error')).textContent).toContain('format')
    expect(h.upserts).toHaveLength(0)

    // Back to a plan that has no team id: the prompt goes away again.
    fireEvent.change(screen.getByTestId('mod-prompt-plan'), { target: { value: 'free' } })
    await waitFor(() => expect(screen.queryByTestId('mod-prompt-team_id')).toBeNull())
  })

  it('hands the key and what was entered with it over in one request', async () => {
    const h = harness({ [ID]: { source: 'mod', modVersion: '1.2.0', account: 'zed' } }, withRow(modRow()))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.change(await screen.findByTestId('mod-prompt-plan'), { target: { value: 'free' } })
    const key = screen.getByTestId('mod-prompt-api_key') as HTMLInputElement
    expect(key.type).toBe('password')
    fireEvent.change(key, { target: { value: ' sk-live ' } })
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
    await waitFor(() => expect(h.connects).toHaveLength(1))
    // The non-secret answer is a plugin option; the key is not.
    expect(h.connects[0]).toMatchObject({
      id: ID,
      apiKey: 'sk-live',
      options: { plugin: 'acme@inline', values: { 'signin.plan': 'free' } },
    })
    expect(JSON.stringify(h.connects[0]!.options)).not.toContain('sk-live')
    expect([h.upserts, h.optionWrites], 'nothing is written before the check').toEqual([[], []])
    await waitFor(() => expect(screen.getByTestId('mod-prompt-api_key-saved')).toBeTruthy())
  })

  it('a provider that declares no prompts shows the one key field', async () => {
    const h = harness({ [ID]: { source: 'mod', account: 'zed' } }, withRow(modRow({ prompts: [], credentialMethods: ['apiKey'] })))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.change(await screen.findByTestId('mod-prompt-api_key'), { target: { value: 'sk-x' } })
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
    await waitFor(() => expect(h.connects).toHaveLength(1))
    expect(h.connects[0]).toEqual({ id: ID, apiKey: 'sk-x' })
    // One method: no selector.
    expect(screen.queryByTestId('mod-method-group')).toBeNull()
  })

  it('anonymous is an explicit choice stored as the provider being on with no key', async () => {
    const h = harness({ [ID]: { source: 'mod', modVersion: '1.2.0', account: 'zed' } }, withRow(modRow()))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.click(await screen.findByTestId('mod-method-anonymous'))
    fireEvent.click(await screen.findByTestId('mod-anonymous-use'))
    await waitFor(() => expect(h.upserts).toHaveLength(1))
    expect(h.upserts[0]).toMatchObject({ source: 'mod', modVersion: '1.2.0', account: 'zed', credentialMode: 'anonymous' })
    expect(h.upserts[0]!.apiKey).toBeUndefined()
    await screen.findByTestId('mod-anonymous-on')
  })

  it('a login method whose stored sign-in holds no token offers Sign in again, and starts nothing by itself', async () => {
    // The account is stored but the declared `refresh_token` is not: the sign-in ended.
    const h = harness({ [ID]: { source: 'mod', account: 'zed' } }, withRow(modRow()))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.click(await screen.findByTestId('mod-method-login'))
    const signIn = (await screen.findByTestId('mod-login-signin')) as HTMLButtonElement
    expect(signIn.disabled).toBe(false)
    expect(signIn.textContent).toContain('Sign in again')
    expect(screen.getByTestId('mod-login-ended').textContent).toContain('has ended')
    expect(h.upserts).toHaveLength(0)
  })

  it('writes a declared secret on its own, against the stored entry', async () => {
    const h = harness({ [ID]: { source: 'mod', modVersion: '1.2.0', account: 'zed' } }, withRow(modRow()))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    const input = await screen.findByTestId('models-secret-refresh_token-input')
    expect((input as HTMLInputElement).type).toBe('password')
    expect(screen.getByTestId('models-secret-refresh_token').textContent).toContain('Refresh token')
    fireEvent.change(input, { target: { value: 'rt-1' } })
    // One Save for the whole form; an untouched key row writes nothing of its own.
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
    await waitFor(() => expect(h.upserts).toHaveLength(1))
    expect(h.upserts[0]).toEqual({ secrets: { refresh_token: 'rt-1' } })
  })

  it('a stored secret is removed with an icon button, staged until Save, and Keep undoes it', async () => {
    const h = harness({ [ID]: { source: 'mod', modVersion: '1.2.0', hasApiKey: true, storedSecrets: ['refresh_token'] } }, withRow(modRow()))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    const remove = await screen.findByTestId('models-secret-refresh_token-remove')
    // An icon, named for the credential it removes: no visible word.
    expect(remove.textContent).toBe('')
    expect(remove.getAttribute('aria-label')).toBe('Remove the saved Refresh token')
    expect(remove.querySelector('svg')).not.toBeNull()
    fireEvent.click(remove)
    const keep = await screen.findByTestId('models-secret-refresh_token-keep')
    expect(keep.getAttribute('aria-label')).toBe('Keep the saved Refresh token')
    expect(h.upserts).toHaveLength(0)
    fireEvent.click(keep)
    expect((await screen.findByTestId('mod-credentials-save') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(await screen.findByTestId('models-secret-refresh_token-remove'))
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
    await waitFor(() => expect(h.upserts).toHaveLength(1))
    expect(h.upserts[0]!.secrets).toEqual({ refresh_token: '' })
  })

  it('draws the declared settings with the vendor text and stores them per plugin', async () => {
    const h = harness({ [ID]: { source: 'mod', account: 'zed' } }, withRow(modRow()), { region: 'eu' })
    mount(h, 'de')
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    const select = (await screen.findByTestId('mod-option-acme-region')) as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('eu'))
    expect(screen.getByTestId('mod-option-acme-region-row').textContent).toContain('Region (de)')
    fireEvent.change(select, { target: { value: 'us' } })
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
    await waitFor(() => expect(h.optionWrites).toHaveLength(1))
    expect(h.optionWrites[0]).toEqual({
      plugin: 'acme@inline',
      owned: ['region'],
      values: { region: 'us' },
    })
  })

  it('picks the vendor text by the person\'s locale', async () => {
    const h = harness({ [ID]: { source: 'mod', account: 'zed' } }, withRow(modRow()))
    mount(h, 'de')
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    expect((await screen.findByTestId('mod-prompt-plan-row')).textContent).toContain('Tarif')
    expect(screen.getByTestId('mod-prompt-api_key-row').textContent).toContain('Acme-Schlüssel')
    expect(screen.getByTestId('models-editing-provider').textContent).toContain('Acme KI')
  })
})

describe('plugin missing', () => {
  it('shows the kept config and an explanation, and offers nothing to edit', async () => {
    const row = modRow({ state: 'plugin-missing', version: '1.2.0' }, 'mod.acme.main')
    // A missing row carries no manifest fields.
    row.mod = { state: 'plugin-missing', version: '1.2.0' }
    const h = harness(
      { [ID]: { source: 'mod', modVersion: '1.2.0', account: 'zed', hasApiKey: true } },
      withRow(row),
    )
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    const panel = await screen.findByTestId('mod-provider-missing')
    expect(panel.textContent).toContain('Plugin missing')
    expect(panel.textContent).toContain('is not installed')
    expect(screen.getByTestId('mod-provider-missing-kept').textContent).toContain('An API key is saved.')
    expect(screen.getByTestId('mod-provider-missing-kept').textContent).toContain('zed')
    expect(screen.queryByTestId('mod-prompt-form')).toBeNull()
    expect(screen.queryByTestId('mod-credentials-save')).toBeNull()
    expect(screen.queryByTestId('models-api-key')).toBeNull()
  })
})

describe('verify after saving, and the model picks', () => {
  const save = async (h: ReturnType<typeof harness>) => {
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.change(await screen.findByTestId('mod-prompt-plan'), { target: { value: 'free' } })
    fireEvent.change(screen.getByTestId('mod-prompt-api_key'), { target: { value: 'sk-1' } })
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
  }

  it('checks the saved key and, when it works, offers Add models', async () => {
    const h = harness({ [ID]: { source: 'mod', modVersion: '1.2.0', account: 'zed', storedSecrets: ['refresh_token'] } }, withRow(modRow()))
    await save(h)
    await waitFor(() => expect(h.connects.map(c => c.id)).toEqual([ID]))
    await screen.findByTestId('mod-prompt-saved')
    expect(screen.getByTestId('mod-provider-status').textContent).toBe('Connected')
    expect(screen.queryByTestId('mod-verify-failed')).toBeNull()
    expect(await screen.findByTestId('model-entries-add')).toBeTruthy()
  })

  it('a key that fails the check reads as failed, not connected, and offers no models', async () => {
    const h = harness(
      { [ID]: { source: 'mod', modVersion: '1.2.0', account: 'zed' } },
      withRow(modRow()),
      {},
      { ok: false, errorCode: 'auth_unauthorized', message: 'no', kept: false },
    )
    await save(h)
    const failed = await screen.findByTestId('mod-verify-failed')
    expect(failed.textContent).toBe('Unauthorized - check your API key')
    expect(screen.getByTestId('mod-provider-status').textContent).toBe('Failed')
    expect(screen.queryByTestId('mod-prompt-saved')).toBeNull()
    expect(screen.queryByTestId('model-entries-add')).toBeNull()
    expect((screen.getByTestId('mod-prompt-api_key') as HTMLInputElement).value, 'there to be corrected').toBe('sk-1')
    expect([h.upserts, h.optionWrites, h.removes]).toEqual([[], [], []])
    // The stored sign-in was never touched: the error goes with the key.
    fireEvent.change(screen.getByTestId('mod-prompt-api_key'), { target: { value: '' } })
    expect(screen.getByTestId('mod-provider-status').textContent).not.toBe('Failed')
    expect(screen.queryByTestId('mod-verify-failed')).toBeNull()
  })

  it('the anonymous choice has nothing to check', async () => {
    const h = harness({ [ID]: { source: 'mod', modVersion: '1.2.0', account: 'zed', storedSecrets: ['refresh_token'] } }, withRow(modRow()))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.click(await screen.findByTestId('mod-method-anonymous'))
    fireEvent.click(await screen.findByTestId('mod-anonymous-use'))
    await screen.findByTestId('mod-anonymous-on')
    expect(h.connects).toHaveLength(0)
    expect(await screen.findByTestId('model-entries-add')).toBeTruthy()
  })

  it('a provider with no connection yet offers no model list', async () => {
    const h = harness({}, withRow(modRow()))
    mount(h)
    await openFromAddMenu()
    await screen.findByTestId('mod-provider-editor')
    expect(screen.queryByTestId('model-entries-add')).toBeNull()
  })
})

describe('reset connection', () => {
  it('removes the entry and the options the provider owns, and leaves a fresh form on the page', async () => {
    const h = harness(
      { [ID]: { source: 'mod', modVersion: '1.2.0', hasApiKey: true, storedSecrets: ['refresh_token'] } },
      withRow(modRow({ credentialMethods: ['apiKey'] })),
      { region: 'eu', 'signin.plan': 'free', greeting: 'kept: the plugin owns it' },
    )
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    expect(await screen.findByTestId('mod-prompt-api_key-saved')).toBeTruthy()
    await waitFor(() => expect((screen.getByTestId('mod-option-acme-region') as HTMLSelectElement).value).toBe('eu'))
    fireEvent.change(screen.getByTestId('mod-prompt-api_key'), { target: { value: 'typed, never saved' } })

    fireEvent.click(await screen.findByTestId('mod-reset-connection'))
    // Nothing goes before the confirmation.
    expect(h.removes).toEqual([])
    fireEvent.click(await screen.findByTestId('mod-reset-confirm'))

    await waitFor(() => expect(h.removes).toEqual([ID]))
    await waitFor(() =>
      expect(h.optionWrites.at(-1)).toEqual({
        plugin: 'acme@inline',
        owned: ['region', 'signin.plan', 'signin.team_id'],
        values: {},
      }),
    )
    expect(h.upserts).toHaveLength(0)
    // The page stays, as a fresh pick from the Add menu: nothing saved,
    // nothing typed, nothing left to reset.
    await waitFor(() => expect(screen.queryByTestId('mod-prompt-api_key-saved')).toBeNull())
    expect(screen.getByTestId('mod-provider-editor')).toBeTruthy()
    expect((screen.getByTestId('mod-prompt-api_key') as HTMLInputElement).value).toBe('')
    expect(screen.queryByTestId('models-secret-refresh_token-saved')).toBeNull()
    await waitFor(() => expect((screen.getByTestId('mod-option-acme-region') as HTMLSelectElement).value).toBe(''))
    await waitFor(() => expect(screen.queryByTestId('mod-reset-connection')).toBeNull())
  })

  it.each([{ ok: true, verifiedAtMs: 1 }, { ok: false, errorCode: 'system_unexpected', kept: false }])('leaves nothing of a check that answers after it: %o', async answer => {
    const h = harness({ [ID]: { source: 'mod', hasApiKey: true } }, withRow(modRow({ credentialMethods: ['apiKey'] })))
    const request = vi.mocked(h.bridge.request)
    const passThrough = request.getMockImplementation()!
    let release: ((answer: unknown) => void) | undefined
    request.mockImplementation(((route: never, payload: never) =>
      (route as { action: string }).action === 'connect'
        ? new Promise(resolve => { release = resolve })
        : passThrough(route, payload)) as never)
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.change(await screen.findByTestId('mod-prompt-plan'), { target: { value: 'free' } })
    fireEvent.change(await screen.findByTestId('mod-prompt-api_key'), { target: { value: 'sk-1' } })
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
    await waitFor(() => expect(release).toBeDefined())
    const before = connectModelState().connected
    fireEvent.click(screen.getByTestId('mod-reset-connection'))
    fireEvent.click(await screen.findByTestId('mod-reset-confirm'))
    await waitFor(() => expect(h.removes).toEqual([ID]))
    await act(async () => release!(answer))
    await waitFor(() => expect(screen.queryByTestId('mod-reset-connection')).toBeNull())
    expect(screen.queryByTestId('mod-verify-failed')).toBeNull()
    expect(connectModelState().connected, 'not announced').toBe(before)
  })

  it('is not offered on a fresh pick, with nothing stored', async () => {
    mount(harness({}, withRow(modRow())))
    await openFromAddMenu()
    await screen.findByTestId('mod-provider-editor')
    expect(screen.queryByTestId('mod-reset-connection')).toBeNull()
  })

  it('cancelling the confirmation writes nothing', async () => {
    const h = harness({ [ID]: { source: 'mod', hasApiKey: true } }, withRow(modRow({ credentialMethods: ['apiKey'] })))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.click(await screen.findByTestId('mod-reset-connection'))
    fireEvent.click(await screen.findByText('Cancel'))
    await waitFor(() => expect(screen.queryByTestId('mod-reset-confirm')).toBeNull())
    expect(h.removes).toEqual([])
    expect(h.optionWrites).toEqual([])
    expect(screen.getByTestId('mod-prompt-api_key-saved')).toBeTruthy()
  })
})

const keyOnly = () =>
  modRow({
    credentialMethods: ['apiKey'],
    secrets: [],
    settings: undefined,
    prompts: [{ type: 'text', key: 'api_key', message: { en: 'Acme key' }, placeholder: { en: 'Paste the Acme key' }, secret: true }],
  })

describe('a provider whose form is only its key', () => {
  it('draws the key as the built-in providers do: "API key" above one field, the vendor placeholder until one is stored', async () => {
    const h = harness({ [ID]: { source: 'mod', account: 'zed' } }, withRow(keyOnly()))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    const row = await screen.findByTestId('mod-prompt-api_key-row')
    expect(row.textContent).toContain('API key')
    expect(row.textContent).not.toContain('Acme key')
    // Not a card row: no label beside the field, the label row above it.
    expect(screen.getByTestId('mod-prompt-form').querySelector('label[for="mod-prompt-api_key"]')).toBeNull()
    const input = screen.getByTestId('mod-prompt-api_key') as HTMLInputElement
    expect(input.getAttribute('aria-label')).toBe('API key')
    expect(input.placeholder).toBe('Paste the Acme key')
    expect(screen.queryByTestId('mod-prompt-api_key-saved')).toBeNull()
    fireEvent.change(input, { target: { value: 'sk-1' } })
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
    await waitFor(() => expect(h.connects).toHaveLength(1))
    expect(h.connects[0]).toMatchObject({ apiKey: 'sk-1' })
  })

  it('a key with settings keeps the option rows, before and after the settings load', async () => {
    const h = harness({ [ID]: { source: 'mod', account: 'zed' } }, withRow(modRow({ credentialMethods: ['apiKey'], secrets: [], prompts: undefined })))
    let releaseOptions = () => {}
    const held = new Promise<void>((resolve) => { releaseOptions = resolve })
    const request = h.bridge.request.bind(h.bridge)
    vi.mocked(h.bridge).request = vi.fn(async (route: { action: string }, payload: Record<string, unknown>) => {
      if (route.action === 'modOptions') await held
      return request(route as never, payload as never)
    }) as never
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    await screen.findByTestId('mod-prompt-api_key-row')
    const sideLabel = () => screen.getByTestId('mod-prompt-form').querySelector('label[for="mod-prompt-api_key"]')
    expect(screen.queryByTestId('mod-option-acme-region')).toBeNull()
    expect(sideLabel()).not.toBeNull()
    releaseOptions()
    await screen.findByTestId('mod-option-acme-region')
    expect(sideLabel()).not.toBeNull()
    expect(screen.queryByTestId('mod-prompt-api_key-saved')).toBeNull()
  })

  it('a stored key reads Saved, with the replace placeholder', async () => {
    const h = harness({ [ID]: { source: 'mod', hasApiKey: true } }, withRow(keyOnly()))
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    expect((await screen.findByTestId('mod-prompt-api_key-saved')).textContent).toContain('Saved')
    expect((screen.getByTestId('mod-prompt-api_key') as HTMLInputElement).placeholder)
      .toBe('Enter a new key to replace the saved key')
  })
})

describe('status card', () => {
  it('sits after the form, with the model count and the plugin it comes from', async () => {
    const h = harness(
      {
        [ID]: {
          source: 'mod',
          modVersion: '1.2.0',
          hasApiKey: true,
          modelEntries: [{ family: 'a', version: 'latest' }, { family: 'b', version: 'latest' }],
        },
      },
      withRow(modRow()),
    )
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    const card = await screen.findByTestId('mod-provider-status-card')
    const form = screen.getByTestId('mod-prompt-form')
    expect(form.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(card.contains(screen.getByTestId('mod-provider-status'))).toBe(true)
    expect(screen.getByTestId('mod-provider-status').textContent).toBe('Connected')
    expect(screen.getByTestId('mod-provider-model-count').textContent).toBe('2 models available')
    expect(card.contains(screen.getByTestId('mod-provider-origin'))).toBe(true)
    expect(screen.getByTestId('mod-provider-origin').textContent).toBe('From the plugin acme (version 1.2.0)')
  })

  it('a key that fails the check shows the failure in the card, and no model count', async () => {
    const h = harness({ [ID]: { source: 'mod', account: 'zed' } }, withRow(keyOnly()), {}, { ok: false, errorCode: 'auth_unauthorized', message: 'no', kept: false })
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.change(await screen.findByTestId('mod-prompt-api_key'), { target: { value: 'sk-bad' } })
    fireEvent.click(screen.getByTestId('mod-credentials-save'))
    const failed = await screen.findByTestId('mod-verify-failed')
    expect(screen.getByTestId('mod-provider-status-card').contains(failed)).toBe(true)
    expect(screen.getByTestId('mod-provider-status').textContent).toBe('Failed')
    expect(screen.queryByTestId('mod-provider-model-count')).toBeNull()
  })
})

describe('a provider whose only method is keyless', () => {
  const keylessOnly = () => withRow(modRow({ credentialMethods: ['anonymous'], prompts: [], secrets: [], settings: {} }))

  it('is turned on when picked from the Add menu, with no button to press', async () => {
    const h = harness({}, keylessOnly())
    mount(h)
    await openFromAddMenu()
    await screen.findByTestId('mod-anonymous-on')
    expect(h.upserts).toHaveLength(1)
    expect(h.upserts[0]).toMatchObject({ source: 'mod', modVersion: '1.2.0', credentialMode: 'anonymous' })
    expect(screen.queryByTestId('mod-anonymous-use')).toBeNull()
    expect(screen.queryByTestId('mod-method-group')).toBeNull()
  })

  it('is not written again when it is already on', async () => {
    const h = harness({ [ID]: { source: 'mod', modVersion: '1.2.0', credentialMode: 'anonymous' } }, keylessOnly())
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    await screen.findByTestId('mod-anonymous-on')
    expect(h.upserts).toHaveLength(0)
    expect(screen.queryByTestId('mod-anonymous-use')).toBeNull()
  })

  it('a reset is not undone in the background; adding it again turns it on again', async () => {
    const h = harness({ [ID]: { source: 'mod', modVersion: '1.2.0', credentialMode: 'anonymous' } }, keylessOnly())
    mount(h)
    fireEvent.click(await screen.findByTestId(`models-provider-settings-${ID}`))
    fireEvent.click(await screen.findByTestId('mod-reset-connection'))
    fireEvent.click(await screen.findByTestId('mod-reset-confirm'))
    await waitFor(() => expect(h.removes).toEqual([ID]))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(h.upserts).toHaveLength(0)
    cleanup()
    mount(h)
    await openFromAddMenu()
    await screen.findByTestId('mod-anonymous-on')
    expect(h.upserts).toHaveLength(1)
    expect(h.upserts[0]).toMatchObject({ source: 'mod', modVersion: '1.2.0', credentialMode: 'anonymous' })
  })

  it('a failed save shows the error and offers the button to try again', async () => {
    const h = harness({}, keylessOnly())
    const pass = h.bridge.request
    let fail = true
    ;(h.bridge as { request: unknown }).request = vi.fn(async (route: { action: string }, payload: Record<string, unknown>) => {
      if (route.action === 'upsert' && fail) throw new Error('disk full')
      return pass(route as never, payload as never)
    })
    mount(h)
    await openFromAddMenu()
    expect((await screen.findByTestId('mod-anonymous-failed')).textContent).toContain('disk full')
    fail = false
    fireEvent.click(await screen.findByTestId('mod-anonymous-use'))
    await screen.findByTestId('mod-anonymous-on')
    expect(screen.queryByTestId('mod-anonymous-failed')).toBeNull()
  })

  it('the auto-on applies to the next keyless provider opened in the same editor', async () => {
    const first = keylessOnly().providers[0]!;
    const second: BrowserLlmProvider = {
      ...first,
      id: 'mod.acme.second',
      label: 'Second',
      mod: { ...first.mod!, version: '2.0.0', displayName: { en: 'Second' } },
    };
    const h = harness({}, { providers: [first, second] });
    const tree = (providerId: string, seq: number) =>
      createElement(
        I18nProvider,
        { locale: 'en' },
        createElement(
          SettingsBridgeContext.Provider,
          { value: h.bridge },
          createElement(ModelsSection, {
            catalog: { providers: [first, second] },
            transport: h.transport,
            openProviderRequest: { providerId, seq },
          }),
        ),
      );
    const view = render(tree(ID, 1));
    await waitFor(() => expect(h.upserts.map(config => config.modVersion)).toEqual(['1.2.0']));
    view.rerender(tree(second.id, 2));
    await waitFor(() => expect(h.upserts.map(config => config.modVersion)).toEqual(['1.2.0', '2.0.0']));
    await screen.findByTestId('mod-anonymous-on');
    expect(screen.queryByTestId('mod-anonymous-use')).toBeNull();
  });

  it('a provider offering a key as well still asks for the keyless choice', async () => {
    const h = harness({}, withRow(modRow()))
    mount(h)
    await openFromAddMenu()
    fireEvent.click(await screen.findByTestId('mod-method-anonymous'))
    await screen.findByTestId('mod-anonymous-use')
    expect(h.upserts).toHaveLength(0)
  })
})
