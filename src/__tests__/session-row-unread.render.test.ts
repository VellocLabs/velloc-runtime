// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Sidebar, type SessionListItem } from '../browser/webview/Sidebar'
import { resetSessionTreeFallbackReports } from '../browser/webview/sessionTree'

// A session with text this client has not seen shows a dot after its title,
// never on the open session. (F-17)

const memoryStorage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
  removeItem: (k: string) => void memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
})

const NOW = Date.now()
const item = (sessionId: string, extra: Partial<SessionListItem> = {}): SessionListItem => ({
  sessionId,
  title: sessionId,
  previewText: '',
  updatedAt: NOW - 1000,
  ...extra,
})

const renderSidebar = (sessions: SessionListItem[], activeSessionId: string) =>
  render(
    createElement(Sidebar, {
      title: 'Conversation',
      sessionId: activeSessionId,
      activeSessionId,
      sessions,
    }),
  )

const unreadDot = (sessionId: string) =>
  screen
    .getByTestId(`sidebar-row-${sessionId}`)
    .querySelector<HTMLElement>('[data-slot="session-row-unread"]')

beforeEach(() => {
  memoryStorage.clear()
  resetSessionTreeFallbackReports()
})
afterEach(() => cleanup())

describe('session row unread dot', () => {
  it('shows a labelled dot on an unread background row', () => {
    renderSidebar([item('a'), item('b', { unread: true })], 'a')
    const dot = unreadDot('b')
    expect(dot).not.toBeNull()
    expect(dot?.getAttribute('aria-label')).toBe('New messages')
    expect(unreadDot('a')).toBeNull()
  })

  it('shows no dot on the open session even when flagged', () => {
    renderSidebar([item('a', { unread: true }), item('b')], 'a')
    expect(unreadDot('a')).toBeNull()
  })
})
