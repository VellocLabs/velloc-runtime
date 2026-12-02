// @vitest-environment happy-dom
/**
 * The composer's send before the session is ready: the library send, which
 * empties the box, is not called until the session is ready; a send made
 * again keeps the kept one, and a cancel drops it.
 */
import { createElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

const composer = vi.hoisted(() => ({
  send: vi.fn(),
  getState: () => ({ text: 'hello', attachments: [] }),
}))

vi.mock('@assistant-ui/react', () => ({
  useComposerRuntime: () => composer,
  useThreadRuntime: () => ({ append: vi.fn() }),
}))
vi.mock('../components/assistant-ui/composer-passages', () => ({
  useComposerPassages: () => null,
  usePassageList: () => [],
}))

import { createComposerSendHold } from '../browser/webview/composerSendHold'
import {
  ComposerSendHoldContext,
  useComposerSendWaiting,
} from '../components/assistant-ui/inject-message-context'
import { useComposerSend } from '../components/assistant-ui/use-composer-send'

function mount(hold: ReturnType<typeof createComposerSendHold> | null) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(ComposerSendHoldContext.Provider, { value: hold }, children)
  return renderHook(() => ({ ...useComposerSend(), waiting: useComposerSendWaiting() }), { wrapper })
}

describe('the composer send before the session is ready', () => {
  it('keeps the text in the box, shows as waiting, and sends when the session is ready', () => {
    composer.send.mockClear()
    const hold = createComposerSendHold()
    const { result } = mount(hold)

    act(() => result.current.send())
    expect(composer.send).not.toHaveBeenCalled()
    expect(result.current.waiting).toBe(true)

    act(() => hold.setReady(true))
    expect(composer.send).toHaveBeenCalledTimes(1)
    expect(result.current.waiting).toBe(false)
  })

  it('a send made again while one is kept keeps it: one message goes out', () => {
    composer.send.mockClear()
    const hold = createComposerSendHold()
    const { result } = mount(hold)

    act(() => result.current.send())
    act(() => result.current.send())
    act(() => result.current.send())
    expect(result.current.waiting).toBe(true)

    act(() => hold.setReady(true))
    expect(composer.send).toHaveBeenCalledTimes(1)
  })

  it('a cancel drops the kept send', () => {
    composer.send.mockClear()
    const hold = createComposerSendHold()
    const { result } = mount(hold)

    act(() => result.current.send())
    act(() => hold.cancel())
    expect(result.current.waiting).toBe(false)

    act(() => hold.setReady(true))
    expect(composer.send).not.toHaveBeenCalled()
  })

  it('sends at once in a ready session, and where no hold is mounted', () => {
    composer.send.mockClear()
    const hold = createComposerSendHold()
    hold.setReady(true)
    const ready = mount(hold)
    act(() => ready.result.current.send())
    const bare = mount(null)
    act(() => bare.result.current.send())
    expect(composer.send).toHaveBeenCalledTimes(2)
  })
})
