// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { ShellGuardSection } from '../browser/webview/settings/sections/ShellGuardSection'
import { SettingsBridgeContext } from '../browser/webview/nexusSettingsBridge'
import type { NexusSettingsBridge } from '../browser/webview/nexusSettingsBridge'
import type { ShellGuardFieldPatch, ShellGuardValues } from '../browser/bridge/protocol'
import { GUARD_ECOSYSTEMS } from '../shellGuard/guardDefaults'

/**
 * ShellGuardSection render (F-45 G22, G31): the switch, the user's folders and
 * the defaults by ecosystem each write one sparse `shellGuard.setField` patch,
 * and a folder not in rule form is refused before it reaches the bridge.
 */

function initialValues(): ShellGuardValues {
  return {
    enabled: true,
    allowWrite: ['D:\\builds'],
    defaults: GUARD_ECOSYSTEMS.map(ecosystem => ({
      ecosystem,
      on: true,
      folders: ecosystem === 'node' ? ['C:\\Users\\ada\\AppData\\Local\\npm-cache'] : [],
    })),
  }
}

function makeBridge(opts: { failSetField?: boolean } = {}) {
  let values = initialValues()
  const patches: ShellGuardFieldPatch[] = []
  const bridge = {
    request: vi.fn(async (route: { action: string }, payload: { patch?: ShellGuardFieldPatch }) => {
      if (route.action === 'snapshot') return { values: structuredClone(values) }
      const patch = payload.patch ?? {}
      patches.push(patch)
      if (opts.failSetField) throw new Error('shellGuard_handler_error: disk full')
      if (patch.enabled !== undefined) values = { ...values, enabled: patch.enabled !== false }
      if (patch.allowWrite !== undefined) values = { ...values, allowWrite: patch.allowWrite ?? [] }
      if (patch.defaults) {
        values = {
          ...values,
          defaults: values.defaults.map(group =>
            group.ecosystem in patch.defaults! ? { ...group, on: patch.defaults![group.ecosystem]! } : group,
          ),
        }
      }
      return { ok: true, values: structuredClone(values) }
    }),
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge
  return { bridge, patches }
}

function renderSection(bridge: NexusSettingsBridge) {
  return render(createElement(SettingsBridgeContext.Provider, { value: bridge }, createElement(ShellGuardSection)))
}

afterEach(() => {
  cleanup()
})

describe('ShellGuardSection', () => {
  it('shows the switch, the user folders and every ecosystem with its folders', async () => {
    const { bridge } = makeBridge()
    renderSection(bridge)
    expect((await screen.findByTestId('shell-guard-enabled')).getAttribute('aria-checked')).toBe('true')
    expect(screen.getAllByTestId('shell-guard-allow-write-row')).toHaveLength(1)
    expect(screen.getByText('D:\\builds')).toBeTruthy()
    for (const ecosystem of GUARD_ECOSYSTEMS) {
      expect(screen.getByTestId(`shell-guard-default-${ecosystem}`)).toBeTruthy()
    }
    expect(screen.getByText('C:\\Users\\ada\\AppData\\Local\\npm-cache')).toBeTruthy()
  })

  it('turning the guard off writes enabled: false', async () => {
    const { bridge, patches } = makeBridge()
    renderSection(bridge)
    fireEvent.click(await screen.findByTestId('shell-guard-enabled'))
    await waitFor(() => expect(patches).toEqual([{ enabled: false }]))
    expect(screen.getByTestId('shell-guard-enabled').getAttribute('aria-checked')).toBe('false')
  })

  it('turning an ecosystem off writes only its switch', async () => {
    const { bridge, patches } = makeBridge()
    renderSection(bridge)
    fireEvent.click(await screen.findByTestId('shell-guard-default-node'))
    await waitFor(() => expect(patches).toEqual([{ defaults: { node: false } }]))
  })

  it('adds and removes a folder of the user', async () => {
    const { bridge, patches } = makeBridge()
    renderSection(bridge)
    const input = await screen.findByTestId('shell-guard-allow-write-input')
    fireEvent.change(input, { target: { value: ' E:\\cache ' } })
    fireEvent.click(screen.getByTestId('shell-guard-allow-write-add'))
    await waitFor(() => expect(patches).toEqual([{ allowWrite: ['D:\\builds', 'E:\\cache'] }]))
    fireEvent.click(screen.getByRole('button', { name: 'Remove D:\\builds' }))
    await waitFor(() => expect(patches[1]).toEqual({ allowWrite: ['E:\\cache'] }))
  })

  it.each([
    ['a relative folder', 'builds', 'Enter a full path'],
    ['a folder with ..', 'C:\\work\\..\\Windows', 'Enter a full path'],
    ['a folder already listed', 'd:\\BUILDS\\', 'already in the list'],
  ])('refuses %s before it reaches the bridge', async (_name, folder, message) => {
    const { bridge, patches } = makeBridge()
    renderSection(bridge)
    const input = await screen.findByTestId('shell-guard-allow-write-input')
    fireEvent.change(input, { target: { value: folder } })
    fireEvent.click(screen.getByTestId('shell-guard-allow-write-add'))
    expect((await screen.findByRole('alert')).textContent).toContain(message)
    expect(patches).toEqual([])
  })

  it('a refused write shows the save notice and falls back to the file', async () => {
    const { bridge } = makeBridge({ failSetField: true })
    renderSection(bridge)
    fireEvent.click(await screen.findByTestId('shell-guard-enabled'))
    expect(await screen.findByTestId('shell-guard-save-failed')).toBeTruthy()
    await waitFor(() =>
      expect(screen.getByTestId('shell-guard-enabled').getAttribute('aria-checked')).toBe('true'),
    )
  })
})
