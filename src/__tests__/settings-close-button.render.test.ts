// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import type { BrowserLlmCatalog } from '../browser/bridge/protocol/nexus_llm'
import { SettingsBridgeContext, type NexusSettingsBridge } from '../browser/webview/nexusSettingsBridge'
import { SettingsScreen } from '../browser/webview/settings/SettingsScreen'
import { SettingsSubpageLayout } from '../browser/webview/settings/SettingsSubpageLayout'
import { NAV, type SettingsSectionId } from '../browser/webview/settings/settingsNav'
import { RuntimeCapabilitiesContext, type CapabilityQuery } from '../browser/webview/useCan'

/**
 * Every settings page, a provider's own page included, ends its title row
 * with one button that closes Settings as a whole (F-18). A settings page
 * shown anywhere else has none.
 */

const catalog: BrowserLlmCatalog = {
  providers: [
    {
      id: 'acme',
      label: 'Acme',
      iconSvg: '',
      enabled: true,
      defaultModelId: 'gpt-x',
      models: [{ id: 'gpt-x', label: 'GPT X', enabled: true }],
    },
  ],
}

const transport = {
  request: vi.fn(async () => ({
    ok: false,
    error: { code: 'NOT_IMPLEMENTED', message: 'not in this test' },
  })),
  subscribeEvents: () => () => {},
} as unknown as BrowserBridgeTransport

const settingsBridge = {
  request: async (route: { capability: string; action: string }) => {
    switch (`${route.capability}.${route.action}`) {
      case 'providers.list':
        return { configs: { acme: { hasApiKey: true } }, activeProviderId: 'acme' }
      case 'mcpSettings.list':
        return { servers: {} }
      default:
        return {}
    }
  },
  subscribeEvents: () => () => {},
} as unknown as NexusSettingsBridge

/** A connection without the provider list, which shows Session models as a page of its own. */
const withoutProviders: CapabilityQuery = { can: (cap: string) => cap !== 'providers' } as CapabilityQuery

function renderSettings(
  section: SettingsSectionId,
  {
    bridge = null,
    capabilities,
    ...props
  }: { bridge?: NexusSettingsBridge | null; capabilities?: CapabilityQuery } & Record<string, unknown> = {},
) {
  const onClose = vi.fn()
  let page: ReactNode = createElement(SettingsScreen, {
    section,
    onNavigate: () => {},
    onClose,
    catalog,
    transport,
    ...props,
  })
  page = createElement(SettingsBridgeContext.Provider, { value: bridge }, page)
  if (capabilities) page = createElement(RuntimeCapabilitiesContext.Provider, { value: capabilities }, page)
  render(page)
  return onClose
}

/** The page's one close button, in the row of the page's one title. */
function closeButton(): HTMLElement {
  const button = screen.getByTestId('settings-page-close')
  const title = screen.getByRole('heading', { level: 1 })
  const header = title.closest('header')!
  expect(header.contains(button)).toBe(true)
  expect(title.contains(button)).toBe(false)
  return button
}

afterEach(cleanup)

describe('the close button of a settings page', () => {
  it.each(NAV.map(entry => entry.id))('is on the %s page once, and closes Settings', id => {
    const onClose = renderSettings(id, id === 'sessionModels' ? { capabilities: withoutProviders } : {})
    expect(screen.getByTestId('nexus-settings').getAttribute('data-section')).toBe(id)
    const button = closeButton()
    expect(button.getAttribute('aria-label')).toBe('Close settings')
    expect(button.getAttribute('title')).toBe('Close settings')
    fireEvent.click(button)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stands right of the header actions', async () => {
    renderSettings('mcp', { bridge: settingsBridge })
    const add = await screen.findByTestId('mcp-add-server')
    const button = closeButton()
    expect(add.nextElementSibling).toBe(button)
    expect(button.nextElementSibling).toBeNull()
  })

  it('closes Settings as a whole from a provider page', async () => {
    const onClose = renderSettings('models', {
      bridge: settingsBridge,
      openProviderRequest: { providerId: 'acme', seq: 1 },
    })
    expect((await screen.findByTestId('models-editing-provider')).textContent).toBe('Acme')
    fireEvent.click(closeButton())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('models-editing-provider')).toBeTruthy()
  })

  it('is not on a settings page shown outside Settings', () => {
    render(
      createElement(SettingsSubpageLayout, {
        title: 'Page',
        actions: createElement('button', null, 'Add'),
        children: 'body',
      }),
    )
    expect(screen.queryByTestId('settings-page-close')).toBeNull()
  })

  it('is drawn by every settings file that draws a page title of its own', () => {
    const dir = join(__dirname, '../browser/webview/settings')
    const titled = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.tsx'))
      .map(file => [file, readFileSync(join(dir, file), 'utf8')] as const)
      .filter(([, source]) => source.includes('<h1'))
    expect(titled.length).toBeGreaterThan(1)
    for (const [file, source] of titled) expect(source, file).toContain('<SettingsCloseButton />')
  })
})
