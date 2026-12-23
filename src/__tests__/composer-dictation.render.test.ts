// @vitest-environment happy-dom
/**
 * The composer's microphone button (F-24): shown only on a remote client page
 * opened on the desktop itself in a browser that can dictate, it starts and
 * stops the browser's speech recognition and writes what is said into the
 * box, sending nothing itself.
 */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react'

import { createComposerSendHold, type ComposerSendHold } from '../browser/webview/composerSendHold'
import { I18nProvider } from '../browser/webview/i18n'
import { RuntimeReadyContext } from '../browser/webview/RuntimeConnectionBanner'
import {
  DICTATION_LANGUAGES,
  DICTATION_LANGUAGE_STORAGE_KEY,
  DICTATION_WIND_DOWN_MS,
  type SpeechResultEvent,
} from '../browser/webview/remote/speechDictation'
import { ComposerSendHoldContext } from '../components/assistant-ui/inject-message-context'
import { RemoteClientPageContext } from '../components/assistant-ui/session-rail-context'
import { DEFAULT_VOICE_SETTINGS, updateVoiceSettings } from '../browser/webview/remote/voiceSettings'
import {
  Composer,
  SnapshotBlocksComposerInputProvider,
  SnapshotNeedsAnswerProvider,
} from '../components/assistant-ui/thread'
import { TooltipProvider } from '../components/ui/tooltip'

/** The browser's recognizer, driven by the test. */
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
  /** Set for a browser that refuses to start a recognition. */
  static refuseStart = false
  start = vi.fn(() => {
    if (FakeRecognition.refuseStart) throw new Error('refused')
  })
  stop = vi.fn()
  abort = vi.fn()

  constructor() {
    FakeRecognition.instances.push(this)
  }

  say(resultIndex: number, ...entries: Array<[string, boolean]>) {
    this.onresult?.({
      resultIndex,
      results: entries.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })),
    })
  }
}

const page = globalThis as unknown as { happyDOM: { setURL(url: string): void } }

const DESKTOP_PAGE = 'http://127.0.0.1:47615/'

/** A page that can dictate: the desktop's own, a secure context, with the prefixed API. */
function stubDictationSupport(secure = true, url = DESKTOP_PAGE) {
  page.happyDOM.setURL(url)
  vi.stubGlobal('isSecureContext', secure)
  vi.stubGlobal('webkitSpeechRecognition', FakeRecognition)
}

/** The languages the browser reports as its own, first the preferred one. */
function browserSpeaks(...tags: string[]) {
  Object.defineProperty(navigator, 'languages', { configurable: true, get: () => tags })
}

const onNew = vi.fn(async () => {})

/** The composer, mounted against a real assistant-ui runtime. */
function Harness({
  remotePage,
  runtimeReady = true,
  isForeground = true,
  blocksInput = false,
  needsAnswer = false,
  sendHold = null,
  otherThread = false,
}: {
  remotePage: boolean
  otherThread?: boolean
  runtimeReady?: boolean
  isForeground?: boolean
  blocksInput?: boolean
  needsAnswer?: boolean
  sendHold?: ComposerSendHold | null
}) {
  const firstRuntime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [],
    convertMessage: m => m,
    isRunning: false,
    onNew,
  })
  const secondRuntime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [],
    convertMessage: m => m,
    isRunning: false,
    onNew,
  })
  const runtime = otherThread ? secondRuntime : firstRuntime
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
            { value: remotePage },
            createElement(
              SnapshotNeedsAnswerProvider,
              { value: needsAnswer },
              createElement(
                SnapshotBlocksComposerInputProvider,
                { value: blocksInput },
                createElement(
                  ComposerSendHoldContext.Provider,
                  { value: sendHold },
                  createElement(Composer, { isForeground }),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  )
}

const mic = () => screen.queryByTestId('composer-dictation')
const said = () => screen.getByTestId('composer-dictation-status').textContent
const bars = () => screen.queryByTestId('composer-dictation-bars')
const languageButton = () => screen.queryByTestId('composer-dictation-language')
const languageOptions = () => screen.queryAllByTestId('composer-dictation-language-option')
/** Opens the language list and presses the row for `tag` (`auto` for automatic). */
function pickLanguage(tag: string) {
  fireEvent.click(languageButton()!)
  const row = languageOptions().find(option => option.getAttribute('data-tag') === tag)
  expect(row, tag).toBeDefined()
  fireEvent.click(row!)
}
const input = () => screen.getByTestId('composer-input') as HTMLTextAreaElement
/** The box shows a write a render later than the composer holds it. */
const boxShows = (text: string) => waitFor(() => expect(input().value).toBe(text))
const recognizer = () => FakeRecognition.instances[FakeRecognition.instances.length - 1]!

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.unstubAllGlobals()
  page.happyDOM.setURL('about:blank')
  FakeRecognition.instances = []
  FakeRecognition.refuseStart = false
  delete (navigator as { languages?: unknown }).languages
  localStorage.clear()
  onNew.mockClear()
})

