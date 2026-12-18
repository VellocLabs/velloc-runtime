// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Sidebar, type SessionListItem } from '../browser/webview/Sidebar'
import { resetSessionTreeFallbackReports } from '../browser/webview/sessionTree'

// A session with replies this client has not seen shows a message icon
// right after its title, never on the open session; the title truncates
// before the icon does. (F-17)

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

describe('session row unread icon', () => {
  it('shows the icon after the title, spoken as the unread count', () => {
    renderSidebar([item('a'), item('b', { unreadCount: 3 })], 'a')
    const b = badge('b')
    expect(b?.tagName.toLowerCase()).toBe('svg')
    expect(b?.getAttribute('role')).toBe('img')
    expect(b?.getAttribute('aria-label')).toBe('Unread replies: 3')
    expect(b?.textContent).toBe('')
    expect(b?.previousElementSibling?.getAttribute('data-slot')).toBe('session-row-title')
    expect(badge('a')).toBeNull()
  })

  it('shows the same icon for any count, with no number', () => {
    renderSidebar([item('a'), item('b', { unreadCount: 12 })], 'a')
    expect(badge('b')?.getAttribute('aria-label')).toBe('Unread replies: 12')
    expect(screen.getByTestId('sidebar-row-b').textContent).not.toContain('9+')
  })

  it('lets the title shrink and keeps the icon whole', () => {
    renderSidebar([item('a'), item('b', { unreadCount: 1 })], 'a')
    const title = badge('b')?.previousElementSibling
    expect(title?.className).toContain('flex-initial')
    expect(title?.className).toContain('truncate')
    expect(badge('b')?.getAttribute('class')).toContain('shrink-0')
    const plain = screen
      .getByTestId('sidebar-row-a')
      .querySelector<HTMLElement>('[data-slot="session-row-title"]')
    expect(plain?.className).toContain('flex-1')
  })

  it('draws the message-square-more icon in the title colour', () => {
    renderSidebar([item('a'), item('b', { unreadCount: 1 })], 'a')
    const b = badge('b')
    expect(b?.getAttribute('class')).not.toMatch(/\btext-/)
    expect(b?.getAttribute('stroke')).toBe('currentColor')
    expect(b?.getAttribute('class')).toContain('lucide-message-square-more')
    expect(b?.getAttribute('class')).toContain('nexus-unread-reply')
    expect(b?.getAttribute('class')).toContain('size-4')
  })

  it('restarts the breathing intro when a reply arrives', () => {
    const view = renderSidebar([item('a'), item('b', { unreadCount: 1 })], 'a')
    const first = badge('b')
    view.rerender(
      createElement(Sidebar, {
        title: 'Conversation',
        sessionId: 'a',
        activeSessionId: 'a',
        sessions: [item('a'), item('b', { unreadCount: 2 })],
      }),
    )
    const second = badge('b')
    expect(second?.getAttribute('data-count')).toBe('2')
    expect(second).not.toBe(first)
    expect(first?.isConnected).toBe(false)
  })

  it('keeps the unread count spoken when the question bubble replaces the mark', () => {
    renderSidebar(
      [item('a'), item('b', { needsAnswer: true, unreadCount: 3 })],
      'a',
    )
    const b = screen.getByTestId('sidebar-row-b')
    expect(b.querySelector('[data-slot="session-row-unread"]')).toBeNull()
    expect(b.textContent).toContain('Unread replies: 3')
  })

  it('shows no icon on the open session', () => {
    renderSidebar([item('a', { unreadCount: 2 }), item('b')], 'a')
    expect(badge('a')).toBeNull()
  })
})
