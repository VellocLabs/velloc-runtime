// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Sidebar, type SessionListItem } from '../browser/webview/Sidebar'
import { resetSessionTreeFallbackReports } from '../browser/webview/sessionTree'

// A session with replies this client has not seen shows their count right
// after its title (1-9, then 9+), never on the open session; the title
// truncates before the count does. (F-17)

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

const badge = (sessionId: string) =>
  screen
    .getByTestId(`sidebar-row-${sessionId}`)
    .querySelector<HTMLElement>('[data-slot="session-row-unread"]')

beforeEach(() => {
  memoryStorage.clear()
  resetSessionTreeFallbackReports()
})
afterEach(() => cleanup())

describe('session row unread count', () => {
  it('shows the count after the title, with a spoken label', () => {
    renderSidebar([item('a'), item('b', { unreadCount: 3 })], 'a')
    const b = badge('b')
    expect(b?.querySelector('[aria-hidden]')?.textContent).toBe('3')
    expect(b?.querySelector('.sr-only')?.textContent).toBe('Unread replies: 3')
    expect(b?.previousElementSibling?.getAttribute('data-slot')).toBe('session-row-title')
    expect(badge('a')).toBeNull()
  })

  it('caps the shown number at 9+ and keeps the full count for screen readers', () => {
    renderSidebar([item('a'), item('b', { unreadCount: 12 })], 'a')
    expect(badge('b')?.querySelector('[aria-hidden]')?.textContent).toBe('9+')
    expect(badge('b')?.querySelector('.sr-only')?.textContent).toBe('Unread replies: 12')
  })

  it('lets the title shrink and keeps the count whole', () => {
    renderSidebar([item('a'), item('b', { unreadCount: 1 })], 'a')
    const title = badge('b')?.previousElementSibling
    expect(title?.className).toContain('flex-initial')
    expect(title?.className).toContain('truncate')
    expect(badge('b')?.className).toContain('shrink-0')
    const plain = screen
      .getByTestId('sidebar-row-a')
      .querySelector<HTMLElement>('[data-slot="session-row-title"]')
    expect(plain?.className).toContain('flex-1')
  })

  it('shows no count on the open session', () => {
    renderSidebar([item('a', { unreadCount: 2 }), item('b')], 'a')
    expect(badge('a')).toBeNull()
  })
})