describe('the composer microphone button', () => {
  it('is on a remote client page whose browser can dictate, before the Send button', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    const button = mic()
    expect(button).not.toBeNull()
    expect(button!.getAttribute('aria-pressed')).toBe('false')
    expect(button!.textContent).toBe('Dictate')
    expect(button!.hasAttribute('data-listening')).toBe(false)
    // Nothing listens until it is pressed.
    expect(FakeRecognition.instances).toHaveLength(0)
  })

  it('is never on the desktop panel, even where the API exists', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: false }))
    expect(mic()).toBeNull()
  })

  it('is absent on a remote page that is not a secure context or has no speech recognition', () => {
    stubDictationSupport(false)
    render(createElement(Harness, { remotePage: true }))
    expect(mic()).toBeNull()
    cleanup()
    vi.unstubAllGlobals()
    page.happyDOM.setURL(DESKTOP_PAGE)
    vi.stubGlobal('isSecureContext', true)
    render(createElement(Harness, { remotePage: true }))
    expect(mic()).toBeNull()
  })

  it('is absent on a remote page opened from another device, secure or not', () => {
    stubDictationSupport(true, 'https://desk.example.com/')
    render(createElement(Harness, { remotePage: true }))
    expect(mic()).toBeNull()
  })

  it('a press starts listening and what is said lands in the box, unsent', async () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(recognizer().start).toHaveBeenCalledTimes(1)
    expect(recognizer().continuous).toBe(true)
    expect(recognizer().interimResults).toBe(true)
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
    expect(mic()!.getAttribute('data-listening')).toBe('true')
    expect(mic()!.textContent).toBe('Stop dictation')

    act(() => recognizer().say(0, ['fix the', false]))
    await boxShows('fix the')
    act(() => recognizer().say(0, ['fix the parser', true]))
    await boxShows('fix the parser')
    expect(onNew).not.toHaveBeenCalled()
  })

  it('a pause that would send what was said is stopped by typing in the box', async () => {
    stubDictationSupport()
    updateVoiceSettings({ dictationSends: true, pauseMs: 1000 })
    try {
      render(createElement(Harness, { remotePage: true }))
      fireEvent.click(mic()!)
      act(() => recognizer().say(0, ['fix the parser', true]))
      await boxShows('fix the parser')
      expect(screen.queryByTestId('voice-countdown')).not.toBeNull()
      fireEvent.change(input(), { target: { value: 'fix the parsers' } })
      await waitFor(() => expect(screen.queryByTestId('voice-countdown')).toBeNull())
      await new Promise(resolve => setTimeout(resolve, 1200))
      expect(onNew).not.toHaveBeenCalled()
    } finally {
      updateVoiceSettings(DEFAULT_VOICE_SETTINGS)
    }
  })

  it('results arriving back to back firm up in place', async () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    act(() => {
      recognizer().say(0, ['fix the', false])
      recognizer().say(0, ['fix the parser', false])
      recognizer().say(0, ['fix the parser', true], [' now', false])
    })
    await boxShows('fix the parser now')
  })

  it('adds the speech after text already typed', async () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.change(input(), { target: { value: 'Please' } })
    fireEvent.click(mic()!)
    act(() => recognizer().say(0, ['run the tests', true]))
    await boxShows('Please run the tests')
  })

  it('shows the microphone opening, open and hearing, on the button and in words', async () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    expect(said()).toBe('')
    expect(mic()!.hasAttribute('data-activity')).toBe(false)

    // Pressed: the browser may be asking for the microphone.
    fireEvent.click(mic()!)
    expect(mic()!.getAttribute('data-activity')).toBe('opening')
    expect(said()).toBe('Opening the microphone…')
    expect(bars()).toBeNull()

    // The microphone is open: the bars stand in for the icon, at rest.
    act(() => recognizer().onaudiostart?.())
    expect(mic()!.getAttribute('data-activity')).toBe('ready')
    expect(said()).toBe('Listening…')
    expect(bars()).not.toBeNull()
    expect(bars()!.hasAttribute('data-speech')).toBe(false)
    expect(bars()!.children).toHaveLength(4)

    // A phrase is being recognised: the bars move, and rest once it is firm.
    act(() => recognizer().say(0, ['fix the', false]))
    expect(mic()!.getAttribute('data-activity')).toBe('speech')
    expect(bars()!.getAttribute('data-speech')).toBe('true')
    act(() => recognizer().say(0, ['fix the parser', true]))
    expect(mic()!.getAttribute('data-activity')).toBe('ready')
    expect(bars()!.hasAttribute('data-speech')).toBe(false)
    expect(said()).toBe('Listening…')
    await boxShows('fix the parser')

    // A second press: the microphone is closing, and no line claims it is opening.
    fireEvent.click(mic()!)
    expect(mic()!.getAttribute('data-activity')).toBe('closing')
    expect(bars()).toBeNull()
    expect(said()).toBe('')
    act(() => recognizer().onend?.())
    expect(mic()!.hasAttribute('data-activity')).toBe(false)
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
    expect(said()).toBe('')
    // The accessible name is the label alone, in every state.
    expect(mic()!.textContent).toBe('Dictate')
  })

  it('stops showing a live microphone when the browser closes it itself', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    act(() => recognizer().onaudiostart?.())
    expect(bars()).not.toBeNull()
    act(() => recognizer().onaudioend?.())
    expect(mic()!.getAttribute('data-activity')).toBe('closing')
    expect(bars()).toBeNull()
    expect(said()).toBe('')
    // Still pressed until the recognition ends.
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
  })

  it('says beside the button why a dictation failed, for a moment; the icon and tooltip stay', () => {
    vi.useFakeTimers()
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    act(() => {
      recognizer().onerror?.({ error: 'not-allowed' })
      recognizer().onend?.()
    })
    expect(said()).toBe('Microphone blocked')
    expect(mic()!.getAttribute('data-failure')).toBe('denied')
    act(() => {
      vi.advanceTimersByTime(5999)
    })
    expect(said()).toBe('Microphone blocked')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(said()).toBe('')
    // The struck-through microphone stays until the next press.
    expect(mic()!.getAttribute('data-failure')).toBe('denied')

    fireEvent.click(mic()!)
    expect(mic()!.hasAttribute('data-failure')).toBe(false)
    act(() => {
      recognizer().onerror?.({ error: 'network' })
      recognizer().onend?.()
    })
    expect(said()).toBe('Dictation unavailable')
  })

  it('keeps a failure reported while listening through the press that stops it', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    act(() => recognizer().onerror?.({ error: 'network' }))
    // Still listening: nothing is shown yet.
    expect(said()).toBe('Opening the microphone…')
    fireEvent.click(mic()!)
    act(() => recognizer().onend?.())
    expect(mic()!.getAttribute('data-failure')).toBe('failed')
    expect(said()).toBe('Dictation unavailable')
    // The press that starts the next dictation clears it.
    fireEvent.click(mic()!)
    expect(mic()!.hasAttribute('data-failure')).toBe(false)
  })

  it('says a repeated failure for its own full time', () => {
    vi.useFakeTimers()
    stubDictationSupport()
    FakeRecognition.refuseStart = true
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    expect(said()).toBe('Dictation unavailable')
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
    act(() => {
      vi.advanceTimersByTime(5500)
    })
    // Pressed again late in the first failure's time, and refused again.
    fireEvent.click(mic()!)
    expect(said()).toBe('Dictation unavailable')
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(said()).toBe('Dictation unavailable')
    act(() => {
      vi.advanceTimersByTime(5400)
    })
    expect(said()).toBe('')
  })

  it('a second press asks the recognizer to stop, and its end returns the button to rest', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    fireEvent.click(mic()!)
    expect(recognizer().stop).toHaveBeenCalledTimes(1)
    act(() => recognizer().onend?.())
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
    expect(mic()!.textContent).toBe('Dictate')
    // A new press is a new recognizer.
    fireEvent.click(mic()!)
    expect(FakeRecognition.instances).toHaveLength(2)
  })

  it('emptying the box while listening ends the dictation', async () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    act(() => recognizer().say(0, ['send this', true]))
    await boxShows('send this')
    const listening = recognizer()
    fireEvent.change(input(), { target: { value: '' } })
    expect(listening.abort).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(mic()!.getAttribute('aria-pressed')).toBe('false'))
    // Words still in flight do not land in the emptied box: the next
    // dictation starts from nothing.
    act(() => listening.say(1, ['send this', true], [' more', true]))
    fireEvent.click(mic()!)
    expect(FakeRecognition.instances).toHaveLength(2)
    act(() => recognizer().say(0, ['after', true]))
    await boxShows('after')
  })

  it('a phrase the recognizer takes back empties the box without ending the dictation', async () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    act(() => recognizer().say(0, ['hm', false]))
    await boxShows('hm')
    await act(async () => recognizer().say(0, ['', false]))
    await boxShows('')
    expect(recognizer().abort).not.toHaveBeenCalled()
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
    act(() => recognizer().say(0, ['hello', false]))
    await boxShows('hello')
    // The person clearing the box still ends it.
    const listening = recognizer()
    fireEvent.change(input(), { target: { value: '' } })
    expect(listening.abort).toHaveBeenCalledTimes(1)
  })

  it('shows a refused microphone on the button, and clears it on the next press', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    act(() => {
      recognizer().onerror?.({ error: 'not-allowed' })
      recognizer().onend?.()
    })
    expect(mic()!.getAttribute('data-failure')).toBe('denied')
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(mic()!)
    expect(mic()!.hasAttribute('data-failure')).toBe(false)
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
  })

  it('is inert while the connection to the desktop is away', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true, runtimeReady: false }))
    expect(mic()!.hasAttribute('disabled')).toBe(true)
    fireEvent.click(mic()!)
    expect(FakeRecognition.instances).toHaveLength(0)
  })

  it('follows the box, not the Send button: live while only sending is held, inert while the box is', () => {
    stubDictationSupport()
    const view = render(createElement(Harness, { remotePage: true, needsAnswer: true }))
    expect(mic()!.hasAttribute('disabled')).toBe(false)
    fireEvent.click(mic()!)
    const listening = recognizer()
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
    // A question now waits for its answer: the box takes no text.
    view.rerender(createElement(Harness, { remotePage: true, needsAnswer: true, blocksInput: true }))
    expect(listening.abort).toHaveBeenCalledTimes(1)
    expect(mic()!.hasAttribute('disabled')).toBe(true)
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
  })

  it('stops listening while a send is kept for a session that is not ready, so no late word drops it', async () => {
    stubDictationSupport()
    const sendHold = createComposerSendHold()
    const kept = vi.fn()
    render(createElement(Harness, { remotePage: true, sendHold }))
    fireEvent.click(mic()!)
    const listening = recognizer()
    act(() => listening.say(0, ['fix the parser', true]))
    await boxShows('fix the parser')
    act(() => {
      expect(sendHold.request(kept)).toBe('held')
    })
    expect(listening.abort).toHaveBeenCalledTimes(1)
    expect(mic()!.hasAttribute('disabled')).toBe(true)
    // A word that was in flight leaves the kept text, and the kept send, alone.
    act(() => listening.say(0, ['fix the parser now', true]))
    act(() => sendHold.setReady(true))
    expect(kept).toHaveBeenCalledTimes(1)
    expect(input().value).toBe('fix the parser')
  })

  it('stops listening when its session is no longer the one on screen', async () => {
    stubDictationSupport()
    const view = render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const listening = recognizer()
    view.rerender(createElement(Harness, { remotePage: true, isForeground: false }))
    expect(listening.abort).toHaveBeenCalledTimes(1)
    expect(mic()!.hasAttribute('disabled')).toBe(true)
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
    // Words still in flight do not reach the hidden session's box.
    act(() => listening.say(0, ['overheard', true]))
    fireEvent.click(mic()!)
    expect(FakeRecognition.instances).toHaveLength(1)
    // Back on screen, a new dictation starts from the box as it was.
    view.rerender(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    expect(FakeRecognition.instances).toHaveLength(2)
    act(() => recognizer().say(0, ['after', true]))
    await boxShows('after')
  })

  it('stops listening when the composer goes away', () => {
    stubDictationSupport()
    const view = render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const listening = recognizer()
    view.unmount()
    expect(listening.abort).toHaveBeenCalledTimes(1)
  })
})

