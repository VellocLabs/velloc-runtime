// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { BrowserBridgeTransport } from '../../../browser/bridge/browserBridgeProtocol'
import type { BrowserLlmCatalog } from '../../../browser/bridge/protocol/nexus_llm'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ComposerEffortPicker, SessionEffortProvider } from '../../../browser/webview/ComposerEffortPicker'
import { ModelQuickPicker } from '../../../browser/webview/ModelQuickPicker'
import { ModelSharingContext } from '../../../browser/webview/modelSharing/useModelSharing'
import { SettingsBridgeContext, type NexusSettingsBridge } from '../../../browser/webview/nexusSettingsBridge'
import { ModelsSection } from '../../../browser/webview/settings/sections/ModelsSection'
import type { NexusProviderConfig } from '../../../settings/settingsTypes'
import { NOW, DAY, DOLLAR, SHARED_ID, fakeConnection, sharedProvider, sharing, show } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  __setUiChannelForTest(null)
})

const catalog = {
  providers: [{
    id: SHARED_ID, label: 'Sam', iconSvg: '', enabled: true, shared: { sharerName: 'Sam' },
    models: [{ id: 'acme-large', label: 'Acme Large', enabled: true }],
  }],
} as unknown as BrowserLlmCatalog

async function openModels(answers: Record<string, unknown> = {}) {
  let configs: Record<string, NexusProviderConfig> = { [SHARED_ID]: { source: 'shared', displayName: 'Sam' } }
  const asked: Array<[string, unknown]> = []
  const bridge = {
    request: async ({ action }: { action: string }, payload: { id?: string; config?: NexusProviderConfig }) => {
      asked.push([action, payload])
      if (action === 'upsert') configs = { ...configs, [payload.id!]: payload.config! }
      if (action === 'remove') configs = {}
      return action === 'list' ? { configs } : { ok: true, configs }
    },
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge
  const hostAsked: string[] = []
  const transport = {
    request: vi.fn(async ({ route }: { route: { action: string } }) => {
      hostAsked.push(route.action)
      return { ok: true, result: route.action === 'list' ? { providers: [] } : {} }
    }),
    subscribeEvents: () => () => {},
  } as unknown as BrowserBridgeTransport
  const conn = fakeConnection(sharing({ on: false }), answers)
  conn.publishShared(sharedProvider())
  await show(createElement(
    ModelSharingContext.Provider, { value: { conn, shown: false, open: () => {}, close: () => {} } },
    createElement(SettingsBridgeContext.Provider, { value: bridge }, createElement(ModelsSection, { catalog, transport })),
  ))
  return { conn, asked, hostAsked }
}
const press = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)) })
const openMenu = async () => {
  fireEvent.keyDown(await screen.findByTestId('models-add-provider'), { key: 'Enter' })
  await screen.findByTestId('models-add-custom-provider')
}

