// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  NewMessagesDivider,
  NewMessagesDividerProvider,
  NewMessagesJumpButton,
  pendingNewMessages,
  revealNewMessagesDivider,
} from '../components/assistant-ui/new-messages-marker'

// The "New" divider is a labelled separator, and the "N new" pill names the
// count, jumps to it, and stays until used once. (F-17)

afterEach(cleanup)

const renderDivider = () =>
  render(
    createElement(
      'div',
      { className: 'aui-thread-viewport' },
      createElement(NewMessagesDividerProvider, {
        dividerId: 'm1',
        children: createElement(NewMessagesDivider),
      }),
    ),
  )

describe('NewMessagesDivider', () => {
  it('is a labelled separator', () => {
    renderDivider()
    expect(screen.getByRole('separator').getAttribute('aria-label')).toBe('New')
  })

  it('scrolls to the top of the viewport on reveal', () => {
    renderDivider()
    const divider = screen.getByRole('separator')
    const scrollIntoView = vi.fn()
    divider.scrollIntoView = scrollIntoView
    revealNewMessagesDivider(divider.closest('.aui-thread-viewport') as HTMLElement)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'instant' })
  })
})

describe('pendingNewMessages', () => {
  const marker = { dividerId: 'm1', index: 4, count: 2 }
  it('shows the pill until the person jumps to that divider', () => {
    expect(pendingNewMessages(marker, null)).toBe(marker)
    expect(pendingNewMessages(marker, 'm1')).toBeNull()
    expect(pendingNewMessages(null, null)).toBeNull()
  })
  it('shows it again for a later divider', () => {
    expect(pendingNewMessages({ ...marker, dividerId: 'm9' }, 'm1')?.dividerId).toBe('m9')
  })
})

describe('NewMessagesJumpButton', () => {
  it('names the count and jumps on press', () => {
    const onJump = vi.fn()
    render(createElement(NewMessagesJumpButton, { count: 3, onJump }))
    const button = screen.getByTestId('thread-jump-to-new')
    expect(button.textContent).toContain('3 new')
    expect(button.getAttribute('aria-label')).toBe('Jump to the new messages')
    fireEvent.click(button)
    expect(onJump).toHaveBeenCalledTimes(1)
  })
})
