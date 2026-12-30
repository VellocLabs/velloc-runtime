// @vitest-environment happy-dom
/** The sidebar's session types: one line each; what a type is for is in the tooltip. */
import { createElement } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { Sidebar } from '../browser/webview/Sidebar'
import { en } from '../browser/webview/i18n/messages/en'

afterEach(cleanup)
const show = (collapsed: boolean) =>
  render(createElement(Sidebar, { title: 'Conversation', sessionId: 'none', activeSessionId: 'none', sessions: [], collapsed }))

it.each([
  ['launcher-code', en['launcher.code'], en['launcher.codeDescription']],
  ['launcher-chat', en['launcher.chat'], en['launcher.chatDescription']],
])('%s says its name alone, and the tooltip what it is for', (testId, name, description) => {
  show(false)
  const entry = screen.getByTestId(testId)
  expect(entry.textContent).toBe(name)
  expect(entry.title).toBe(description)
  expect(entry.className).toContain('h-9')
})

it('names the type in the rail, where the icon has no label, and describes it to a screen reader', () => {
  show(true)
  const entry = screen.getByTestId('launcher-code-rail')
  expect(entry.title).toBe(en['launcher.code'])
  expect(entry.getAttribute('aria-label')).toBe(en['launcher.code'])
  expect(entry.getAttribute('aria-description')).toBe(en['launcher.codeDescription'])
})
