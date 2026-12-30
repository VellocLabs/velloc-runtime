// @vitest-environment happy-dom
/** Starting suggestions of a session that has all it needs (F-17): they fill the box and send nothing. */
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const composer = vi.hoisted(() => ({
  text: '',
  sent: 0,
  getState: () => ({ text: composer.text, attachments: [] }),
  setText: (text: string) => { composer.text = text },
  send: () => { composer.sent += 1 },
  subscribe: () => () => {},
}))
vi.mock('@assistant-ui/react', async original => ({
  ...(await original<typeof import('@assistant-ui/react')>()),
  useComposerRuntime: () => composer,
}))

import { StartingSuggestions } from '../components/assistant-ui/starting-suggestions'

const suggestions = [
  { title: 'Explain this project', description: 'Read it first', prompt: 'Explain this project to me.' },
  { title: 'Fix a bug', description: 'From an error message', prompt: 'Find and fix this bug: ' },
]

beforeEach(() => {
  composer.text = ''
  composer.sent = 0
})
afterEach(cleanup)

it('fills the box with the one that was picked, and sends nothing', () => {
  render(createElement(StartingSuggestions, { suggestions }))
  fireEvent.click(screen.getAllByTestId('starting-suggestion')[1]!)
  expect(composer.text).toContain('Find and fix this bug:')
  expect(composer.sent).toBe(0)
})

it('keeps what the person wrote already', () => {
  composer.text = 'in the login page'
  render(createElement(StartingSuggestions, { suggestions }))
  fireEvent.click(screen.getAllByTestId('starting-suggestion')[0]!)
  expect(composer.text).toContain('in the login page')
  expect(composer.text).toContain('Explain this project to me.')
})
