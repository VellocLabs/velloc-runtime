// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { Sidebar, type SessionListItem } from '../browser/webview/Sidebar'

/**
 * The session-list "needs your response" mark. It must:
 *  - appear on a BACKGROUND session that needs an answer: the asking question
 *    bubble on an expanded row (no attention dot), the attention dot on the
 *    collapsed icon rail;
 *  - be SUPPRESSED on the active row (its control is already on screen);
 *  - not appear on an idle background session.
 */

const SESSIONS: SessionListItem[] = [
  { sessionId: 'active', title: 'Active', previewText: '', updatedAt: 2, needsAnswer: false },
  { sessionId: 'bg-waiting', title: 'Waiting', previewText: '', updatedAt: 1, needsAnswer: true },
  { sessionId: 'bg-idle', title: 'Idle', previewText: '', updatedAt: 0, needsAnswer: false },
  // Active session that (somehow) reports needsAnswer — the dot must be suppressed.
  { sessionId: 'active', title: 'Active', previewText: '', updatedAt: 2, needsAnswer: true },
]

function renderSidebar(collapsed: boolean) {
  return render(
    createElement(Sidebar, {
      title: 'Conversation',
      sessionId: 'active',
      activeSessionId: 'active',
      collapsed,
      sessions: SESSIONS.slice(0, 3),
    }),
  )
}

afterEach(() => cleanup())

describe('Sidebar needs-answer mark', () => {
  it('shows the asking bubble, not a dot, on a waiting background row (expanded)', () => {
    renderSidebar(false)
    expect(document.querySelectorAll('[data-slot="session-attention-dot"]').length).toBe(0)
    // The mark's row is the waiting one; the anchor carries data-needs-answer.
    const anchors = document.querySelectorAll('[data-needs-answer]')
    expect(anchors.length).toBe(1)
    // The leading slot keeps the run icon; the asking bubble sits after the title.
    const row = document.querySelector('[data-testid="sidebar-row-bg-waiting"]')!
    expect(row.querySelector('[data-slot="session-status-icon"][data-status="awaiting"]')).not.toBeNull()
    expect(row.querySelector('[data-slot="session-row-type-icon"]')).not.toBeNull()
    // Its accessible label is present.
    expect(document.body.textContent).toContain('Needs your response')
  })

  it('shows the dot in the collapsed icon rail too', () => {
    renderSidebar(true)
    const dots = document.querySelectorAll('[data-slot="session-attention-dot"]')
    expect(dots.length).toBe(1)
    const railButton = document.querySelector('[data-needs-answer]')
    expect(railButton).not.toBeNull()
  })

  it('suppresses the dot on the active row even if it reports needsAnswer', () => {
    render(
      createElement(Sidebar, {
        title: 'Conversation',
        sessionId: 'active',
        activeSessionId: 'active',
        collapsed: false,
        // Only the active session, and it claims needsAnswer.
        sessions: [SESSIONS[3]!],
      }),
    )
    expect(
      document.querySelectorAll('[data-slot="session-attention-dot"]').length,
    ).toBe(0)
    expect(document.querySelectorAll('[data-needs-answer]').length).toBe(0)
  })

  it('marks a background row whose turn ended on a plain-text question, after the title', () => {
    render(
      createElement(Sidebar, {
        title: 'Conversation',
        sessionId: 'active',
        activeSessionId: 'active',
        collapsed: false,
        sessions: [
          { sessionId: 'active', title: 'Active', previewText: '', updatedAt: 2, askedInText: true },
          { sessionId: 'asked', title: 'Clarify', previewText: '', updatedAt: 1, askedInText: true },
        ],
      }),
    )
    const anchors = document.querySelectorAll('[data-needs-answer]')
    expect(anchors.length).toBe(1)
    const row = document.querySelector('[data-testid="sidebar-row-asked"]')!
    const mark = row.querySelector('[data-slot="session-status-icon"][data-status="awaiting"]')
    expect(mark?.getAttribute('class')).toContain('size-4')
    expect(mark?.getAttribute('class')).toContain('text-primary')
    expect(mark?.querySelector('.nexus-status-ask-curl')).not.toBeNull()
    expect(document.querySelector('[data-testid="sidebar-row-active"] [data-status="awaiting"]')).toBeNull()
  })
})
