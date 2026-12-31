// @vitest-environment happy-dom
/** A turn whose model is gone goes on with the default model in one press (F-12). */
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const custom: Record<string, unknown> = {}
vi.mock('@assistant-ui/react', async original => ({
  ...(await original<object>()),
  useComposerRuntime: () => ({ setText: () => undefined }),
  useAssistantState: (read: (state: unknown) => unknown) => read({ message: { metadata: { custom } } }),
}))

import type { BrowserLlmCatalog, BrowserLlmSelection } from '../browser/bridge/browserBridgeProtocol'
import { MODEL_SWITCH_WAIT_MS, useModelRecovery } from '../browser/webview/useModelRecovery'
import { PROVIDER_API_ERROR_RESUME_PROMPT } from '../browser/webview/assistantUiAdapter'
import { useThreadMessageActions } from '../browser/webview/useThreadMessageActions'
import { MessageActionsContext, type MessageActionsContextValue } from '../components/assistant-ui/message-actions-context'
import { ProviderApiErrorCard } from '../components/assistant-ui/provider-api-error-card'
import { makeProviderApiErrorAssistant } from '../engine/turn/modelErrorMessages'
import { withModelProviders } from '../models/drivers/driverTransport'
import { TEAMMATE_SESSION_ID_PREFIX } from '../utils/sidechainStoragePaths'
import { isMissingProvider, missingRouteTargetMessage } from '../utils/missingProvider'

const GONE = 'provider_error: the shared provider shared.0123456789ab is not available'

beforeEach(() => {
  Object.assign(custom, { retryPrompt: 'go on', apiErrorKind: 'unknown', apiErrorDetails: GONE })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the refusal', () => {
  it.each(['shared.0123456789ab', 'removed-provider', 'upstream'])('is recognised as the error row carries it: %s', async providerId => {
    const transport = withModelProviders({ request: async () => { throw new Error('not reached') } } as never)
    const answer = await transport.request({
      id: '1',
      route: { capability: 'model', action: 'streamStart' },
      payload: { providerId, model: 'm', messages: [] },
    } as never) as unknown as { ok: boolean; error: { code: string; message: string } }
    expect(answer.ok).toBe(false)
    const row = makeProviderApiErrorAssistant(undefined, 'm', new Error(`${answer.error.code}: ${answer.error.message}`), 0)
    expect(isMissingProvider(row.errorDetails)).toBe(true)
  })

  it('is no other failure', () => {
    expect(isMissingProvider('provider_error: provider acme has no base URL')).toBe(false)
    expect(isMissingProvider(`provider_error: ${missingRouteTargetMessage('acme')}`)).toBe(false)
    expect(isMissingProvider(`HTTP 400: ${GONE}`)).toBe(false)
  })
})

describe('the card', () => {
  const show = (actions: MessageActionsContextValue) =>
    render(
      <MessageActionsContext.Provider value={actions}>
        <ProviderApiErrorCard />
      </MessageActionsContext.Provider>,
    )

  it('offers the default model by name and a choice, and no retry', () => {
    const takeDefault = vi.fn()
    const onChooseModel = vi.fn()
    show({
      modelRecovery: { defaultModel: 'Acme Large', takeDefault, isSwitching: false },
      onChooseModel,
      onRetryProviderApiError: vi.fn(),
      onOpenModelSettings: vi.fn(),
    })
    expect(screen.getByTestId('missing-model-summary').textContent).toContain('Acme Large')
    expect(screen.queryByTestId('provider-api-error-try-again')).toBeNull()
    expect(screen.queryByTestId('provider-api-error-open-settings')).toBeNull()
    fireEvent.click(screen.getByTestId('missing-model-use-default'))
    expect(takeDefault).toHaveBeenCalledWith('go on')
    fireEvent.click(screen.getByTestId('missing-model-choose'))
    expect(onChooseModel).toHaveBeenCalledTimes(1)
  })

  it('takes one press while the model is switched', () => {
    show({ modelRecovery: { defaultModel: 'Acme Large', takeDefault: vi.fn(), isSwitching: true } })
    expect((screen.getByTestId('missing-model-use-default') as HTMLButtonElement).disabled).toBe(true)
  })

  it('leads to the settings when no model can be used', () => {
    const onOpenModelSettings = vi.fn()
    show({ modelRecovery: { isSwitching: false }, onOpenModelSettings, onChooseModel: vi.fn(), onRetryProviderApiError: vi.fn() })
    fireEvent.click(screen.getByTestId('provider-api-error-open-settings'))
    expect(onOpenModelSettings).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('missing-model-choose')).toBeNull()
    expect(screen.queryByTestId('provider-api-error-try-again')).toBeNull()
  })

  it('resumes once the session has a model that can be used', async () => {
    const retry = vi.fn(async () => true)
    show({ modelRecovery: { currentModel: 'Acme Small', isSwitching: false }, onRetryProviderApiError: retry })
    expect(screen.getByTestId('missing-model-summary').textContent).toContain('Acme Small')
    expect(screen.getByTestId('provider-api-error-card').textContent).not.toContain('no longer available')
    await act(async () => { fireEvent.click(screen.getByTestId('provider-api-error-try-again')) })
    expect(retry).toHaveBeenCalledWith('go on')
  })

  it('resumes a turn whose prompt has no plain text', async () => {
    delete custom.retryPrompt
    const retry = vi.fn(async () => false)
    show({ modelRecovery: { currentModel: 'Acme Small', isSwitching: false }, onRetryProviderApiError: retry })
    const button = screen.getByTestId('provider-api-error-try-again') as HTMLButtonElement
    await act(async () => { fireEvent.click(button) })
    expect(retry).toHaveBeenCalledWith('')
    expect(button.disabled).toBe(false)
  })
})

