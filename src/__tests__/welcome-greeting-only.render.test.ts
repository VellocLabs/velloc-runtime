// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

vi.mock('../prompting/templateCatalog', async importOriginal => ({
  ...(await importOriginal<object>()),
  getWelcome: () => ({
    greeting: 'What shall we build?',
    suggestions: [{ title: 'Fix a bug', prompt: 'Fix a bug' }],
  }),
}))
vi.mock('@assistant-ui/react', async importOriginal => ({
  ...(await importOriginal<object>()),
  ThreadPrimitive: { Suggestion: () => createElement('button', null, 'card') },
}))

const { ThreadSuggestions } = await import('../components/assistant-ui/thread-welcome')

describe('empty-session welcome', () => {
  afterEach(cleanup)

  it('shows the greeting and no suggestion cards', () => {
    render(createElement(ThreadSuggestions, { templateType: 'code', centered: true }))
    expect(screen.getByText('What shall we build?')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('ends the centered greeting at the middle of the thread view', () => {
    render(createElement(ThreadSuggestions, { templateType: 'code', centered: true }))
    expect(screen.getByTestId('thread-welcome-greeting').className).toContain('h-[calc(50cqh-1rem)]')
  })
})
