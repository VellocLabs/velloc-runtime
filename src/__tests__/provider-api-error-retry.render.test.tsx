// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const custom: Record<string, unknown> = { retryPrompt: 'go on', apiErrorKind: 'unknown', apiErrorDetails: 'boom' }
vi.mock('@assistant-ui/react', async original => ({
  ...(await original<object>()),
  useComposerRuntime: () => ({ setText: () => undefined }),
  useAssistantState: (read: (state: unknown) => unknown) => read({ message: { metadata: { custom } } }),
}))

import { MessageActionsContext } from '../components/assistant-ui/message-actions-context'
import { ProviderApiErrorCard } from '../components/assistant-ui/provider-api-error-card'
import { SHARED_FAILURE_CODE, sharedFailureMessage } from '../utils/sharedProviderFailure'

afterEach(cleanup)

describe('Try again on a failed request', () => {
  it.each([[false, false], [true, true], [undefined, true]])('sent: %s, stays inert: %s', async (sent, inert) => {
    const retry = vi.fn(async () => sent as boolean)
    render(
      <MessageActionsContext.Provider value={{ onRetryProviderApiError: retry } as never}>
        <ProviderApiErrorCard />
      </MessageActionsContext.Provider>,
    )
    const button = screen.getByTestId('provider-api-error-try-again') as HTMLButtonElement
    await act(async () => { fireEvent.click(button) })
    expect(retry).toHaveBeenCalledWith('go on')
    expect(button.disabled).toBe(inert)
  })
})

it('leads to the model settings from a sign-in that failed, and from no other error', () => {
  const open = vi.fn()
  const card = () => render(
    <MessageActionsContext.Provider value={{ onOpenModelSettings: open } as never}>
      <ProviderApiErrorCard />
    </MessageActionsContext.Provider>,
  )
  const { unmount } = card()
  expect(screen.queryByTestId('provider-api-error-open-settings')).toBeNull()
  unmount()
  custom.apiErrorKind = 'authentication_failed'
  try {
    card()
    fireEvent.click(screen.getByTestId('provider-api-error-open-settings'))
    expect(open).toHaveBeenCalledTimes(1)
  } finally {
    custom.apiErrorKind = 'unknown'
  }
})

it('shows the card of a shared model for its code alone, not for the text of another provider', () => {
  const before = { ...custom }
  custom.apiErrorDetails = sharedFailureMessage({ kind: 'stopped', sharer: 'Sam' })
  try {
    const { container, unmount } = render(<ProviderApiErrorCard />)
    expect(container.querySelector('[data-shared-failure]')).toBeNull()
    unmount()
    custom.apiErrorCode = SHARED_FAILURE_CODE
    expect(render(<ProviderApiErrorCard />).container.querySelector('[data-shared-failure]')).not.toBeNull()
  } finally {
    delete custom.apiErrorCode
    Object.assign(custom, before)
  }
})
