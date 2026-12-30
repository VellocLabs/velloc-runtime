// @vitest-environment happy-dom
/** Settings → Models opened from a session that lacks a model, and the button that leads there (F-17). */
import { createElement as h } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BrowserLlmCatalog, BrowserLlmProvider } from '../browser/bridge/protocol/nexus_llm'
import { connectModelState, endConnect, noteKeyRejected, noteProven, requestConnect } from '../browser/webview/connectModel'
import type { NexusSettingsBridge } from '../browser/webview/nexusSettingsBridge'
import { ModelQuickPicker } from '../browser/webview/ModelQuickPicker'
import type { NexusProviderConfig } from '../settings/settingsTypes'
import { ModProviderEditor } from '../browser/webview/settings/sections/ModProviderEditor'
import { useConnectLanding, useConnectReport } from '../browser/webview/settings/sections/models/connectLanding'

const provider = (id: string) => ({ id, label: id, enabled: false, iconSvg: '', models: [] }) as unknown as BrowserLlmProvider
const loose = <V,>(value: unknown): V => value as V

function land(ready = true) {
  const actions = { edit: vi.fn(), menu: vi.fn() }
  const view = renderHook(({ isReady }) => useConnectLanding(isReady, [provider('keyed'), provider('other')], { current: actions }), {
    initialProps: { isReady: ready },
  })
  return { ...actions, ...view }
}

afterEach(() => {
  cleanup()
  act(() => { endConnect(); noteKeyRejected(null) })
})

describe('the Models page opened for a session without a model', () => {
  it('opens the add menu with the way that was asked for, or with none', () => {
    for (const way of ['subscription', 'keyOrLocal', 'more', null] as const) {
      act(() => requestConnect(way))
      const { edit, menu } = land()
      expect(menu.mock.calls).toEqual([[way]])
      expect(edit).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it('waits for the lists, opens once, and takes the provider that was named', () => {
    act(() => requestConnect('keyOrLocal', 'other'))
    const { edit, rerender } = land(false)
    expect(edit).not.toHaveBeenCalled()
    rerender({ isReady: true })
    rerender({ isReady: true })
    expect(edit.mock.calls).toEqual([['other']])
    expect(connectModelState().request).toBeNull()
    expect(connectModelState().returning).toBe(true)
  })

  it('tells a key that was turned down from a check that failed otherwise', () => {
    const { rerender } = renderHook(({ busy, failure }) => useConnectReport('keyed', busy, failure), {
      initialProps: { busy: true, failure: null as string | null },
    })
    expect(connectModelState().checking).toBe(true)
    rerender({ busy: false, failure: 'network_error' })
    expect(connectModelState()).toMatchObject({ checking: false, unproven: ['keyed'], rejected: null })
    rerender({ busy: false, failure: 'auth_forbidden' })
    expect(connectModelState().rejected, 'a key kept from the check may still chat').toBeNull()
    rerender({ busy: false, failure: 'auth_unauthorized' })
    expect(connectModelState().rejected).toBe('keyed')
  })

  it('remembers which providers failed their check until they pass one or Settings is left', () => {
    const { rerender, unmount } = renderHook(({ id, busy, failure }) => useConnectReport(id, busy, failure), {
      initialProps: { id: 'keyed', busy: false, failure: 'network_error' as string | null },
    })
    expect(connectModelState().unproven).toEqual(['keyed'])
    rerender({ id: 'other', busy: false, failure: 'network_error' })
    rerender({ id: 'other', busy: false, failure: null })
    expect(connectModelState().unproven, 'another provider was opened').toEqual(['keyed'])
    rerender({ id: 'slow', busy: true, failure: null })
    rerender({ id: '', busy: true, failure: null })
    rerender({ id: '', busy: false, failure: 'network_error' })
    expect(connectModelState().unproven, 'the answer came after the way back').toEqual(['keyed', 'slow'])
    unmount()
    expect(connectModelState().unproven, 'on another page of Settings').toEqual(['keyed', 'slow'])
    const again = renderHook(() => useConnectReport('keyed', true, null))
    expect(connectModelState().unproven).toEqual(['slow'])
    again.unmount()
    expect(connectModelState().unproven, 'left during its check').toEqual(['slow', 'keyed'])
    act(() => { noteProven('keyed', false); endConnect() })
    expect(connectModelState().unproven).toEqual([])
  })
})

it('does not count a provider as usable while the check of its key outlives the form', async () => {
  let answer: (result: { ok: boolean }) => void = () => {}
  const request = vi.fn((route: { action: string }) =>
    route.action === 'connect'
      ? new Promise(resolve => { answer = resolve })
      : Promise.resolve({ ok: true, options: {}, storedSensitive: [], configs: {}, families: [] }))
  const { unmount } = render(h(ModProviderEditor, {
    provider: loose<BrowserLlmProvider>({
      ...provider('mod.acme.main'),
      mod: { state: 'ready', plugin: 'acme', version: '1.0.0', configId: 'acme@inline', displayName: 'Acme AI', credentialMethods: ['apiKey'], secrets: [] },
    }),
    saved: undefined,
    bridge: loose<NexusSettingsBridge>({ request, subscribeEvents: () => () => {} }),
    onChanged: async () => {},
  }))
  fireEvent.change(await screen.findByTestId('mod-prompt-api_key'), { target: { value: 'sk-typed' } })
  fireEvent.submit(screen.getByTestId('mod-prompt-form'))
  await vi.waitFor(() => expect(request.mock.calls.some(([route]) => route.action === 'connect')).toBe(true))
  unmount()
  expect(connectModelState().unproven).toEqual(['mod.acme.main'])
  await act(async () => answer({ ok: true }))
  expect(connectModelState().unproven).toEqual([])
})

it('names the step on the model button while nothing can be picked, and goes there', () => {
  const toStep = vi.fn()
  const picker = (enabled: boolean) => h(ModelQuickPicker, {
    catalog: {
      providers: [{ ...provider('keyed'), enabled, defaultModelId: 'a', models: [{ id: 'a', label: 'A', enabled }] }],
    } as unknown as BrowserLlmCatalog,
    selection: null, onSelect: () => {}, onNoProviders: toStep, testIdPrefix: 'nexus',
  } as never)
  const { rerender } = render(picker(false))
  const button = screen.getByTestId('nexus-model-picker-trigger')
  expect(button.textContent).toBe('Connect a model')
  fireEvent.click(button)
  expect(toStep).toHaveBeenCalledTimes(1)
  rerender(picker(true))
  expect(button.textContent).toBe('Select model')
})
