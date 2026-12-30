// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import type { AppendMessage } from '@assistant-ui/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useComposerSubmit } from '../../../browser/webview/useComposerSubmit'
import { useInjectRestoreFiles } from '../../../browser/webview/useInjectRestoreFiles'

/** A composer that a send empties, as the real one does. */
let text = ''
const addAttachment = vi.fn(async () => {})
const runtime = {
  thread: { composer: { getState: () => ({ text }), setText: (next: string) => { text = next }, addAttachment } },
}
let refuse: Array<() => void>
const submitComposerMessage = vi.fn(async () => {})

beforeEach(() => {
  text = ''
  refuse = []
  vi.clearAllMocks()
})
afterEach(cleanup)

function open(needsFolder?: { confirmSend: () => Promise<boolean>; onStepMissing: (step: string) => void }) {
  const { result } = renderHook(() => {
    const { giveBackMessage } = useInjectRestoreFiles({
      state: { injectRestore: undefined } as never, runtime: runtime as never, onRemoveInjectMessage: undefined,
    })
    return useComposerSubmit({
      state: { transcriptMessages: [] } as never,
      readOnly: false,
      activeSessionId: 's1',
      submitPrompt: vi.fn(async () => {}),
      submitComposerMessage,
      interceptComposerText: undefined,
      onSendInForkedSession: undefined,
      onAdoptDefaultSelection: undefined,
      snapshotRef: {
        current: needsFolder ? ({ sessionId: 's1', needsProjectFolder: true, messageCount: 0, modelCatalogLoadEnded: true } as never) : null,
      },
      runtimeBusyRef: { current: false },
      lockToBottomRef: { current: false },
      nextDeliveryRef: { current: undefined },
      findViewport: () => null,
      setRestoreComposerText: vi.fn(),
      confirmSend: () => new Promise<boolean>(resolve => refuse.push(() => resolve(false))),
      giveBack: giveBackMessage,
      ...needsFolder,
    })
  })
  return (said: string, attachments: unknown[] = []) => {
    text = ''
    void result.current.onNew({
      role: 'user', content: [{ type: 'text', text: said }], attachments, metadata: { custom: {} },
      parentId: null, sourceId: null, runConfig: undefined,
    } as unknown as AppendMessage)
  }
}
const goBack = (index: number) => act(async () => refuse[index]!())

describe('a message the person takes back at the notice', () => {
  it('stands ahead of what was typed meanwhile', async () => {
    const send = open()
    const file = new File(['x'], 'shot.png')
    send('fix the tests', [{ id: 'a1', file }])
    text = 'one more thing'
    await goBack(0)
    expect(text).toBe('fix the tests\n\none more thing')
    expect(addAttachment).toHaveBeenCalledWith(file)
    expect(submitComposerMessage).not.toHaveBeenCalled()
  })

  it('does not replace another one taken back before it, and keeps their order', async () => {
    const send = open()
    send('fix the tests')
    send('and the docs')
    text = 'typed since'
    await goBack(0)
    await goBack(1)
    expect(text).toBe('fix the tests\n\nand the docs\n\ntyped since')
  })

  it('leaves the draft alone when it was only a file', async () => {
    const send = open()
    send('', [{ id: 'a1', file: new File(['x'], 'shot.png') }])
    text = '  typed since'
    await goBack(0)
    expect(text).toBe('  typed since')
    expect(addAttachment).toHaveBeenCalledTimes(1)
  })

  it('comes back whole, unasked, when the session still needs a folder', async () => {
    const needsFolder = { confirmSend: vi.fn(async () => true), onStepMissing: vi.fn() }
    const send = open(needsFolder)
    const file = new File(['x'], 'shot.png')
    await act(async () => send('fix the tests', [{ id: 'a1', file }]))
    expect(text).toBe('fix the tests')
    expect(addAttachment).toHaveBeenCalledWith(file)
    expect(needsFolder.onStepMissing.mock.calls).toEqual([['folder']])
    expect(needsFolder.confirmSend).not.toHaveBeenCalled()
    expect(submitComposerMessage).not.toHaveBeenCalled()
  })

  it('stands alone in an empty composer, also the second time', async () => {
    const send = open()
    send('fix the tests')
    await goBack(0)
    send('fix the tests')
    await goBack(1)
    expect(text).toBe('fix the tests')
  })
})
