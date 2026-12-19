// @vitest-environment happy-dom
/**
 * The composer's microphone button (F-24): shown only on a remote client page
 * opened on the desktop itself in a browser that can dictate, it starts and
 * stops the browser's speech recognition and writes what is said into the
 * box, sending nothing itself.
 */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  type SpeechResultEvent,
} from '../browser/webview/remote/speechDictation'
import { ComposerSendHoldContext } from '../components/assistant-ui/inject-message-context'
import { RemoteClientPageContext } from '../components/assistant-ui/session-rail-context'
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

const onNew = vi.fn(async () => {})

/** The composer, mounted against a real assistant-ui runtime. */
function Harness({
  remotePage,
  runtimeReady = true,
  isForeground = true,
  blocksInput = false,
  needsAnswer = false,
  sendHold = null,
}: {
  remotePage: boolean
  runtimeReady?: boolean
  isForeground?: boolean
  blocksInput?: boolean
  needsAnswer?: boolean
  sendHold?: ComposerSendHold | null
}) {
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
  it('sits with the microphone, names the language in use, and is absent where the microphone is', () => {
    stubDictationSupport()
    const view = render(createElement(Harness, { remotePage: true }))
    const automatic = navigator.languages[0]!
    expect(languageButton()).not.toBeNull()
    expect(languageButton()!.getAttribute('data-language')).toBe(automatic)
    expect(languageButton()!.textContent).toBe(automatic.split('-')[0])
    expect(languageButton()!.getAttribute('aria-label')).toBe('Dictation language')
    expect(mic()!.getAttribute('data-language')).toBe(automatic)
    view.unmount()
    render(createElement(Harness, { remotePage: false }))
    expect(languageButton()).toBeNull()
  })

  it('lists automatic and every offered language, with the one in use ticked', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    expect(languageOptions()).toHaveLength(0)
    fireEvent.click(languageButton()!)
    const rows = languageOptions()
    expect(rows.map(row => row.getAttribute('data-tag'))).toEqual(['auto', ...DICTATION_LANGUAGES.map(l => l.tag)])
    expect(rows[0]!.getAttribute('aria-checked')).toBe('true')
    expect(rows[0]!.textContent).toContain('Automatic')
    expect(rows.filter(row => row.getAttribute('aria-checked') === 'true')).toHaveLength(1)
  })

  it('automatic dictation recognises the browser\'s own language', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    expect(recognizer().lang).toBe(navigator.languages[0])
  })

  it('a chosen language is recognised, kept in the page, and read back on the next visit', () => {
    stubDictationSupport()
    const view = render(createElement(Harness, { remotePage: true }))
    pickLanguage('ja-JP')
    expect(languageOptions()).toHaveLength(0)
    expect(localStorage.getItem(DICTATION_LANGUAGE_STORAGE_KEY)).toBe('ja-JP')
    expect(languageButton()!.getAttribute('data-language')).toBe('ja-JP')
    expect(languageButton()!.textContent).toBe('ja')
    // Choosing does not start anything.
    expect(FakeRecognition.instances).toHaveLength(0)
    fireEvent.click(mic()!)
    expect(recognizer().lang).toBe('ja-JP')

    view.unmount()
    render(createElement(Harness, { remotePage: true }))
    expect(languageButton()!.getAttribute('data-language')).toBe('ja-JP')
    fireEvent.click(languageButton()!)
    const ticked = languageOptions().filter(row => row.getAttribute('aria-checked') === 'true')
    expect(ticked.map(row => row.getAttribute('data-tag'))).toEqual(['ja-JP'])
  })

  it('going back to automatic forgets the kept choice', () => {
    localStorage.setItem(DICTATION_LANGUAGE_STORAGE_KEY, 'de-DE')
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    expect(languageButton()!.getAttribute('data-language')).toBe('de-DE')
    pickLanguage('auto')
    expect(localStorage.getItem(DICTATION_LANGUAGE_STORAGE_KEY)).toBeNull()
    expect(languageButton()!.getAttribute('data-language')).toBe(navigator.languages[0])
  })

  it('a language changed while listening starts the dictation again in it', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    fireEvent.click(mic()!)
    const first = recognizer()
    pickLanguage('ko-KR')
    expect(first.abort).toHaveBeenCalledTimes(1)
    expect(FakeRecognition.instances).toHaveLength(2)
    expect(recognizer().lang).toBe('ko-KR')
    expect(recognizer().start).toHaveBeenCalledTimes(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
    // The first recognizer no longer writes.
    act(() => first.say(0, ['stale', true]))
    act(() => recognizer().say(0, ['안녕하세요', true]))
    return boxShows('안녕하세요')
  })

  it('choosing the language already in use, by name or again, leaves a listening dictation alone', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true }))
    pickLanguage('fr-FR')
    fireEvent.click(mic()!)
    const listening = recognizer()
    pickLanguage('fr-FR')
    expect(listening.abort).not.toHaveBeenCalled()
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(mic()!.getAttribute('aria-pressed')).toBe('true')
  })

  it('is inert with the microphone', () => {
    stubDictationSupport()
    render(createElement(Harness, { remotePage: true, runtimeReady: false }))
    expect(languageButton()!.hasAttribute('disabled')).toBe(true)
    fireEvent.click(languageButton()!)
    expect(languageOptions()).toHaveLength(0)
  })
})

