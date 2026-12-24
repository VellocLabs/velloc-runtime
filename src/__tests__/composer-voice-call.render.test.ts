// @vitest-environment happy-dom
/**
 * The composer's voice conversation button (F-24): offered on a remote client
 * page that can dictate and speak, it turns the composer into the call view,
 * sends what was said after a pause or a send command, reads the reply aloud
 * with the microphone still open, names and switches the reader, opens the
 * voice settings, and ends from the same button.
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

import { I18nProvider, resetCatalogs, setCatalog } from '../browser/webview/i18n'
import { en } from '../browser/webview/i18n/messages/en'
import { ja } from '../browser/webview/i18n/messages/ja'
import { RuntimeReadyContext } from '../browser/webview/RuntimeConnectionBanner'
import {
  DICTATION_LANGUAGE_STORAGE_KEY,
  chooseDictationLanguage,
  type SpeechResultEvent,
} from '../browser/webview/remote/speechDictation'
import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_SETTINGS_STORAGE_KEY,
  resetVoicePhrases,
  updateVoiceSettings,
  voiceSettings,
} from '../browser/webview/remote/voiceSettings'
import { shareVoiceCallAcrossPages } from '../browser/webview/remote/activeVoiceCall'
import { keepVoiceLaunch } from '../browser/webview/remote/voiceLaunch'
import { RemoteClientPageContext } from '../components/assistant-ui/session-rail-context'
import { applyFocusMemory } from '../browser/webview/sessionView/focusMemory'
import { ComposerVoiceCallButton } from '../components/assistant-ui/composer-voice-call'
import {
  EMPTY_MOD_UI,
  ModUiContext,
  type ModUiComposerRequest,
  type ModUiContextValue,
} from '../components/assistant-ui/mod-ui-context'
import { VoiceCallPanel } from '../components/assistant-ui/voice-call-panel'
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
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  onerror: (() => void) | null = null
  text: string
  constructor(text: string) {
    this.text = text
  }
}

const spoken: FakeUtterance[] = []
type FakeVoice = { lang: string; name: string; voiceURI: string; localService: boolean }
// A browser that has listed its voices, none of them of a language used here.
const OTHER_VOICES: FakeVoice[] = [{ lang: 'eo', name: 'Zamenhof', voiceURI: 'eo', localService: true }]
let voices = OTHER_VOICES
const synth = {
  getVoices: () => voices,
  speak: vi.fn((utterance: FakeUtterance) => spoken.push(utterance)),
  cancel: vi.fn(),
}

const page = globalThis as unknown as { happyDOM: { setURL(url: string): void } }

function stubVoiceSupport({ speech = true } = {}) {
  page.happyDOM.setURL('http://127.0.0.1:47615/')
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('webkitSpeechRecognition', FakeRecognition)
  // The recognizer's own microphone only.
  vi.stubGlobal('AudioContext', undefined)
  vi.stubGlobal('speechSynthesis', speech ? synth : undefined)
  vi.stubGlobal('SpeechSynthesisUtterance', speech ? FakeUtterance : undefined)
}

let setThread: (next: { messages: ThreadMessageLike[]; isRunning: boolean }) => void = () => {}
const onNew = vi.fn(async (_message: AppendMessage) => {})

function Harness({
  runtimeReady = true,
  modUi,
  isForeground = true,
  sessionId,
}: { runtimeReady?: boolean; modUi?: ModUiContextValue; isForeground?: boolean; sessionId?: string }) {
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
            modUi
              ? createElement(ModUiContext.Provider, { value: modUi }, createElement(Composer, { isForeground: true }))
              : createElement(Composer, { isForeground, sessionId }),
          ),
        ),
      ),
    ),
  )
}

function ActiveChangeHarness({ onChange }: { onChange: (active: boolean) => void }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [],
    convertMessage: m => m,
    isRunning: false,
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
          RemoteClientPageContext.Provider,
          { value: true },
          createElement(ComposerVoiceCallButton, { onActiveChange: onChange }),
        ),
      ),
    ),
  )
}

const callButton = () => screen.queryByTestId('composer-voice-call')

afterEach(() => {
  cleanup()
  chooseDictationLanguage(null)
  document.getElementById('nexus-locales')?.remove()
  vi.unstubAllGlobals()
  FakeRecognition.instances = []
  spoken.length = 0
  synth.speak.mockClear()
  synth.cancel.mockClear()
  onNew.mockClear()
  voices = OTHER_VOICES
  updateVoiceSettings(DEFAULT_VOICE_SETTINGS)
  sessionStorage.clear()
})

describe('voice conversation button', () => {
  it('is not offered in a browser that cannot speak', () => {
    stubVoiceSupport({ speech: false })
    render(createElement(Harness, {}))
    expect(screen.queryByTestId('composer-dictation')).not.toBeNull()
    expect(callButton()).toBeNull()
  })

  it('sends after a pause, reads the reply and listens again', { timeout: 10_000 }, async () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('connecting')
    const mic = FakeRecognition.instances[0]!
    act(() => mic.onaudiostart?.())
    expect(screen.getByTestId('voice-call-caption').textContent).toBe('Listening')
    act(() => mic.say('run the tests'))
    expect(screen.getByTestId('voice-call-line').textContent).toBe('run the tests')

    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1), { timeout: 4000 })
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
    // This browser cannot take the reading out of the sound: the call did not listen meanwhile.
    expect(mic.abort).toHaveBeenCalled()
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(2))
  })

  it('says whether the person can talk over the reading', () => {
    const hint = (listening: boolean) => {
      const { container, unmount } = render(
        createElement(
          I18nProvider,
          { locale: 'en' as const },
          createElement(VoiceCallPanel, {
            mode: 'speaking',
            level: 0,
            heard: '',
            speaking: 'All tests pass.',
            muted: false,
            listening,
            onInterrupt: () => {},
          }),
        ),
      )
      const text = container.querySelector('[role="status"]')!.textContent
      unmount()
      return text
    }
    expect(hint(true)).toContain('Speak or tap to interrupt')
    expect(hint(false)).toContain('Not listening while reading. Tap to interrupt.')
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
    fireEvent.click(callButton()!)

    fireEvent.click(screen.getByTestId('composer-dictation'))
    fireEvent.click(screen.getByTestId('composer-dictation-language'))
    fireEvent.click(screen.getByTestId('composer-voice-settings'))
    expect(screen.getByTestId('voice-settings')).not.toBeNull()
  })

  it('shows the call in the composer in place of the text box, and ends from the same button', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    const input = () => screen.getByTestId('composer-input') as HTMLTextAreaElement
    expect(input().hidden).toBe(false)
    expect(input().getAttribute('data-view-focus')).toBe('composer')
    fireEvent.click(callButton()!)
    const panel = screen.getByTestId('voice-call-panel')
    expect(panel.closest('[data-slot="composer-voice"]')).not.toBeNull()
    expect(input().hidden).toBe(true)
    expect(input().getAttribute('data-view-focus')).toBeNull()
    expect(panel.getAttribute('data-view-focus')).toBe('composer')
    panel.getClientRects = () => [{}] as unknown as DOMRectList
    expect(applyFocusMemory(document, { target: 'composer' })).toBe(true)
    expect(document.activeElement).toBe(panel)
    // The permission mode picker stays in the action row.
    expect(screen.getByTestId('composer-secondary-actions')).not.toBeNull()
    expect(callButton()!.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(callButton()!)
    expect(screen.queryByTestId('voice-call-panel')).toBeNull()
    expect(input().hidden).toBe(false)
    expect(input().getAttribute('data-view-focus')).toBe('composer')
  })

  it('sets a typed draft aside during a call, sends only what was said, and puts the draft back', async () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    const input = () => screen.getByTestId('composer-input') as HTMLTextAreaElement
    fireEvent.change(input(), { target: { value: 'also add logging' } })
    fireEvent.click(callButton()!)
    const mic = FakeRecognition.instances[0]!
    act(() => mic.onaudiostart?.())
    act(() => mic.say('run the tests send it'))
    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1))
    expect(onNew.mock.calls[0]![0].content).toEqual([
      expect.objectContaining({ type: 'text', text: 'run the tests' }),
    ])
    fireEvent.click(callButton()!)
    await waitFor(() => expect(input().value).toBe('also add logging'))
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

  const stubPermission = (state: PermissionState) => {
    const status = Object.assign(new EventTarget(), { state })
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => status } })
    return status
  }
  const settle = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 0))))
  const card = () => screen.queryByTestId('voice-start-card')
  const stubFocus = (focused: boolean) => {
    const page = { focused }
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => page.focused })
    return page
  }

  it.each([
    ['granted', 1, undefined],
    ['prompt', 0, 'ready'],
    ['denied', 0, 'blocked'],
  ] as const)('opened from the desktop to talk with the microphone %s', async (state, calls, kind) => {
    stubVoiceSupport()
    stubPermission(state)
    keepVoiceLaunch('#voice=s-1&voiceMode=talk')
    render(createElement(Harness, { sessionId: 's-1' }))
    await settle()
    expect(FakeRecognition.instances).toHaveLength(calls)
    expect(card()?.getAttribute('data-kind')).toBe(kind)
  })

  it('opened from the desktop to dictate, dictates', async () => {
    stubVoiceSupport()
    stubPermission('granted')
    keepVoiceLaunch('#voice=s-1&voiceMode=dictate')
    render(createElement(Harness, { sessionId: 's-1' }))
    await settle()
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(screen.queryByTestId('voice-call-panel')).toBeNull()
  })

  it('says a press is needed before replies are heard', async () => {
    stubVoiceSupport()
    stubPermission('granted')
    const activation = { hasBeenActive: false }
    Object.defineProperty(navigator, 'userActivation', { configurable: true, value: activation })
    try {
      render(createElement(Harness))
      fireEvent.click(callButton()!)
      act(() => FakeRecognition.instances[0]!.onaudiostart?.())
      const panel = screen.getByTestId('voice-call-panel')
      expect(panel.textContent).toContain(en['remote.voiceStart.pressToHear'])
      activation.hasBeenActive = true
      fireEvent.pointerUp(window)
      expect(panel.textContent).not.toContain(en['remote.voiceStart.pressToHear'])
    } finally {
      Reflect.deleteProperty(navigator, 'userActivation')
    }
  })

  it('ends when a conversation starts in another window of this browser', async () => {
    class Channel {
      static open: Channel[] = []
      onmessage: ((event: unknown) => void) | null = null
      postMessage = vi.fn()
      close = vi.fn()
      constructor() {
        Channel.open.push(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', Channel)
    stubVoiceSupport()
    stubPermission('granted')
    const release = shareVoiceCallAcrossPages()
    render(createElement(Harness, { sessionId: 's-1' }))
    fireEvent.click(callButton()!)
    await settle()
    expect(Channel.open[0]!.postMessage).toHaveBeenCalledTimes(1)
    act(() => Channel.open[0]!.onmessage?.({ data: 'started' }))
    expect(screen.queryByTestId('voice-call-panel')).toBeNull()
    expect(FakeRecognition.instances[0]!.abort).toHaveBeenCalled()
    release()
    expect(Channel.open[0]!.close).toHaveBeenCalled()
  })

  it('shows how to unblock the microphone, and starts in the window come back to once it is allowed', async () => {
    stubVoiceSupport()
    const page = stubFocus(false)
    const status = stubPermission('denied')
    render(createElement(Harness))
    fireEvent.click(callButton()!)
    act(() => FakeRecognition.instances[0]!.onerror?.({ error: 'not-allowed' }))
    await settle()
    expect(card()?.getAttribute('data-kind')).toBe('blocked')
    expect(card()?.textContent).toContain('://settings/content/microphone')
    status.state = 'granted'
    act(() => void status.dispatchEvent(new Event('change')))
    await settle()
    expect(FakeRecognition.instances).toHaveLength(1)
    page.focused = true
    act(() => void window.dispatchEvent(new Event('focus')))
    await settle()
    expect(FakeRecognition.instances).toHaveLength(2)
    expect(card()).toBeNull()
  })

  it('does not start by itself behind another session', async () => {
    stubVoiceSupport()
    stubFocus(true)
    const status = stubPermission('denied')
    const view = render(createElement(Harness))
    fireEvent.click(callButton()!)
    act(() => FakeRecognition.instances[0]!.onerror?.({ error: 'not-allowed' }))
    await settle()
    view.rerender(createElement(Harness, { isForeground: false }))
    await settle()
    status.state = 'granted'
    act(() => void status.dispatchEvent(new Event('change')))
    await settle()
    expect(FakeRecognition.instances).toHaveLength(1)
  })

  it('tells a closed prompt from a blocked microphone, and tries again on a press', async () => {
    stubVoiceSupport()
    stubPermission('prompt')
    render(createElement(Harness))
    fireEvent.click(callButton()!)
    await settle()
    expect(screen.getByTestId('voice-call-panel').textContent).toContain(en['remote.voiceStart.asking'])
    act(() => FakeRecognition.instances[0]!.onerror?.({ error: 'not-allowed' }))
    await settle()
    expect(card()?.getAttribute('data-kind')).toBe('dismissed')
    fireEvent.click(screen.getByTestId('voice-start-begin'))
    expect(FakeRecognition.instances).toHaveLength(2)
  })

  it('gives the text box back when the guide is closed', async () => {
    stubVoiceSupport()
    stubPermission('denied')
    render(createElement(Harness))
    fireEvent.click(callButton()!)
    act(() => FakeRecognition.instances[0]!.onerror?.({ error: 'not-allowed' }))
    await settle()
    expect(screen.getByTestId('composer-input').hidden).toBe(true)
    fireEvent.click(screen.getByTestId('voice-start-close'))
    expect(card()).toBeNull()
    expect(screen.getByTestId('composer-input').hidden).toBe(false)
  })

  it('says a refused microphone in its own words', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    act(() => FakeRecognition.instances[0]!.onerror?.({ error: 'not-allowed' }))
    expect(screen.queryByTestId('voice-call-panel')).toBeNull()
    expect(callButton()!.getAttribute('data-failure')).toBe('denied')
  })

  it('in a call puts the microphone button in place of dictation, and the language between the reader and the settings', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    const dictation = () => screen.queryByTestId('composer-dictation') as HTMLButtonElement | null
    const language = () => screen.queryByTestId('composer-dictation-language')
    expect(dictation()!.disabled).toBe(false)
    expect(language()).toBeNull()
    expect(screen.queryByTestId('voice-call-mute')).toBeNull()
    fireEvent.click(callButton()!)
    expect(dictation()).toBeNull()
    const buttons = Array.from(screen.getByTestId('voice-call-panel').querySelectorAll('button')).map(b => b.dataset.testid)
    expect(buttons.slice(-3)).toEqual(['voice-reader', 'composer-dictation-language', 'voice-call-settings'])
    expect(screen.getAllByTestId('composer-dictation-language')).toHaveLength(1)
    expect(language()!.textContent).toContain('English (US)')
    fireEvent.click(screen.getByTestId('voice-call-mute'))
    expect(screen.getByTestId('voice-call-mute').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('voice-call-panel').getAttribute('data-muted')).toBe('true')
    expect(FakeRecognition.instances[0]!.abort).toHaveBeenCalled()
    fireEvent.click(callButton()!)
    expect(dictation()!.disabled).toBe(false)
    expect(language()).toBeNull()
  })

  it('starts the call over in a language picked during it', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    expect(FakeRecognition.instances[0]!.lang).toBe('en-US')
    fireEvent.click(screen.getByTestId('composer-dictation-language'))
    fireEvent.click(
      screen.getAllByTestId('composer-dictation-language-option').find(row => row.getAttribute('data-tag') === 'zh-CN')!,
    )
    expect(FakeRecognition.instances[0]!.abort).toHaveBeenCalled()
    expect(FakeRecognition.instances.at(-1)!.lang).toBe('zh-CN')
    expect(screen.getByTestId('voice-call-panel')).not.toBeNull()
  })

  it('does not draw the mods virtual text over the box during a call', () => {
    stubVoiceSupport()
    let listener: ((request: ModUiComposerRequest) => void) | null = null
    const modUi: ModUiContextValue = {
      ...EMPTY_MOD_UI,
      onComposerRequest: next => {
        listener = next
        return () => {
          listener = null
        }
      },
      answerComposer: async () => {},
    }
    render(createElement(Harness, { modUi }))
    act(() => {
      listener?.({ requestId: 'p1', op: 'paint', plugin: 'demo', text: '', decorations: [{ start: 0, end: 0, virtualText: ' hint' }] })
    })
    expect(screen.queryByTestId('composer-virtual-text')).not.toBeNull()
    fireEvent.click(callButton()!)
    expect(screen.queryByTestId('composer-virtual-text')).toBeNull()
    fireEvent.click(callButton()!)
    expect(screen.queryByTestId('composer-virtual-text')).not.toBeNull()
  })

  it('ends the call when another tab picks a language after a no-op pick here', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    const first = FakeRecognition.instances[0]!
    fireEvent.click(screen.getByTestId('composer-dictation-language'))
    fireEvent.click(screen.getAllByTestId('composer-dictation-language-option')[0]!)
    expect(screen.getByTestId('voice-call-panel')).not.toBeNull()
    localStorage.setItem(DICTATION_LANGUAGE_STORAGE_KEY, 'fr-FR')
    act(() => {
      window.dispatchEvent(Object.assign(new Event('storage'), { key: DICTATION_LANGUAGE_STORAGE_KEY }))
    })
    expect(first.abort).toHaveBeenCalledTimes(1)
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(screen.queryByTestId('voice-call-panel')).toBeNull()
  })

  it('ends the call when another tab picks a language, opening no microphone here', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    const first = FakeRecognition.instances[0]!
    localStorage.setItem(DICTATION_LANGUAGE_STORAGE_KEY, 'fr-FR')
    act(() => {
      window.dispatchEvent(Object.assign(new Event('storage'), { key: DICTATION_LANGUAGE_STORAGE_KEY }))
    })
    expect(first.abort).toHaveBeenCalledTimes(1)
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(screen.queryByTestId('voice-call-panel')).toBeNull()
    expect(callButton()!.getAttribute('aria-pressed')).toBe('false')
  })

  it('names the reader and switches it from its list', () => {
    stubVoiceSupport()
    voices = [
      { lang: 'en-US', name: 'Ava', voiceURI: 'ava', localService: true },
      { lang: 'en-GB', name: 'Microsoft Ryan Online (Natural) - English (United Kingdom)', voiceURI: 'ryan', localService: false },
      { lang: 'zh-CN', name: 'Xiaoxiao', voiceURI: 'xiaoxiao', localService: false },
    ]
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    const reader = () => screen.getByTestId('voice-reader')
    expect(reader().textContent).toBe('Ava')
    fireEvent.click(reader())
    const rows = screen.getAllByTestId('voice-reader-option')
    expect(rows.map(row => row.getAttribute('data-uri'))).toEqual(['default', 'ryan', 'ava'])
    expect(rows[0]!.getAttribute('aria-checked')).toBe('true')
    expect(rows[1]!.textContent).toContain('Microsoft Ryan Online (Natural) - English (United Kingdom)')
    fireEvent.click(rows[1]!)
    expect(voiceSettings().voice).toBe('ryan')
    expect(reader().textContent).toBe('Ryan')
    expect(JSON.parse(localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY)!).voice).toBe('ryan')
    fireEvent.click(reader())
    fireEvent.click(screen.getAllByTestId('voice-reader-option')[0]!)
    expect(voiceSettings().voice).toBeNull()
    expect(reader().textContent).toBe('Ava')
  })

  it('names the voice really reading, and goes on at once in another one picked', { timeout: 10_000 }, async () => {
    stubVoiceSupport()
    voices = [
      { lang: 'en-US', name: 'Microsoft David - English (United States)', voiceURI: 'david', localService: true },
      { lang: 'en-US', name: 'Microsoft Ava Online (Natural) - English (United States)', voiceURI: 'ava', localService: false },
      { lang: 'en-US', name: 'Microsoft Guy Online (Natural) - English (United States)', voiceURI: 'guy', localService: false },
    ]
    updateVoiceSettings({ sendMode: 'command' })
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    const mic = FakeRecognition.instances[0]!
    act(() => mic.onaudiostart?.())
    act(() => mic.say('run the tests send'))
    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1))
    act(() =>
      setThread({
        messages: [
          { id: 'u1', role: 'user', content: 'run the tests' },
          { id: 'a1', role: 'assistant', content: 'All tests pass.' },
        ],
        isRunning: false,
      }),
    )
    await waitFor(() => expect(spoken).toHaveLength(1))
    const reader = () => screen.getByTestId('voice-reader')
    act(() => spoken[0]!.onstart?.())
    expect(reader().textContent).toBe('Ava')
    act(() => spoken[0]!.onerror?.())
    act(() => spoken[1]!.onerror?.())
    expect(spoken[2]!.voice).toBe(voices[0])
    act(() => spoken[2]!.onstart?.())
    expect(reader().textContent).toBe('David')

    fireEvent.click(reader())
    fireEvent.click(screen.getAllByTestId('voice-reader-option').find(row => row.dataset.uri === 'guy')!)
    expect(reader().textContent).toBe('Guy')
    await waitFor(() => expect(spoken).toHaveLength(4))
    expect(spoken[3]!.voice).toBe(voices[2])
    expect(spoken[3]!.text).toMatch(/pass\.$/)
    act(() => spoken[3]!.onstart?.())
    expect(reader().textContent).toBe('Guy')
  })

  it('reports the call inactive when the button unmounts mid-call', () => {
    stubVoiceSupport()
    const active: boolean[] = []
    const view = render(createElement(ActiveChangeHarness, { onChange: next => active.push(next) }))
    fireEvent.click(callButton()!)
    expect(active.at(-1)).toBe(true)
    view.unmount()
    expect(active.at(-1)).toBe(false)
  })

  it('does not report inactive when only the callback changes', () => {
    stubVoiceSupport()
    const active: boolean[] = []
    const view = render(createElement(ActiveChangeHarness, { onChange: next => active.push(next) }))
    fireEvent.click(callButton()!)
    expect(active).toEqual([false, true])
    view.rerender(createElement(ActiveChangeHarness, { onChange: next => active.push(next) }))
    expect(active).toEqual([false, true])
    view.unmount()
    expect(active).toEqual([false, true, false])
  })

  it('plays the sample in the recognition language, not the interface language', async () => {
    stubVoiceSupport()
    chooseDictationLanguage('ja-JP')
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    fireEvent.click(screen.getByTestId('voice-call-settings'))
    fireEvent.click(screen.getByTestId('voice-preview'))
    await waitFor(() => expect(spoken).toHaveLength(1))
    expect(spoken.map(utterance => utterance.lang)).toEqual(['ja-JP'])
    expect(spoken.map(utterance => utterance.text)).toEqual(['返信はこの声で読み上げられます。'])
  })

  it('waits for the reply to a message sent while an earlier turn still ran', { timeout: 10_000 }, async () => {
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
    await waitFor(() => expect(onNew).toHaveBeenCalledTimes(1), { timeout: 4000 })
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

  it('returns to listening when a send starts no run and yields no text in ten seconds', () => {
    vi.useFakeTimers()
    try {
      stubVoiceSupport()
      render(createElement(Harness, {}))
      fireEvent.click(callButton()!)
      const mic = FakeRecognition.instances[0]!
      act(() => mic.onaudiostart?.())
      act(() => mic.say('run the tests'))
      act(() => {
        vi.advanceTimersByTime(3_000)
      })
      expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('thinking')
      act(() => {
        vi.advanceTimersByTime(9_999)
      })
      expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('thinking')
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('listening')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps Thinking past ten seconds once the sent message starts a run', () => {
    vi.useFakeTimers()
    try {
      stubVoiceSupport()
      render(createElement(Harness, {}))
      fireEvent.click(callButton()!)
      const mic = FakeRecognition.instances[0]!
      act(() => mic.onaudiostart?.())
      act(() => mic.say('run the tests'))
      act(() => {
        vi.advanceTimersByTime(3_000)
      })
      act(() => setThread({ messages: [{ id: 'u1', role: 'user', content: 'run the tests' }], isRunning: true }))
      act(() => {
        vi.advanceTimersByTime(20_000)
      })
      expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('thinking')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps waiting in Thinking when a voice send is queued behind a running turn', () => {
    vi.useFakeTimers()
    try {
      stubVoiceSupport()
      render(createElement(Harness, {}))
      act(() => setThread({ messages: [{ id: 'u0', role: 'user', content: 'first' }], isRunning: true }))
      fireEvent.click(callButton()!)
      const mic = FakeRecognition.instances[0]!
      act(() => mic.onaudiostart?.())
      act(() => mic.say('also check the docs'))
      act(() => {
        vi.advanceTimersByTime(3_000)
      })
      expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('thinking')
      act(() => {
        vi.advanceTimersByTime(20_000)
      })
      expect(screen.getByTestId('voice-call-panel').getAttribute('data-mode')).toBe('thinking')
    } finally {
      vi.useRealTimers()
    }
  })

  it('hides the add field once an action has eight phrases and brings it back on removal', () => {
    stubVoiceSupport()
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    fireEvent.click(screen.getByTestId('voice-call-settings'))
    const row = () => document.querySelector('[data-testid="voice-command-row"][data-action="newParagraph"]')!
    const input = () => row().querySelector('[data-testid="voice-command-input"]') as HTMLInputElement | null
    for (let index = 2; index <= 8; index += 1) {
      const field = input()!
      fireEvent.change(field, { target: { value: `phrase ${index}` } })
      fireEvent.keyDown(field, { key: 'Enter' })
    }
    expect(row().querySelectorAll('[data-testid="voice-command-phrase"]')).toHaveLength(8)
    expect(input()).toBeNull()
    const remove = row().querySelector('[data-testid="voice-command-phrase"] button') as HTMLButtonElement
    fireEvent.click(remove)
    expect(row().querySelectorAll('[data-testid="voice-command-phrase"]')).toHaveLength(7)
    expect(input()).not.toBeNull()
    resetVoicePhrases('en-US')
  })

  it('loads an unloaded recognition-language catalog before playing the sample', async () => {
    stubVoiceSupport()
    chooseDictationLanguage('ja-JP')
    resetCatalogs()
    setCatalog('en', en)
    const map = document.createElement('script')
    map.id = 'nexus-locales'
    map.textContent = JSON.stringify({ ja: 'ja-test.json' })
    document.body.appendChild(map)
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ja }))
    vi.stubGlobal('fetch', fetchMock)
    render(createElement(Harness, {}))
    fireEvent.click(callButton()!)
    fireEvent.click(screen.getByTestId('voice-call-settings'))
    fireEvent.click(screen.getByTestId('voice-preview'))
    await waitFor(() => expect(spoken).toHaveLength(1))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(spoken[0]!.lang).toBe('ja-JP')
    expect(spoken[0]!.text).toBe('返信はこの声で読み上げられます。')
  })
})
