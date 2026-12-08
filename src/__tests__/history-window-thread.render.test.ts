// @vitest-environment happy-dom
import { createElement as h, useCallback, useMemo, useState, type FC } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  useAssistantState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react'
import {
  HistoryContentWindowContext,
  nextWantedRows,
  windowMessages,
} from '../browser/webview/historyContentWindow'
import { ESTIMATED_MESSAGE_HEIGHT_PX } from '../browser/webview/messageVirtualization'
import { VirtualizedThreadMessages } from '../components/assistant-ui/virtualized-thread-messages'

/**
 * The thread's row window against a real assistant-ui runtime (F-22): assistant-ui holds only the rows
 * the list keeps, and every mounted row shows the message of its own conversation index, at the top, in
 * the middle, at the tail, and after a row leaves the conversation.
 */

const VIEWPORT_HEIGHT = 600
const ROW_HEIGHT = ESTIMATED_MESSAGE_HEIGHT_PX
const ROWS = 400

const message = (id: string): ThreadMessageLike => ({
  id,
  role: 'assistant',
  content: [{ type: 'text', text: id }],
})

const CONVERSATION: readonly ThreadMessageLike[] = Array.from({ length: ROWS }, (_, n) =>
  message(`m${n}`),
)

const Row: FC = () => {
  const id = useAssistantState(s => s.message.id)
  return h('span', { 'data-slot': 'row-id' }, id)
}

const ROW_COMPONENTS = { Message: Row }

let viewport: HTMLDivElement
// How many messages the runtime was last given.
let heldCount = 0
const originalGetRect = Element.prototype.getBoundingClientRect

const rect = (top: number, height: number): DOMRect =>
  ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect

const Harness: FC<{ conversation: readonly ThreadMessageLike[] }> = ({ conversation }) => {
  const [wanted, setWanted] = useState<ReadonlySet<number> | null>(null)
  const publish = useCallback((rows: readonly number[]) => {
    setWanted(current => nextWantedRows(current, rows))
  }, [])
  const held = useMemo(() => windowMessages(conversation, wanted), [conversation, wanted])
  heldCount = held.length
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: held,
    convertMessage: m => m,
    isRunning: false,
    onNew: async () => {},
  })
  const contentWindow = useMemo(
    () => ({ messages: conversation, wanted, publish }),
    [conversation, wanted, publish],
  )
  const viewportRef = useMemo(() => ({ current: viewport }), [])
  return h(
    AssistantRuntimeProvider,
    { runtime },
    h(
      HistoryContentWindowContext.Provider,
      { value: contentWindow },
      h(VirtualizedThreadMessages, {
        viewportRef,
        isForeground: true,
        compensateScroll: () => {},
        components: ROW_COMPONENTS as never,
      }),
    ),
  )
}

function scrollTo(top: number): void {
  act(() => {
    Object.defineProperty(viewport, 'scrollTop', {
      value: top,
      configurable: true,
      writable: true,
    })
    viewport.dispatchEvent(new Event('scroll'))
  })
}

/** Each mounted row as `[conversation index, the id of the message it shows]`. */
const shown = (): [number, string][] =>
  Array.from(viewport.querySelectorAll<HTMLElement>('[data-message-index]')).map(slot => [
    Number(slot.dataset.messageIndex),
    slot.querySelector('[data-slot="row-id"]')?.textContent ?? '',
  ])

/** Waits until rows `expected` are mounted and every mounted row shows its own message. */
const showsRows = (conversation: readonly ThreadMessageLike[], expected: readonly number[]) =>
  waitFor(() => {
    const rows = shown()
    const indices = rows.map(([index]) => index)
    for (const index of expected) expect(indices).toContain(index)
    for (const [index, id] of rows) expect(id).toBe(conversation[index]?.id)
  })

const mount = (conversation: readonly ThreadMessageLike[]) =>
  render(h(Harness, { conversation }), { container: viewport, baseElement: document.body })

beforeEach(() => {
  heldCount = 0
  viewport = document.createElement('div')
  document.body.append(viewport)
  Object.defineProperty(viewport, 'clientHeight', { value: VIEWPORT_HEIGHT, configurable: true })
  Object.defineProperty(viewport, 'scrollTop', { value: 0, configurable: true, writable: true })
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const index = (this as HTMLElement).dataset?.messageIndex
    if (index === undefined) return rect(0, VIEWPORT_HEIGHT)
    return rect(Number(index) * ROW_HEIGHT - viewport.scrollTop, ROW_HEIGHT)
  }
})

afterEach(() => {
  cleanup()
  Element.prototype.getBoundingClientRect = originalGetRect
  viewport.remove()
})

describe('the row window against a real runtime', () => {
  it('holds only the rows near the window, and each row shows its own message', async () => {
    mount(CONVERSATION)
    await showsRows(CONVERSATION, [0, ROWS - 1])
    expect(heldCount).toBeGreaterThan(0)
    expect(heldCount).toBeLessThan(ROWS / 2)
    expect(shown().map(([index]) => index)).not.toContain(200)
  })

  it('shows the rows scrolled to in the middle of the conversation, and the first rows again', async () => {
    mount(CONVERSATION)
    await showsRows(CONVERSATION, [0])
    scrollTo(200 * ROW_HEIGHT)
    await showsRows(CONVERSATION, [200, ROWS - 1])
    expect(heldCount).toBeLessThan(ROWS / 2)
    scrollTo(0)
    await showsRows(CONVERSATION, [0, ROWS - 1])
  })

  it('keeps every row on its own message after a row leaves the conversation', async () => {
    const view = mount(CONVERSATION)
    scrollTo(200 * ROW_HEIGHT)
    await showsRows(CONVERSATION, [200])
    const shorter = CONVERSATION.filter((_, index) => index !== 150)
    view.rerender(h(Harness, { conversation: shorter }))
    await showsRows(shorter, [200, shorter.length - 1])
    await waitFor(() => expect(shown().find(([index]) => index === 200)?.[1]).toBe('m201'))
  })
})