describe('the dictation language button', () => {
  it('shows beside the microphone only while dictating, names the language in use, and is absent where the microphone is', () => {
    stubDictationSupport()
    browserSpeaks('en-US', 'en')
    const view = render(createElement(Harness, { remotePage: true }))
    expect(languageButton()).toBeNull()
    fireEvent.click(mic()!)
    expect(languageButton()).not.toBeNull()
    expect(languageButton()!.getAttribute('data-language')).toBe('en-US')
    expect(languageButton()!.textContent).toBe('en-US')
    expect(languageButton()!.getAttribute('aria-label')).toBe('Dictation language')
    expect(mic()!.getAttribute('data-language')).toBe('en-US')
    fireEvent.click(mic()!)
    act(() => recognizer().onend?.())
    expect(languageButton()).toBeNull()
    view.unmount()
    render(createElement(Harness, { remotePage: false }))
    expect(languageButton()).toBeNull()
  })

  it('lists automatic and every offered language, with the one in use ticked', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    expect(languageOptions()).toHaveLength(0)
    fireEvent.click(languageButton()!)
    const rows = languageOptions()
    expect(rows.map(row => row.getAttribute('data-tag'))).toEqual(['auto', ...DICTATION_LANGUAGES.map(l => l.tag)])
    expect(rows[0]!.getAttribute('aria-checked')).toBe('true')
    expect(rows[0]!.textContent).toBe('Automatic (English (United States))')
    expect(rows.filter(row => row.getAttribute('aria-checked') === 'true')).toHaveLength(1)
  })

  it('the arrow keys, Home and End move through the list, its voice settings row last', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    fireEvent.click(languageButton()!)
    const rows = languageOptions()
    const last = screen.getByTestId('composer-voice-settings')
    rows[0]!.focus()
    fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[1])
    fireEvent.keyDown(rows[1]!, { key: 'End' })
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(last, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[0])
    fireEvent.keyDown(rows[0]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(last, { key: 'Home' })
    expect(document.activeElement).toBe(rows[0])
    // With a modifier the key is the browser's.
    fireEvent.keyDown(rows[0]!, { key: 'ArrowDown', altKey: true })
    expect(document.activeElement).toBe(rows[0])
  })

  it('opens on the row in use, and typed letters move to the row whose name starts with them', () => {
    localStorage.setItem(DICTATION_LANGUAGE_STORAGE_KEY, 'ru-RU')
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    fireEvent.click(languageButton()!)
    const row = (tag: string) => languageOptions().find(option => option.getAttribute('data-tag') === tag)
    expect(document.activeElement).toBe(row('ru-RU'))
    fireEvent.keyDown(document.activeElement!, { key: 'D' })
    expect(document.activeElement).toBe(row('de-DE'))
    // Letters typed close together read as one prefix.
    fireEvent.keyDown(document.activeElement!, { key: 'e' })
    fireEvent.keyDown(document.activeElement!, { key: 'u' })
    expect(document.activeElement).toBe(row('de-DE'))
    fireEvent.keyDown(document.activeElement!, { key: 'x' })
    expect(document.activeElement).toBe(row('de-DE'))
  })

  it('the same letter typed again cycles through the rows that start with it', () => {
    vi.useFakeTimers()
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    fireEvent.click(languageButton()!)
    const row = (tag: string) => languageOptions().find(option => option.getAttribute('data-tag') === tag)
    expect(document.activeElement).toBe(row('auto'))
    fireEvent.keyDown(document.activeElement!, { key: 'e' })
    expect(document.activeElement).toBe(row('en-US'))
    fireEvent.keyDown(document.activeElement!, { key: 'e' })
    expect(document.activeElement).toBe(row('en-GB'))
    fireEvent.keyDown(document.activeElement!, { key: 'e' })
    expect(document.activeElement).toBe(row('es-ES'))
    // After a pause a letter starts a new prefix.
    act(() => vi.advanceTimersByTime(1000))
    fireEvent.keyDown(document.activeElement!, { key: 'f' })
    expect(document.activeElement).toBe(row('fr-FR'))
  })

  it('automatic dictation recognises the interface language, in the browser\'s regional form', () => {
    stubDictationSupport()
    browserSpeaks('zh-CN', 'en-GB')
    render(createElement(Harness, { remotePage: true }))
    expect(mic()!.getAttribute('data-language')).toBe('en-GB')
    fireEvent.click(mic()!)
    expect(languageButton()!.textContent).toBe('en-GB')
    expect(recognizer().lang).toBe('en-GB')
  })

  it('automatic dictation recognises the browser\'s language where the interface does not come in it', () => {
    stubDictationSupport()
    browserSpeaks('pt-PT', 'en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    expect(recognizer().lang).toBe('pt-PT')
  })

  it('a chosen language is recognised, kept in the page, and read back on the next visit', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    const view = render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    pickLanguage('ja-JP')
    // The new recognition starts at the end of the one it replaces.
    act(() => first.onend?.())
    expect(languageOptions()).toHaveLength(0)
    expect(localStorage.getItem(DICTATION_LANGUAGE_STORAGE_KEY)).toBe('ja-JP')
    expect(languageButton()!.getAttribute('data-language')).toBe('ja-JP')
    expect(languageButton()!.textContent).toBe('ja-JP')
    expect(recognizer().lang).toBe('ja-JP')

    view.unmount()
    render(createElement(Harness, { remotePage: true }))
    expect(mic()!.getAttribute('data-language')).toBe('ja-JP')
    fireEvent.click(mic()!)
    fireEvent.click(languageButton()!)
    const ticked = languageOptions().filter(row => row.getAttribute('aria-checked') === 'true')
    expect(ticked.map(row => row.getAttribute('data-tag'))).toEqual(['ja-JP'])
  })

  it('going back to automatic forgets the kept choice', () => {
    localStorage.setItem(DICTATION_LANGUAGE_STORAGE_KEY, 'de-DE')
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    expect(languageButton()!.getAttribute('data-language')).toBe('de-DE')
    pickLanguage('auto')
    expect(localStorage.getItem(DICTATION_LANGUAGE_STORAGE_KEY)).toBeNull()
    expect(languageButton()!.getAttribute('data-language')).toBe('en-US')
  })

  it('a language chosen in one composer is the language of every composer on the page', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    const one = render(createElement(Harness, { remotePage: true }))
    const other = render(createElement(Harness, { remotePage: true }))
    fireEvent.click(within(one.container).getByTestId('composer-dictation'))
    fireEvent.click(within(one.container).getByTestId('composer-dictation-language'))
    fireEvent.click(languageOptions().find(option => option.getAttribute('data-tag') === 'zh-CN')!)
    const otherMic = within(other.container).getByTestId('composer-dictation')
    expect(otherMic.getAttribute('data-language')).toBe('zh-CN')
    fireEvent.click(otherMic)
    expect(recognizer().lang).toBe('zh-CN')
  })

  it('follows a choice made in another tab of the same page', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    localStorage.setItem(DICTATION_LANGUAGE_STORAGE_KEY, 'fr-FR')
    act(() => {
      window.dispatchEvent(Object.assign(new Event('storage'), { key: DICTATION_LANGUAGE_STORAGE_KEY }))
    })
    expect(mic()!.getAttribute('data-language')).toBe('fr-FR')
    // Another key's change is not about dictation.
    localStorage.setItem(DICTATION_LANGUAGE_STORAGE_KEY, 'de-DE')
    act(() => {
      window.dispatchEvent(Object.assign(new Event('storage'), { key: 'something.else' }))
    })
    expect(mic()!.getAttribute('data-language')).toBe('fr-FR')
  })

  it('a choice made in another tab ends a listening dictation here and opens no microphone', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    localStorage.setItem(DICTATION_LANGUAGE_STORAGE_KEY, 'fr-FR')
    act(() => {
      window.dispatchEvent(Object.assign(new Event('storage'), { key: DICTATION_LANGUAGE_STORAGE_KEY }))
    })
    // Asked to finish, so the words it still owes land; nothing opens after it.
    expect(first.stop).toHaveBeenCalledTimes(1)
    expect(first.abort).not.toHaveBeenCalled()
    act(() => first.onend?.())
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
    // The next press here listens in the language chosen there.
    fireEvent.click(mic()!)
    expect(recognizer().lang).toBe('fr-FR')
  })

  it('a language changed while listening finishes the phrase in flight, then carries the dictation on in it', async () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    act(() => first.say(0, ['hel', false]))
    pickLanguage('ko-KR')
    // The first is asked to finish; no second recognition runs beside it.
    expect(first.stop).toHaveBeenCalledTimes(1)
    expect(first.abort).not.toHaveBeenCalled()
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
    act(() => first.say(0, ['hello', true]))
    await boxShows('hello')
    act(() => first.onend?.())
    expect(FakeRecognition.instances).toHaveLength(2)
    expect(recognizer().lang).toBe('ko-KR')
    expect(recognizer().start).toHaveBeenCalledTimes(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
    // The first recognizer no longer writes.
    act(() => first.say(0, ['stale', true]))
    act(() => recognizer().say(0, ['안녕하세요', true]))
    await boxShows('hello 안녕하세요')
  })

  it('a pause send counted down by the dictation a language change is finishing is stopped by typing', async () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    updateVoiceSettings({ dictationSends: true, pauseMs: 1000 })
    try {
      render(createElement(Harness, { remotePage: true }))
      fireEvent.click(mic()!)
      const first = recognizer()
      act(() => first.say(0, ['fix the par', false]))
      pickLanguage('ko-KR')
      act(() => first.say(0, ['fix the parser', true]))
      await boxShows('fix the parser')
      expect(screen.queryByTestId('voice-countdown')).not.toBeNull()
      fireEvent.change(input(), { target: { value: 'fix the parsers' } })
      await waitFor(() => expect(screen.queryByTestId('voice-countdown')).toBeNull())
      await new Promise(resolve => setTimeout(resolve, 1200))
      expect(onNew).not.toHaveBeenCalled()
      act(() => first.onend?.())
    } finally {
      updateVoiceSettings(DEFAULT_VOICE_SETTINGS)
    }
  })

  it('a recognizer that never reports its end does not hold a language change up', () => {
    vi.useFakeTimers()
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    pickLanguage('ko-KR')
    expect(FakeRecognition.instances).toHaveLength(1)
    act(() => vi.advanceTimersByTime(DICTATION_WIND_DOWN_MS))
    expect(first.abort).toHaveBeenCalledTimes(1)
    expect(FakeRecognition.instances).toHaveLength(2)
    expect(recognizer().lang).toBe('ko-KR')
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
  })

  it('a second language picked before the first change ends carries the dictation on in the last one', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    pickLanguage('ko-KR')
    pickLanguage('ja-JP')
    expect(FakeRecognition.instances).toHaveLength(1)
    act(() => first.onend?.())
    expect(FakeRecognition.instances).toHaveLength(2)
    expect(recognizer().lang).toBe('ja-JP')
  })

  it('the press that stops during a language change opens no microphone in the new language', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    pickLanguage('ko-KR')
    fireEvent.click(mic()!)
    act(() => first.onend?.())
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
  })

  it('a composer going away during a language change ends the old recognizer and opens none', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    const view = render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    pickLanguage('ko-KR')
    view.unmount()
    expect(first.abort).toHaveBeenCalledTimes(1)
    expect(FakeRecognition.instances).toHaveLength(1)
  })

  it('a composer swapped under a listening dictation stops it at once, so late words reach no box', async () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    const view = render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    act(() => first.say(0, ['half a sen', false]))
    await boxShows('half a sen')
    view.rerender(createElement(Harness, { remotePage: true, otherThread: true }))
    expect(first.abort).toHaveBeenCalledTimes(1)
    expect(first.stop).not.toHaveBeenCalled()
    act(() => first.say(0, ['half a sentence', true]))
    expect(input().value).toBe('')
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
  })

  it('a language changed after the press that stops lets the last phrase land and does not open the microphone again', async () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    act(() => first.say(0, ['last wor', false]))
    fireEvent.click(mic()!)
    expect(first.stop).toHaveBeenCalledTimes(1)
    // The recognizer has not reported its end yet.
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
    pickLanguage('ko-KR')
    expect(first.stop).toHaveBeenCalledTimes(1)
    expect(first.abort).not.toHaveBeenCalled()
    act(() => first.say(0, ['last words', true]))
    await boxShows('last words')
    act(() => first.onend?.())
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
    expect(mic()!.getAttribute('data-language')).toBe('ko-KR')
  })

  it('a language changed after the browser closed the microphone does not open it again', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    act(() => first.onaudioend?.())
    pickLanguage('ko-KR')
    act(() => first.onend?.())
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('false')
  })

  it('choosing the language already in use, by its own row, again or back to Automatic, leaves a listening dictation alone', () => {
    stubDictationSupport()
    browserSpeaks('en-US')
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const listening = recognizer()
    // Automatic is en-US here: its own row names the same language.
    pickLanguage('en-US')
    expect(localStorage.getItem(DICTATION_LANGUAGE_STORAGE_KEY)).toBe('en-US')
    pickLanguage('en-US')
    expect(listening.abort).not.toHaveBeenCalled()
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
    // Back to Automatic, which comes to the chosen row's language.
    pickLanguage('auto')
    expect(localStorage.getItem(DICTATION_LANGUAGE_STORAGE_KEY)).toBeNull()
    expect(listening.abort).not.toHaveBeenCalled()
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
  })

  it('goes with its list when the composer turns inert, and stays away when it is live again', () => {
    stubDictationSupport()
    const view = render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    fireEvent.click(languageButton()!)
    expect(languageOptions().length).toBeGreaterThan(0)
    view.rerender(createElement(Harness, { remotePage: true, runtimeReady: false }))
    expect(languageButton()).toBeNull()
    expect(languageOptions()).toHaveLength(0)
    view.rerender(createElement(Harness, { remotePage: true }))
    expect(languageButton()).toBeNull()
    expect(languageOptions()).toHaveLength(0)
  })
})
