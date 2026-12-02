// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  NewMessagesDivider,
  NewMessagesDividerProvider,
  NewMessagesJumpButton,
  revealNewMessagesDivider,
} from '../components/assistant-ui/new-messages-marker'

// The "New" divider reports whether it sits below the view, and the "N new"
// pill names the count and jumps to it. (F-17)

type ObserverCallback = (entries: Partial<IntersectionObserverEntry>[]) => void
let observed: ObserverCallback | null = null
let disconnected = 0

beforeEach(() => {
  observed = null
  disconnected = 0
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: ObserverCallback) {
        observed = callback
      }
      observe() {}
      disconnect() {
        disconnected++
      }
    },
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const renderDivider = (onBelowChange: (below: boolean) => void) =>
  render(
    createElement(
      'div',
      { className: 'aui-thread-viewport' },
      createElement(NewMessagesDividerProvider, {
        dividerId: 'm1',
        onBelowChange,
        children: createElement(NewMessagesDivider),
      }),
    ),
  )

describe('NewMessagesDivider', () => {
  it('is a labelled separator', () => {
    renderDivider(() => {})
    expect(screen.getByRole('separator').getAttribute('aria-label')).toBe('New')
  })

  it('reports below only when out of view under the viewport bottom', () => {
    const onBelowChange = vi.fn()
    renderDivider(onBelowChange)
    const rootBounds = { bottom: 500 } as DOMRectReadOnly
    act(() =>
      observed?.([{ isIntersecting: false, rootBounds, boundingClientRect: { top: 600 } as DOMRectReadOnly }]),
    )
    expect(onBelowChange).toHaveBeenLastCalledWith(true)
    act(() =>
      observed?.([{ isIntersecting: false, rootBounds, boundingClientRect: { top: -40 } as DOMRectReadOnly }]),
    )
    expect(onBelowChange).toHaveBeenLastCalledWith(false)
    act(() =>
      observed?.([{ isIntersecting: true, rootBounds, boundingClientRect: { top: 300 } as DOMRectReadOnly }]),
    )
    expect(onBelowChange).toHaveBeenLastCalledWith(false)
  })

  it('clears the report when it goes away', () => {
    const onBelowChange = vi.fn()
    const view = renderDivider(onBelowChange)
    view.unmount()
    expect(disconnected).toBe(1)
    expect(onBelowChange).toHaveBeenLastCalledWith(false)
  })

  it('scrolls to the top of the viewport on reveal', () => {
    renderDivider(() => {})
    const divider = screen.getByRole('separator')
    const scrollIntoView = vi.fn()
    divider.scrollIntoView = scrollIntoView
    revealNewMessagesDivider(divider.closest('.aui-thread-viewport') as HTMLElement)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'instant' })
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
