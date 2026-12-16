// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('../prompting/templateCatalog', async importOriginal => ({
  ...(await importOriginal<object>()),
  getWelcome: () => ({
    greeting: 'What shall we build?',
    suggestions: [{ title: 'Fix a bug', prompt: 'Fix a bug' }],
  }),
}))

const { ThreadSuggestions } = await import('../components/assistant-ui/thread-welcome')

describe('empty-session welcome', () => {
  afterEach(cleanup)

  it('draws neither the greeting nor the suggestion cards', () => {
    const { container } = render(createElement(ThreadSuggestions, { templateType: 'code' }))
    expect(container.innerHTML).toBe('')
  })
})