describe('taking the default model', () => {
  const catalog = {
    providers: ['first', 'mine'].map(id => ({
      id, label: id, iconSvg: '', enabled: true, models: [{ id: 'm', label: `${id} model`, enabled: true }],
    })),
    defaultSelection: { providerId: 'first', modelId: 'm' },
  } as unknown as BrowserLlmCatalog
  const REMOVED: BrowserLlmSelection = { providerId: 'removed', modelId: 'm' }
  const MINE: BrowserLlmSelection = { providerId: 'mine', modelId: 'm', thinkingTier: 'high' }

  function recovery(defaultModel: BrowserLlmSelection | null, sessionId = 's1') {
    const onUseDefaultModel = vi.fn()
    const resume = vi.fn(async () => true)
    const props = (current: BrowserLlmSelection, sendSessionId = sessionId, status = 'ready') => ({
      state: { status, snapshot: { sessionId, currentSelection: current } } as never,
      catalog, defaultModel, onUseDefaultModel, sendSessionId, resume,
    })
    const hook = renderHook(useModelRecovery, { initialProps: props(REMOVED) })
    return { hook, props, onUseDefaultModel, resume }
  }

  it('is what a new session starts on, else the first of the catalog', () => {
    expect(recovery(MINE).hook.result.current.defaultModel).toContain('mine')
    expect(recovery(REMOVED).hook.result.current.defaultModel).toContain('first')
    expect(recovery(null).hook.result.current.defaultModel).toContain('first')
  })

  it('switches, and resumes the turn once, only after the session has the model', async () => {
    const { hook, props, onUseDefaultModel, resume } = recovery(MINE)
    act(() => hook.result.current.takeDefault!('go on'))
    expect(onUseDefaultModel).toHaveBeenCalledWith(MINE)
    expect(hook.result.current.isSwitching).toBe(true)
    hook.rerender(props(REMOVED))
    expect(resume).not.toHaveBeenCalled()
    await act(async () => hook.rerender(props(MINE)))
    await act(async () => hook.rerender(props(MINE)))
    expect(resume.mock.calls).toEqual([['go on']])
    expect(hook.result.current.isSwitching).toBe(false)
  })

  it('sends nothing into another session, nor beside a turn already started', async () => {
    for (const [session, status] of [['s2', 'ready'], ['s1', 'submitting']] as const) {
      const { hook, props, resume } = recovery(MINE)
      act(() => hook.result.current.takeDefault!('go on'))
      await act(async () => hook.rerender(props(REMOVED, session, status)))
      await act(async () => hook.rerender(props(MINE)))
      expect(resume).not.toHaveBeenCalled()
    }
  })

  it('resumes a turn whose prompt has no plain text', async () => {
    const { hook, props, resume } = recovery(MINE)
    act(() => hook.result.current.takeDefault!(''))
    await act(async () => hook.rerender(props(MINE)))
    expect(resume.mock.calls).toEqual([['']])
  })

  it('is not offered to a teammate, whose model is fixed', () => {
    expect(recovery(MINE, `${TEAMMATE_SESSION_ID_PREFIX}scout-1`).hook.result.current.takeDefault).toBeUndefined()
  })

  it('reaches the card through the thread, and not in a session that takes no message', async () => {
    const submitPrompt = vi.fn(async () => {})
    const submitActionMessage = vi.fn(async () => {})
    const onUseDefaultModel = vi.fn()
    const props = (current: BrowserLlmSelection, closed: { readOnly?: boolean; onUnarchive?: () => void } = {}) => ({
      state: { status: 'ready', transcriptMessages: [], liveEvents: [], snapshot: { sessionId: 's1', currentSelection: current } },
      readOnly: false, submitPrompt, submitActionMessage, configuredCatalog: catalog, sendSessionId: 's1',
      defaultModel: MINE, onUseDefaultModel, ...closed,
    }) as unknown as Parameters<typeof useThreadMessageActions>[0]
    const hook = renderHook(useThreadMessageActions, { initialProps: props(REMOVED) })
    const offered = () => hook.result.current.messageActionsValue.modelRecovery
    act(() => offered()!.takeDefault!(''))
    expect(onUseDefaultModel).toHaveBeenCalledWith(MINE)
    await act(async () => hook.rerender(props(MINE)))
    expect(submitActionMessage.mock.calls).toEqual([[PROVIDER_API_ERROR_RESUME_PROMPT]])
    expect(submitPrompt).not.toHaveBeenCalled()
    hook.rerender(props(REMOVED, { readOnly: true }))
    expect(offered()).toBeUndefined()
    hook.rerender(props(REMOVED, { onUnarchive: () => {} }))
    expect(offered()).toBeUndefined()
  })

  it('can be pressed again when the switch never came', () => {
    vi.useFakeTimers()
    const { hook } = recovery(MINE)
    act(() => hook.result.current.takeDefault!('go on'))
    act(() => { vi.advanceTimersByTime(MODEL_SWITCH_WAIT_MS) })
    expect(hook.result.current.isSwitching).toBe(false)
  })
})
