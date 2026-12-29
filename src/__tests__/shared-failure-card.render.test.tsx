// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTranslate } from '../browser/webview/i18n'
import { retryReasonText } from '../components/assistant-ui/running-indicator'
import { MessageActionsContext, type MessageActionsContextValue } from '../components/assistant-ui/message-actions-context'
import { SharedFailureCard } from '../components/assistant-ui/shared-failure-card'
import { SHARED_FAILURE_KINDS, sharedFailureMessage, sharedFailureOf, type SharedProviderFailure } from '../utils/sharedProviderFailure'

afterEach(() => cleanup())

const show = (failure: SharedProviderFailure, actions: MessageActionsContextValue = {}) => {
  const run = vi.fn()
  const view = render(
    <MessageActionsContext.Provider value={actions}>
      <SharedFailureCard failure={failure} retry={{ run, disabled: false, running: false }} />
    </MessageActionsContext.Provider>,
  )
  return { ...view, run }
}

describe('the marker', () => {
  it('brings every name back, whatever is in it', () => {
    const failure = { kind: 'busy', sharer: 'Zo\u00eb "429" 100% _x_ quota', model: 'A B', at: 5 } as const
    expect(sharedFailureOf(`API Error: ${sharedFailureMessage(failure)} (HTTP 429)`)).toEqual(failure)
    expect(sharedFailureOf('shared_model_failed: other %7B%7D')).toBeUndefined()
  })
})

describe('the card', () => {
  it.each(SHARED_FAILURE_KINDS)('says what %s means, with every name filled in', kind => {
    for (const facts of [{}, { model: 'Acme Large', at: Date.UTC(2031, 0, 5, 9) }]) {
      const { container } = show({ kind, sharer: 'Sam', ...facts })
      expect(container.textContent).not.toMatch(/[{}]|providerIssue|undefined|shared_model_failed/)
      expect(container.querySelector('[data-shared-failure]')?.getAttribute('data-shared-failure')).toBe(kind)
      cleanup()
    }
  })

  it('offers another model when waiting does not help', () => {
    const onChooseModel = vi.fn()
    const { getByTestId, queryByTestId } = show({ kind: 'allowance_used_up', sharer: 'Sam' }, { onChooseModel })
    fireEvent.click(getByTestId('shared-failure-action'))
    expect(onChooseModel).toHaveBeenCalledTimes(1)
    expect(queryByTestId('provider-api-error-try-again')).toBeNull()
  })

  it('offers the settings when access was taken away', () => {
    const onOpenModelSettings = vi.fn()
    const { getByTestId } = show({ kind: 'stopped', sharer: 'Sam' }, { onOpenModelSettings })
    fireEvent.click(getByTestId('shared-failure-action'))
    expect(onOpenModelSettings).toHaveBeenCalledTimes(1)
  })

  it('offers to try again otherwise, also where the picker is not this thread\u2019s', () => {
    for (const kind of ['sharer_offline', 'paused'] as const) {
      const { getByTestId, run } = show({ kind, sharer: 'Sam' })
      fireEvent.click(getByTestId('provider-api-error-try-again'))
      expect(run).toHaveBeenCalledTimes(1)
      cleanup()
    }
  })
})

it('says who is waited for while a busy sharer is asked again', () => {
  const errorDetail = sharedFailureMessage({ kind: 'busy', sharer: 'Sam' })
  const reason = (errorTitleKey: string) => retryReasonText(createTranslate('en'), { errorDetail, errorKind: 'rate_limit', errorTitleKey } as never)
  expect(reason('providerIssue.shared.busy.title')).toContain("Waiting for Sam's")
  // Another provider can write the same text.
  expect(reason('providerIssue.rateLimit.title')).not.toContain("Waiting for Sam's")
})
