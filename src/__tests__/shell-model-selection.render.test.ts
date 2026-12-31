// @vitest-environment happy-dom
/** A session's chosen model is changed by the person alone (F-12); a session without one takes the first there is. */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../browser/webview/useHostSettingsSync', () => ({ useHostSettingsSync: () => {} }))

import type { BrowserLlmCatalog, BrowserLlmSelection } from '../browser/bridge/browserBridgeProtocol'
import { noteConnected, noteInvite, requestConnect, resetConnectModelForTest } from '../browser/webview/connectModel'
import { createConfiguredModelCatalog } from '../browser/webview/modelCatalog'
import { useShellModelSelection, type ShellModelSelectionInputs } from '../browser/webview/useShellModelSelection'

const CHOSEN: BrowserLlmSelection = { providerId: 'mine', modelId: 'm' }
const catalogOf = (usable: Record<string, boolean>) => {
  const first = Object.keys(usable).find(id => usable[id])
  return createConfiguredModelCatalog({
    providers: Object.entries(usable).map(([id, enabled]) => ({ id, label: id, iconSvg: '', enabled, models: [{ id: 'm', label: 'M', enabled }] })),
    ...(first ? { defaultSelection: { providerId: first, modelId: 'm' } } : {}),
  } as unknown as BrowserLlmCatalog)
}

function shell(current: BrowserLlmSelection | undefined, usable: Record<string, boolean>) {
  const setModelSelection = vi.fn(async () => {})
  const adoptDefaultAfterSettingsRef = { current: false }
  const fixed = {
    globalDefaultSelectionRef: { current: null },
    globalDefaultMirror: {},
    pickGlobalDefaultSelection: vi.fn(),
    activeSelectionRef: { current: null },
    topbarShownSelectionRef: { current: null },
    sessions: [],
    activeSessionId: 's1',
    setModelSelection,
    setModelSelectionForSession: vi.fn(),
    setAutoCompactWindowForSession: vi.fn(),
    activeState: { snapshot: { sessionId: 's1', currentSelection: current }, transcriptMessages: [] },
    adoptDefaultAfterSettingsRef,
    closeSettings: vi.fn(),
  }
  type Now = { usable: Record<string, boolean> }
  const hook = renderHook(({ catalog }) => useShellModelSelection({
    ...fixed, configuredActiveCatalog: catalog,
  } as unknown as ShellModelSelectionInputs), {
    initialProps: { catalog: catalogOf(usable) },
  })
  return {
    setModelSelection,
    useDefaultModel: (selection: BrowserLlmSelection) => hook.result.current.handleUseDefaultModel(selection),
    pickerOpens: () => hook.result.current.modelPickerOpenToken,
    now: ({ usable: next }: Now) => hook.rerender({ catalog: catalogOf(next) }),
    /** As the shell does when the settings page closes. */
    leaveSettings: (next: Record<string, boolean>) => {
      adoptDefaultAfterSettingsRef.current = true
      hook.rerender({ catalog: catalogOf(next) })
    },
  }
}

afterEach(() => {
  cleanup()
  resetConnectModelForTest()
})

describe('a session whose chosen model cannot be used right now', () => {
  it('keeps it while providers come up one after another', () => {
    const { setModelSelection, now } = shell(CHOSEN, { mine: false, other: false })
    now({ usable: { mine: false, other: true } })
    now({ usable: { mine: true, other: true } })
    expect(setModelSelection).not.toHaveBeenCalled()
  })

  it('takes the default on request, without opening the picker', () => {
    const { setModelSelection, useDefaultModel, pickerOpens } = shell(CHOSEN, { other: true })
    act(() => useDefaultModel({ providerId: 'other', modelId: 'm' }))
    expect(setModelSelection).toHaveBeenCalledWith({ providerId: 'other', modelId: 'm' })
    expect(pickerOpens()).toBe(0)
  })

  it('keeps it when the settings are closed and other models can be used', () => {
    const { setModelSelection, leaveSettings } = shell(CHOSEN, { mine: false, other: true })
    leaveSettings({ mine: false, other: true })
    expect(setModelSelection).not.toHaveBeenCalled()
  })

  it('takes the first model the person connects in the settings', () => {
    const { setModelSelection, now, leaveSettings } = shell(CHOSEN, { mine: false, other: false })
    act(() => noteConnected('other'))
    now({ usable: { mine: false, other: true } })
    leaveSettings({ mine: false, other: true })
    expect(setModelSelection).toHaveBeenLastCalledWith(expect.objectContaining({ providerId: 'other' }))
  })

  it('keeps it when another provider than the one that came up is connected later', () => {
    const { setModelSelection, now, leaveSettings } = shell(CHOSEN, { mine: false, other: false })
    now({ usable: { mine: false, other: true } })
    act(() => noteConnected('third'))
    leaveSettings({ mine: false, other: true })
    expect(setModelSelection).not.toHaveBeenCalled()
  })

  it('keeps it when the first provider comes up while any settings page is open', () => {
    const { setModelSelection, now, leaveSettings } = shell(CHOSEN, { mine: false, other: false })
    now({ usable: { mine: false, other: true } })
    leaveSettings({ mine: false, other: true })
    expect(setModelSelection).not.toHaveBeenCalled()
  })

  it('takes the model the person went to connect for it', () => {
    const { setModelSelection, now } = shell(CHOSEN, { mine: false, other: false })
    act(() => requestConnect('keyOrLocal'))
    now({ usable: { mine: false, other: true } })
    expect(setModelSelection).toHaveBeenLastCalledWith(expect.objectContaining({ providerId: 'other' }))
  })

  it('keeps it when an invite brings another provider than the one that came up', () => {
    const { setModelSelection, now } = shell(CHOSEN, { mine: false, other: false })
    now({ usable: { mine: false, other: true } })
    act(() => noteInvite({ kind: 'waiting', name: 'Ada', id: 'share' }))
    now({ usable: { mine: false, other: true, share: true } })
    expect(setModelSelection).not.toHaveBeenCalled()
  })

  it('gives way when its provider was removed in the settings', () => {
    const { setModelSelection, leaveSettings } = shell(CHOSEN, { mine: true, other: true })
    leaveSettings({ other: true })
    expect(setModelSelection).toHaveBeenLastCalledWith(expect.objectContaining({ providerId: 'other' }))
  })

  it('keeps it when the settings are closed before its plugin has started', () => {
    const { setModelSelection, leaveSettings } = shell(CHOSEN, { other: true })
    leaveSettings({ other: true })
    expect(setModelSelection).not.toHaveBeenCalled()
  })

  it('takes the first model that came with an invite', () => {
    const { setModelSelection, now } = shell(CHOSEN, { mine: false, other: false })
    act(() => noteInvite({ kind: 'usable', name: 'Ada', id: 'other' }))
    now({ usable: { mine: false, other: true } })
    expect(setModelSelection).toHaveBeenLastCalledWith(expect.objectContaining({ providerId: 'other' }))
  })
})

it('a session that never had a model takes the first there is', () => {
  const { setModelSelection, now } = shell(undefined, { other: false })
  now({ usable: { other: true } })
  expect(setModelSelection).toHaveBeenLastCalledWith(expect.objectContaining({ providerId: 'other' }))
})
