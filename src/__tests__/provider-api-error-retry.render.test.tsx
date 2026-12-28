// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const custom = { retryPrompt: 'go on', apiErrorKind: 'unknown', apiErrorDetails: 'boom' }
vi.mock('@assistant-ui/react', async original => ({
  ...(await original<object>()),
  useComposerRuntime: () => ({ setText: () => undefined }),
  useAssistantState: (read: (state: unknown) => unknown) => read({ message: { metadata: { custom } } }),
}))

import { MessageActionsContext } from '../components/assistant-ui/message-actions-context'
import { ProviderApiErrorCard } from '../components/assistant-ui/provider-api-error-card'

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
