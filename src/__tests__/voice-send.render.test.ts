// @vitest-environment happy-dom
/**
 * The voice send of a remote client page (F-24): while a reply runs it is
 * queued or added to the reply as the voice settings say; "send now" stops
 * the reply, hands back the message saved for the next turn, waits for the
 * stop and sends both; a second send while it waits joins it.
 */
import { createElement, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  useComposerRuntime,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react'

import { updateVoiceSettings, DEFAULT_VOICE_SETTINGS } from '../browser/webview/remote/voiceSettings'
import { ComposerDeliveryContext } from '../components/assistant-ui/inject-message-context'
import { PendingMessageContext } from '../components/assistant-ui/next-message-strip'
import { ComposerCancelStateContext } from '../components/assistant-ui/thread-contexts'
import { VOICE_STOP_WAIT_MS, useVoiceSend } from '../components/assistant-ui/use-voice-send'

const onNew = vi.fn(async (_message: AppendMessage) => {})
const deliveries: string[] = []
const onCancel = vi.fn()
let setRunning: (running: boolean) => void = () => {}
let voiceSend: ReturnType<typeof useVoiceSend> = () => {}
let composerText: () => string = () => ''

function Probe() {
  voiceSend = useVoiceSend()
  const composer = useComposerRuntime()
  composerText = () => composer.getState().text
  return null
}

function Harness({ pending }: { pending: string | null }) {
  const [running, update] = useState(true)
  setRunning = update
  const messages: ThreadMessageLike[] = []
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    convertMessage: m => m,
    isRunning: running,
    onNew,
  })
  return createElement(
    AssistantRuntimeProvider,
    { runtime },
    createElement(
      ComposerDeliveryContext.Provider,
      { value: { setNextDelivery: delivery => deliveries.push(delivery) } },
      createElement(
        ComposerCancelStateContext.Provider,
        { value: { isStopping: false, onCancel } },
        createElement(PendingMessageContext.Provider, { value: pending }, createElement(Probe)),
      ),
    ),
  )
}

function sentTexts(): string[] {
  return onNew.mock.calls.map(([message]) =>
    message.content.map(part => (part.type === 'text' ? part.text : '')).join(''),
  )
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  onNew.mockClear()
  onCancel.mockClear()
  deliveries.length = 0
  updateVoiceSettings(DEFAULT_VOICE_SETTINGS)
})

describe('the voice send', () => {
  it('is queued for after a running reply, or added to it, as the settings say', () => {
    render(createElement(Harness, { pending: null }))
    act(() => voiceSend('first', 'normal'))
    expect(deliveries).toEqual(['next'])
    updateVoiceSettings({ whileRunning: 'inject' })
    act(() => voiceSend('second', 'normal'))
    expect(deliveries).toEqual(['next', 'inject'])
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('stops the reply, hands back the saved next message and sends both once stopped', async () => {
    render(createElement(Harness, { pending: 'queued earlier' }))
    act(() => voiceSend('change course', 'now'))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onNew).not.toHaveBeenCalled()
    expect(composerText()).toBe('queued earlier')
    act(() => voiceSend('and check the docs', 'normal'))
    act(() => setRunning(false))
    await act(async () => {})
    expect(sentTexts()).toEqual(['queued earlier\nchange course\nand check the docs'])
  })

  it('sends anyway when the reply does not stop in time', async () => {
    vi.useFakeTimers()
    render(createElement(Harness, { pending: null }))
    act(() => voiceSend('now please', 'now'))
    expect(onNew).not.toHaveBeenCalled()
    await act(async () => {
      vi.advanceTimersByTime(VOICE_STOP_WAIT_MS)
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(deliveries).toEqual(['next'])
    expect(composerText()).not.toBe('now please')
  })
})
