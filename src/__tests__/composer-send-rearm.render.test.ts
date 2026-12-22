// @vitest-environment happy-dom
/**
 * The Send button after a click: a refused send, which hands the draft back
 * before any render shows the composer empty, leaves the button usable, and a
 * send whose quote cards have not left yet cannot go out twice.
 */
import { createElement, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  useExternalStoreRuntime,
  type AssistantRuntime,
  type AttachmentAdapter,
  type ThreadMessageLike,
} from '@assistant-ui/react'
import { ComposerAction } from '../components/assistant-ui/thread'
import { ComposerPassagesProvider } from '../components/assistant-ui/composer-passages'
import { TooltipProvider } from '../components/ui/tooltip'
import { createPassageDraftStore, type PassageDraftStore } from '../browser/webview/capturedPassages'
import { ComposerTextRestore } from '../browser/webview/ThreadComposerSync'

vi.mock('../browser/webview/i18n', () => ({
  useT: () => (key: string) => key,
}))

afterEach(() => cleanup())

const NO_MESSAGES: ThreadMessageLike[] = []

function mount(options: {
  onNew: (text: string, controls: { setText: (text: string) => void; restore: (text: string) => void }) => void
  store?: PassageDraftStore
  attachments?: AttachmentAdapter
}) {
  let runtime!: AssistantRuntime
  function Harness() {
    const [restoring, setRestoring] = useState<string | null>(null)
    runtime = useExternalStoreRuntime<ThreadMessageLike>({
      messages: NO_MESSAGES,
      convertMessage: m => m,
      isRunning: false,
      onNew: async message => {
        const part = message.content[0]
        options.onNew(part?.type === 'text' ? part.text : '', {
          setText: text => runtime.thread.composer.setText(text),
          restore: setRestoring,
        })
      },
      ...(options.attachments ? { adapters: { attachments: options.attachments } } : {}),
    })
    return createElement(
      TooltipProvider,
      null,
      createElement(
        AssistantRuntimeProvider,
        { runtime },
        createElement(
          ComposerPassagesProvider,
          { store: options.store ?? null },
          createElement(ComposerPrimitive.Root, null, createElement(ComposerAction)),
          restoring !== null
            && createElement(ComposerTextRestore, { text: restoring, onDone: () => setRestoring(null) }),
        ),
      ),
    )
  }
  const { container } = render(createElement(Harness))
  const send = () => container.querySelector('[data-testid="composer-send"]') as HTMLButtonElement
  const usable = () => waitFor(() => expect(send().disabled).toBe(false))
  return {
    composer: () => runtime.thread.composer,
    send,
    usable,
    click: async () => {
      await usable()
      await act(async () => { fireEvent.click(send()) })
    },
  }
}

function addCard(store: PassageDraftStore) {
  store.replace(['a quoted passage'])
  expect(store.getPassages()).toHaveLength(1)
}

describe('the Send button after a click', () => {
  it('works again when the send is refused before the composer renders empty', async () => {
    const sent: string[] = []
    const view = mount({
      onNew: (text, { setText }) => {
        sent.push(text)
        if (sent.length === 1) setText(text)
      },
    })
    await act(async () => { view.composer().setText('hello') })
    await view.click()
    expect(sent).toEqual(['hello'])
    expect(view.composer().getState().text).toBe('hello')
    await view.usable()

    await view.click()
    expect(sent).toEqual(['hello', 'hello'])
    expect(view.composer().getState().text).toBe('')
  })

  it('works again when the refused text comes back through the thread', async () => {
    const view = mount({ onNew: (text, { restore }) => restore(text) })
    await act(async () => { view.composer().setText('hello') })
    await view.click()
    await waitFor(() => expect(view.composer().getState().text).toBe('hello'))
    await view.usable()
  })

  it('works again when a refused send hands its quote cards back at once', async () => {
    const store = createPassageDraftStore()
    const view = mount({
      store,
      onNew: (text, { setText }) => {
        const taken = store.takeForSend(text)
        expect(taken).toHaveLength(1)
        store.restore(taken)
        setText(text)
      },
    })
    act(() => addCard(store))
    await act(async () => { view.composer().setText('hello') })
    await view.click()
    expect(store.getPassages()).toHaveLength(1)
    await view.usable()
  })

  it('stays inert while the quote cards wait for an attachment, so they go out once', async () => {
    const store = createPassageDraftStore()
    let finishUpload!: () => void
    const uploaded = new Promise<void>(resolve => { finishUpload = resolve })
    const onNew = vi.fn((text: string) => { store.takeForSend(text) })
    const view = mount({
      store,
      onNew,
      attachments: {
        accept: '*',
        add: async ({ file }) => ({
          id: 'a', type: 'document', name: file.name, contentType: file.type, file,
          status: { type: 'requires-action', reason: 'composer-send' },
        }),
        send: async attachment => {
          await uploaded
          return { ...attachment, content: [], status: { type: 'complete' } }
        },
        remove: async () => {},
      },
    })
    act(() => addCard(store))
    await act(async () => { view.composer().setText('hello') })
    await act(async () => { await view.composer().addAttachment(new File(['x'], 'x.txt', { type: 'text/plain' })) })
    await view.click()
    expect(store.getPassages()).toHaveLength(1)
    await waitFor(() => expect(view.send().disabled).toBe(true))
    await act(async () => { fireEvent.click(view.send()) })
    expect(onNew).not.toHaveBeenCalled()

    await act(async () => { finishUpload(); await uploaded })
    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1))
    expect(store.getPassages()).toHaveLength(0)
    await act(async () => { view.composer().setText('next') })
    await view.usable()
  })
})
