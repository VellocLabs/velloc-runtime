// @vitest-environment happy-dom
/**
 * The composer's voice conversation button (F-24): offered on a remote client
 * page that can dictate and speak, it opens the call panel, sends what was
 * said after a pause or a send command, reads the reply aloud with the
 * microphone still open, opens the voice settings and ends from the panel.
 */
import { createElement, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react'

import { I18nProvider } from '../browser/webview/i18n'
import { RuntimeReadyContext } from '../browser/webview/RuntimeConnectionBanner'
import type { SpeechResultEvent } from '../browser/webview/remote/speechDictation'
import { RemoteClientPageContext } from '../components/assistant-ui/session-rail-context'
import { Composer } from '../components/assistant-ui/thread'
import { TooltipProvider } from '../components/ui/tooltip'

class FakeRecognition {
  static instances: FakeRecognition[] = []
  lang = ''
  continuous = false
  interimResults = false
  onresult: ((event: SpeechResultEvent) => void) | null = null
  onerror: ((event: { error?: string }) => void) | null = null
  onend: (() => void) | null = null
  onaudiostart: (() => void) | null = null
  onaudioend: (() => void) | null = null
  start = vi.fn()
  stop = vi.fn()
  abort = vi.fn()
  constructor() {
    FakeRecognition.instances.push(this)
  }
  say(text: string) {
    this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] })
  }
}

class FakeUtterance {
  lang = ''
  voice: unknown = null
  onend: (() => void) | null = null
  onerror: (() => void) | null = null
  text: string
  constructor(text: string) {
    this.text = text
  }
}

const spoken: FakeUtterance[] = []
const synth = {
  getVoices: () => [],
  speak: vi.fn((utterance: FakeUtterance) => spoken.push(utterance)),
  cancel: vi.fn(),
}

const page = globalThis as unknown as { happyDOM: { setURL(url: string): void } }

function stubVoiceSupport({ speech = true } = {}) {
  page.happyDOM.setURL('http://127.0.0.1:47615/')
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('webkitSpeechRecognition', FakeRecognition)
  vi.stubGlobal('speechSynthesis', speech ? synth : undefined)
  vi.stubGlobal('SpeechSynthesisUtterance', speech ? FakeUtterance : undefined)
}

let setThread: (next: { messages: ThreadMessageLike[]; isRunning: boolean }) => void = () => {}
const onNew = vi.fn(async (_message: AppendMessage) => {})

function Harness({ runtimeReady = true }: { runtimeReady?: boolean }) {
  const [thread, update] = useState<{ messages: ThreadMessageLike[]; isRunning: boolean }>({
    messages: [],
    isRunning: false,
  })
  setThread = update
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: thread.messages,
    convertMessage: m => m,
    isRunning: thread.isRunning,
    onNew,
  })
  return createElement(
    TooltipProvider,
    null,
    createElement(
      I18nProvider,
      { locale: 'en' as const },
      createElement(
        AssistantRuntimeProvider,
        { runtime },
        createElement(
          RuntimeReadyContext.Provider,
          { value: runtimeReady },
          createElement(
            RemoteClientPageContext.Provider,
            { value: true },
            createElement(Composer, { isForeground: true }),
          ),
        ),
      ),
    ),
  )
}

const callButton = () => screen.queryByTestId('composer-voice-call')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  FakeRecognition.instances = []
  spoken.length = 0
  synth.speak.mockClear()
  synth.cancel.mockClear()
  onNew.mockClear()
})

