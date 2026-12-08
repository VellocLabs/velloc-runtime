// @vitest-environment happy-dom
import { createElement as h, type FC } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useAssistantState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react'

/**
 * Pins the vendored `@assistant-ui/core` patch (`patches/@assistant-ui+core+*.patch`): a message that leaves
 * the list given to the external-store runtime leaves its message repository too. Unpatched, a message
 * dropped from the middle of the list stays behind as a sibling branch of the one that took its place.
 * Fails after an @assistant-ui upgrade if the patch did not apply.
 */

afterEach(() => {
  cleanup()
})

const message = (id: string): ThreadMessageLike => ({
  id,
  role: 'assistant',
  content: [{ type: 'text', text: id }],
})

const A = message('a')
const B = message('b')
const C = message('c')
const D = message('d')

const Row: FC = () => {
  const id = useAssistantState(s => s.message.id)
  const branches = useAssistantState(s => s.message.branchCount)
  return h('div', { 'data-slot': 'row' }, `${id}:${branches}`)
}

const ROW_COMPONENTS = { Message: Row }

const Harness: FC<{ messages: readonly ThreadMessageLike[]; running?: boolean }> = ({ messages, running = false }) => {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    convertMessage: m => m,
    isRunning: running,
    onNew: async () => {},
  })
  return h(
    AssistantRuntimeProvider,
    { runtime },
    h(
      ThreadPrimitive.Root,
      null,
      h(ThreadPrimitive.Messages, { components: ROW_COMPONENTS } as never),
    ),
  )
}

const rows = (container: HTMLElement): string[] =>
  Array.from(container.querySelectorAll('[data-slot="row"]')).map(el => el.textContent ?? '')

/** assistant-ui publishes a new list to its state after the render that handed it over. */
const showsRows = (container: HTMLElement, expected: string[]) =>
  waitFor(() => expect(rows(container)).toEqual(expected))

describe('a message dropped from the external-store list', () => {
  it('leaves no sibling branch behind when it is dropped from the middle', async () => {
    const view = render(h(Harness, { messages: [A, B, C, D] }))
    await showsRows(view.container, ['a:1', 'b:1', 'c:1', 'd:1'])
    view.rerender(h(Harness, { messages: [A, D] }))
    await showsRows(view.container, ['a:1', 'd:1'])
  })

  it('takes a dropped message back where it was', async () => {
    const view = render(h(Harness, { messages: [A, B, C, D] }))
    view.rerender(h(Harness, { messages: [A, D] }))
    await showsRows(view.container, ['a:1', 'd:1'])
    view.rerender(h(Harness, { messages: [A, B, C, D] }))
    await showsRows(view.container, ['a:1', 'b:1', 'c:1', 'd:1'])
  })

  it('keeps the list as given when a later message takes the place of an earlier one', async () => {
    const view = render(h(Harness, { messages: [A, B, C, D] }))
    view.rerender(h(Harness, { messages: [C, D] }))
    await showsRows(view.container, ['c:1', 'd:1'])
    view.rerender(h(Harness, { messages: [B, D] }))
    await showsRows(view.container, ['b:1', 'd:1'])
  })

  // The thread gives this reply a row after the conversation's own, and tells it by its id.
  it('names the reply it expects while a turn runs, and keeps it last when a message is dropped', async () => {
    const ask: ThreadMessageLike = { id: 'u', role: 'user', content: [{ type: 'text', text: 'ask' }] }
    const view = render(h(Harness, { messages: [A, B, ask], running: true }))
    const expected = () => rows(view.container).at(-1) ?? ''
    await waitFor(() => expect(rows(view.container).slice(0, 3)).toEqual(['a:1', 'b:1', 'u:1']))
    expect(rows(view.container)).toHaveLength(4)
    expect(expected()).toMatch(/^__optimistic__.+:1$/)
    view.rerender(h(Harness, { messages: [B, ask], running: true }))
    await waitFor(() => expect(rows(view.container).slice(0, -1)).toEqual(['b:1', 'u:1']))
    expect(expected()).toMatch(/^__optimistic__.+:1$/)
  })
})