describe('shared models in Settings', () => {
  it('are a row of their own, and listing them asks nobody', async () => {
    const { conn, asked } = await openModels()
    const row = await screen.findByTestId(`models-provider-row-${SHARED_ID}`)
    expect(screen.getByTestId(`models-provider-kind-${SHARED_ID}`).textContent).toBe('Shared')
    expect(row.textContent).toContain('62% left today')
    expect(conn.asked).toEqual([])
    expect(asked.map(([action]) => action)).not.toContain('freshModelIds')
  })

  it('open a page with no key or address to fill in, and can be renamed', async () => {
    const { conn, asked } = await openModels()
    await screen.findByTestId(`models-provider-row-${SHARED_ID}`)
    await press(`models-provider-settings-${SHARED_ID}`)
    const page = screen.getByTestId('shared-provider-page')
    expect(page.querySelector('input[type="password"]')).toBeNull()
    expect(conn.asked).toEqual([['check', { id: SHARED_ID }]])
    fireEvent.change(screen.getByTestId('shared-provider-name'), { target: { value: 'Sam at work' } })
    await act(async () => { fireEvent.blur(screen.getByTestId('shared-provider-name')) })
    expect(asked).toContainEqual(['upsert', { id: SHARED_ID, config: { source: 'shared', displayName: 'Sam at work' } }])
  })

  it('are removed after a question that says what it means, without touching a key', async () => {
    const { asked, hostAsked } = await openModels()
    await screen.findByTestId(`models-provider-row-${SHARED_ID}`)
    await press(`models-provider-settings-${SHARED_ID}`)
    await press('shared-remove')
    expect(screen.getByRole('dialog').textContent).toContain("To use Sam's models again you will need a new invite.")
    expect(asked.map(([action]) => action)).not.toContain('remove')
    await press('models-provider-remove-confirm')
    await waitFor(() => expect(asked).toContainEqual(['remove', { id: SHARED_ID }]))
    expect(hostAsked).not.toContain('reset')
  })

  it('are added from the menu, and the page says when something is still missing', async () => {
    await openModels({
      preview: {
        ok: true, sharerName: 'Kim', modelNames: ['Acme Small'], modelCount: 1, perDay: DOLLAR, useBy: NOW + DAY, sharingEnds: NOW + 9 * DAY,
        nameNeeded: false, needsApproval: false, sameSharer: [],
      },
      add: { ok: true, id: 'shared.ffffffffffff', status: 'waiting' },
    })
    await openMenu()
    await press('models-add-shared')
    expect(screen.getByTestId('models-editing-provider').textContent).toContain('Use a shared model')
    await act(async () => { fireEvent.change(screen.getByTestId('shared-invite'), { target: { value: 'an invite' } }) })
    await press('shared-add-confirm')
    const said = await screen.findByTestId('custom-provider-added-notice')
    expect(said.textContent).toContain("Kim added. To finish, open it and choose Refresh while Kim's")
  })

  it('cannot be added off beta', async () => {
    __setUiChannelForTest('stable')
    await openModels()
    await openMenu()
    expect(screen.queryByTestId('models-add-shared')).toBeNull()
  })
})

it.each([true, false])('the effort control says why the higher levels are missing (capped: %s)', async effortCapped => {
  const [provider] = catalog.providers
  const capped = {
    providers: [{ ...provider!, models: [{ ...provider!.models[0]!, availableThinkingTiers: ['low', 'medium'], defaultThinkingTier: 'medium', effortCapped }] }],
  } as unknown as BrowserLlmCatalog
  await show(createElement(TooltipProvider, null, createElement(
    SessionEffortProvider,
    { value: { catalog: capped, selection: { providerId: SHARED_ID, modelId: 'acme-large', thinkingTier: 'medium' }, onSelect: () => {} } },
    createElement(ComposerEffortPicker),
  )))
  await press('composer-effort-trigger')
  const line = screen.queryByTestId('composer-effort-capped')
  expect(line?.textContent).toBe(effortCapped ? 'Sam does not offer effort above the recommended level.' : undefined)
  expect(screen.getByRole('radiogroup').getAttribute('aria-describedby')).toBe(line ? line.id : null)
})

it('the picker marks a shared provider and one that was just seen offline', async () => {
  const conn = fakeConnection(null)
  conn.publishShared(sharedProvider({ status: 'offline' }))
  await show(createElement(
    ModelSharingContext.Provider, { value: { conn, shown: false, open: () => {}, close: () => {} } },
    createElement(ModelQuickPicker, { catalog, selection: { providerId: SHARED_ID, modelId: 'acme-large' }, onSelect: () => {} }),
  ))
  expect(screen.getByTestId('nexus-model-picker-shared-badge').textContent).toBe('Shared')
  await press('nexus-model-picker-trigger')
  expect(screen.getByTestId(`nexus-provider-shared-badge-${SHARED_ID}`).textContent).toBe('Shared')
  expect(screen.getByTestId(`nexus-provider-offline-${SHARED_ID}`).textContent).toBe('Offline')
  expect(conn.asked).toEqual([])
})
