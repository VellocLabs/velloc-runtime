// @vitest-environment happy-dom
import { createElement, type FC } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessageLike } from '@assistant-ui/react'
import { HistoryContentWindowContext } from '../browser/webview/historyContentWindow'
import { publishUnseenSince } from '../browser/webview/sessionReadMarks'
import {
  NewMessagesDivider,
  NewMessagesDividerProvider,
  NewMessagesJumpButton,
  pendingNewMessages,
  revealNewMessagesDivider,
  useNewMessagesMarker,
} from '../components/assistant-ui/new-messages-marker'

// The "New" divider is a labelled separator, and the "N new" pill names the
// count, jumps to it, and stays until used once. (F-17)

afterEach(() => {
  cleanup()
  publishUnseenSince(new Map())
})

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

describe('useNewMessagesMarker', () => {
  // Rows read from the transcript, one second apart.
  const rowAt = (n: number): ThreadMessageLike => ({
    id: `m${n}`,
    role: 'assistant',
    content: [{ type: 'text', text: `row ${n}` }],
    createdAt: new Date(n * 1000),
    metadata: { custom: { lineFrom: n, lineTo: n } },
  })
  const CONVERSATION = Array.from({ length: 8 }, (_, n) => rowAt(n))
  const NO_ROWS: ReadonlySet<number> = new Set()

  const Marker: FC = () => {
    const marker = useNewMessagesMarker('s1')
    return createElement('output', { 'data-testid': 'marker' }, marker ? `${marker.dividerId}:${marker.index}:${marker.count}` : 'none')
  }

  const Harness: FC<{ held: ThreadMessageLike[]; conversation?: ThreadMessageLike[] }> = ({ held, conversation }) => {
    const runtime = useExternalStoreRuntime<ThreadMessageLike>({
      messages: held,
      convertMessage: m => m,
      isRunning: false,
      onNew: async () => {},
    })
    const marker = createElement(AssistantRuntimeProvider, { runtime }, createElement(Marker))
    if (!conversation) return marker
    return createElement(
      HistoryContentWindowContext.Provider,
      { value: { messages: conversation, wanted: NO_ROWS, publish: () => {} } },
      marker,
    )
  }

  const unseenAfter = (seconds: number) => act(() => publishUnseenSince(new Map([['s1', seconds * 1000]])))

  const shows = (text: string) => waitFor(() => expect(screen.getByTestId('marker').textContent).toBe(text))

  it('counts against the messages assistant-ui holds when the thread does not window them', async () => {
    render(createElement(Harness, { held: CONVERSATION }))
    await shows('none')
    unseenAfter(4)
    await shows('m5:5:3')
  })

  it('counts against the whole conversation when assistant-ui holds only its last rows', async () => {
    render(createElement(Harness, { held: CONVERSATION.slice(6), conversation: CONVERSATION }))
    unseenAfter(2)
    // The first unseen row is one assistant-ui does not hold; its index is its row in the conversation.
    await shows('m3:3:5')
  })
})
