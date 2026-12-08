// @vitest-environment happy-dom
import { createElement as h, type FC } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useAui,
  useAuiEvent,
  useAuiState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react'

/**
 * Pins the vendored `@assistant-ui/core` patch (`patches/@assistant-ui+core+*.patch`): a message whose edit
 * composer is not editing carries a light composer client with the same state, methods and events, and the
 * full client (with its attachment lookup) is mounted only while that message is being edited (F-22).
 */

type Api = ReturnType<typeof useAui>

const MESSAGES: ThreadMessageLike[] = Array.from({ length: 6 }, (_, i) => ({
  id: `m${i}`,
  role: i % 2 === 0 ? 'user' : 'assistant',
  content: [{ type: 'text', text: `text ${i}` }],
}))

const apis = new Map<string, Api>()

const Row: FC = () => {
  const id = useAuiState(s => s.message.id)
  apis.set(id, useAui())
  const editing = useAuiState(s => s.message.composer.isEditing)
  return h('div', { 'data-slot': 'row', 'data-id': id }, editing ? 'editing' : 'idle')
}

const EditRow: FC = () => {
  const id = useAuiState(s => s.message.id)
  apis.set(id, useAui())
  const text = useAuiState(s => s.message.composer.text)
  return h('div', { 'data-slot': 'edit-row', 'data-id': id }, text)
}

const COMPONENTS = { Message: Row, EditComposer: EditRow }

const sent: { messageId?: string }[] = []

const SendListener: FC = () => {
  useAuiEvent('composer.send', event => {
    sent.push(event as { messageId?: string })
  })
  return null
}

const Harness: FC = () => {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: MESSAGES,
    convertMessage: m => m,
    isRunning: false,
    onNew: async () => {},
    onEdit: async () => {},
  })
  return h(
    AssistantRuntimeProvider,
    { runtime },
    h(SendListener),
    h(ThreadPrimitive.Root, null, h(ThreadPrimitive.Messages, { components: COMPONENTS } as never)),
  )
}

/** The composer runtime class shared by the thread and message composers. */
function composerRuntimeProto(): object {
  const { unmount } = render(h(Harness))
  const rt = apis.get('m0')!.message().composer().__internal_getRuntime!() as object
  unmount()
  apis.clear()
  let proto = Object.getPrototypeOf(rt) as object
  while (!Object.prototype.hasOwnProperty.call(proto, 'unstable_on')) proto = Object.getPrototypeOf(proto)
  return proto
}

/** Mounts the harness while counting event subscriptions made on message (edit) composers. */
function mountCountingEditSubscriptions() {
  const proto = composerRuntimeProto() as { unstable_on: (...args: unknown[]) => unknown }
  const original = proto.unstable_on
  let editSubscriptions = 0
  vi.spyOn(proto, 'unstable_on').mockImplementation(function (this: { path?: { composerSource?: string } }, ...args) {
    if (this.path?.composerSource === 'edit') editSubscriptions += 1
    return original.apply(this, args)
  })
  const view = render(h(Harness))
  return { view, editSubscriptions: () => editSubscriptions }
}

afterEach(() => {
  cleanup()
  apis.clear()
  sent.length = 0
  vi.restoreAllMocks()
})

describe('message edit composer', () => {
  it('wires the three composer events for every message, as the full client does', () => {
    const { view, editSubscriptions } = mountCountingEditSubscriptions()

    expect(view.container.querySelectorAll('[data-slot="row"]')).toHaveLength(MESSAGES.length)
    expect(editSubscriptions()).toBe(3 * MESSAGES.length)
  })

  it('gives an idle message the idle edit-composer state and methods', () => {
    render(h(Harness))
    const composer = apis.get('m2')!.message().composer()
    const state = composer.getState()

    expect(state).toMatchObject({ type: 'edit', isEditing: false, text: '', attachments: [] })
    for (const method of ['setText', 'send', 'cancel', 'beginEdit', 'reset', 'attachment'] as const) {
      expect(typeof composer[method]).toBe('function')
    }
    expect(() => composer.attachment({ index: 0 })).toThrow(/out of bounds/)
    // The light client shares one frozen empty list; the full client maps a lookup into a new one.
    expect(Object.isFrozen(state.attachments)).toBe(true)
    expect(apis.get('m3')!.message().composer().getState().attachments).toBe(state.attachments)
  })

  it('mounts the full composer while one message is edited, and returns to idle on cancel', async () => {
    const { view, editSubscriptions } = mountCountingEditSubscriptions()

    await act(async () => {
      apis.get('m2')!.message().composer().beginEdit()
    })
    const editRow = view.container.querySelector('[data-slot="edit-row"]')
    expect(editRow?.getAttribute('data-id')).toBe('m2')
    expect(editRow?.textContent).toBe('text 2')
    expect(editSubscriptions()).toBe(3 * MESSAGES.length + 3)

    await act(async () => {
      apis.get('m2')!.message().composer().setText('changed')
    })
    expect(view.container.querySelector('[data-slot="edit-row"]')?.textContent).toBe('changed')

    await act(async () => {
      apis.get('m2')!.message().composer().cancel()
    })
    expect(view.container.querySelector('[data-slot="edit-row"]')).toBeNull()
    expect(view.container.querySelectorAll('[data-slot="row"]')).toHaveLength(MESSAGES.length)
    expect(apis.get('m2')!.message().composer().getState().isEditing).toBe(false)
  })
  it('ends an edit begun and sent in the same tick, before the swap render', async () => {
    const { container } = render(h(Harness))

    await act(async () => {
      const composer = apis.get('m2')!.message().composer()
      composer.beginEdit()
      composer.send()
    })

    expect(container.querySelector('[data-slot="edit-row"]')).toBeNull()
    expect(apis.get('m2')!.message().composer().getState().isEditing).toBe(false)
  })

  it('ends an edit on send and returns the message to idle', async () => {
    const { container } = render(h(Harness))

    await act(async () => {
      apis.get('m4')!.message().composer().beginEdit()
    })
    expect(container.querySelector('[data-slot="edit-row"]')?.getAttribute('data-id')).toBe('m4')
    await act(async () => {
      await apis.get('m4')!.message().composer().send()
    })

    expect(container.querySelector('[data-slot="edit-row"]')).toBeNull()
    expect(apis.get('m4')!.message().composer().getState().isEditing).toBe(false)
  })
})