describe('voice conversation button', () => {
  it('is not offered in a browser that cannot speak', () => {
    stubVoiceSupport({ speech: false })
    render(createElement(Harness, {}))
    expect(screen.queryByTestId('composer-dictation')).not.toBeNull()
    expect(callButton()).toBeNull()
  })

  it('sends after a pause, reads the reply and listens again', async () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('connecting')
    const mic = FakeRecognition.instances[0]!
    act(() => mic.onaudiostart?.())
    expect(screen.getByTestId('voice-call-caption').textContent).toBe('Listening')
    act(() => mic.say('run the tests'))
    expect(screen.getByTestId('voice-call-line').textContent).toBe('run the tests')

    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1), { timeout: 3000 })
    const sent = onNew.mock.calls[0]![0]
    expect(sent.content).toEqual([expect.objectContaining({ type: 'text', text: 'run the tests' })])
    expect(mic.abort).not.toHaveBeenCalled()
    expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('thinking')

    act(() =>
      setThread({
        messages: [
          { id: 'u1', role: 'user', content: 'run the tests' },
          { id: 'a1', role: 'assistant', content: 'All tests pass. Nothing else to do.' },
        ],
        isRunning: false,
      }),
    )
    await waitFor(() => expect(spoken.map(u => u.text)).toEqual(['All tests pass.']))
    expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('speaking')
    act(() => spoken[0]!.onend?.())
    await waitFor(() => expect(spoken.map(u => u.text)).toEqual(['All tests pass.', 'Nothing else to do.']))
    act(() => spoken[1]!.onend?.())
    await waitFor(() =>
      expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('listening'),
    )
    expect(FakeRecognition.instances).toHaveLength(1)
  })

  it('sends at once on a send command and shows the countdown before a pause sends', async () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    const mic = FakeRecognition.instances[0]!
    act(() => mic.onaudiostart?.())
    act(() => mic.say('run the tests'))
    expect(screen.getByTestId('voice-countdown')).not.toBeNull()
    fireEvent.click(screen.getByTestId('voice-countdown'))
    expect(screen.queryByTestId('voice-countdown')).toBeNull()
    expect(screen.getByTestId('voice-call-line').textContent).toBe('')
    act(() =>
      mic.onresult?.({
        resultIndex: 0,
        results: [
          Object.assign([{ transcript: 'run the tests' }], { isFinal: true }),
          Object.assign([{ transcript: 'check the docs send it' }], { isFinal: true }),
        ],
      }),
    )
    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1))
    expect(onNew.mock.calls[0]![0].content).toEqual([
      expect.objectContaining({ type: 'text', text: 'check the docs' }),
    ])
  })

  it('opens the voice settings from the panel and from the dictation language list', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    fireEvent.click(screen.getByTestId('voice-call-settings'))
    expect(screen.getByTestId('voice-settings')).not.toBeNull()
    expect(screen.getAllByTestId('voice-command-row')).toHaveLength(14)
    fireEvent.click(screen.getByTestId('voice-settings-done'))
    expect(screen.queryByTestId('voice-settings')).toBeNull()
    fireEvent.click(screen.getByTestId('voice-call-end'))

    fireEvent.click(screen.getByTestId('composer-dictation-language'))
    fireEvent.click(screen.getByTestId('composer-voice-settings'))
    expect(screen.getByTestId('voice-settings')).not.toBeNull()
  })

  it('ends from the panel', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    fireEvent.click(screen.getByTestId('voice-call-end'))
    expect(screen.queryByTestId('voice-call-panel')).toBeNull()
    expect(FakeRecognition.instances[0]!.abort).toHaveBeenCalled()
    expect(callButton()!.getAttribute('aria-pressed')).toBe('false')
  })

  it('ends when the composer stops taking text', () => {
    stubVoiceSupport()
    const view = render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    expect(screen.getByTestId('voice-call-panel')).not.toBeNull()
    view.rerender(createElement(Harness, { runtimeReady: false }))
    expect(screen.queryByTestId('voice-call-panel')).toBeNull()
    expect(FakeRecognition.instances[0]!.abort).toHaveBeenCalled()
  })

  it('says a refused microphone in its own words', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    act(() => FakeRecognition.instances[0]!.onerror?.({ error: 'not-allowed' }))
    expect(screen.queryByTestId('voice-call-panel')).toBeNull()
    expect(callButton()!.getAttribute('data-failure')).toBe('denied')
  })

  it('keeps dictation aside while a call holds the microphone', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    const dictation = () => screen.getByTestId('composer-dictation') as HTMLButtonElement
    expect(dictation().disabled).toBe(false)
    fireEvent.click(callButton()!)
    expect(dictation().disabled).toBe(true)
    fireEvent.click(screen.getByTestId('voice-call-end'))
    expect(dictation().disabled).toBe(false)
  })

  it('waits for the reply to a message sent while an earlier turn still ran', async () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    const earlier: ThreadMessageLike[] = [
      { id: 'u0', role: 'user', content: 'first' },
      { id: 'a0', role: 'assistant', content: 'Working.' },
    ]
    act(() => setThread({ messages: earlier, isRunning: true }))
    fireEvent.click(callButton()!)
    const mic = FakeRecognition.instances[0]!
    act(() => mic.onaudiostart?.())
    act(() => mic.say('also check the docs'))
    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1), { timeout: 3000 })
    act(() =>
      setThread({
        messages: [...earlier, { id: 'u1', role: 'user', content: 'also check the docs' }],
        isRunning: false,
      }),
    )
    expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('thinking')
    expect(FakeRecognition.instances).toHaveLength(1)
    act(() =>
      setThread({
        messages: [
          ...earlier,
          { id: 'u1', role: 'user', content: 'also check the docs' },
          { id: 'a1', role: 'assistant', content: 'Docs are fine.' },
        ],
        isRunning: false,
      }),
    )
    await waitFor(() => expect(spoken.map(u => u.text)).toEqual(['Docs are fine.']))
  })
})
