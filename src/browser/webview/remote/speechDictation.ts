/**
 * Dictation into the composer on a remote client page (F-24): the browser's
 * own speech recognition (the Web Speech API's `SpeechRecognition`, prefixed
 * `webkit` in Chromium browsers) turns speech into text, and the text is
 * written into the composer after what it already holds. Nothing here sends a
 * message: the person reads the text and sends it.
 * Security: recognition runs only between `start()` and the end the browser
 * reports; the audio goes from the browser to its own speech service and
 * never through the runtime. The browser asks for the microphone itself, and
 * dictation is offered only on the desktop's own loopback page.
 */
import type { Locale } from '../i18n/translate'

/** The part of a recognition result list this module reads. */
export type SpeechResultList = ArrayLike<
  ArrayLike<{ transcript: string }> & { isFinal?: boolean }
>

/** A `result` event: `resultIndex` is the first result that changed. */
export type SpeechResultEvent = { resultIndex: number; results: SpeechResultList }

/** The part of `SpeechRecognition` this module drives. */
export type SpeechRecognizer = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: SpeechResultEvent) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
  /** The microphone opened: the browser's question, if it asked one, was answered. */
  onaudiostart?: (() => void) | null
  /** The microphone closed; results still owed may follow, then `onend`. */
  onaudioend?: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

export type SpeechRecognizerCtor = new () => SpeechRecognizer

// The names a page on the desktop itself is opened under.
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The page's speech recognition constructor, or null where dictation is not
 * offered: no such API, a page that is not a secure context (the browser
 * refuses it the microphone), or a page not opened on the desktop itself.
 * Other devices' browsers report results in shapes this module does not read
 * (a phone repeats the whole transcript in each result), so they get no
 * button rather than doubled text.
 */
export function speechRecognizerCtor(scope: unknown): SpeechRecognizerCtor | null {
  if (!scope || typeof scope !== 'object') return null
  const page = scope as {
    isSecureContext?: unknown
    location?: { hostname?: unknown }
    SpeechRecognition?: unknown
    webkitSpeechRecognition?: unknown
  }
  if (page.isSecureContext !== true) return null
  const host = page.location?.hostname
  if (typeof host !== 'string' || !LOOPBACK_HOSTS.has(host.toLowerCase())) return null
  const ctor = page.SpeechRecognition ?? page.webkitSpeechRecognition
  return typeof ctor === 'function' ? (ctor as SpeechRecognizerCtor) : null
}

const DEFAULT_SPEECH_LANGUAGE: Record<Locale, string> = {
  en: 'en-US',
  zh: 'zh-CN',
  es: 'es-ES',
  fr: 'fr-FR',
  de: 'de-DE',
  ja: 'ja-JP',
  ko: 'ko-KR',
}

/**
 * The interface language as a recognition language: in the browser's own
 * regional form when the browser lists one (`en-GB`, `zh-TW`), else that
 * language's default region. The fallback of `automaticDictationLanguage`.
 */
export function dictationLanguage(locale: Locale, browserLanguages: readonly string[]): string {
  const regional = browserLanguages.find(tag => {
    const lower = tag.toLowerCase()
    return lower.startsWith(`${locale}-`) && lower.length > locale.length + 1
  })
  return regional ?? DEFAULT_SPEECH_LANGUAGE[locale]
}

/** A language dictation can be set to: its recognition tag, and its name in that language. */
export type DictationLanguage = { tag: string; name: string }

/**
 * The languages the person can set dictation to. A fixed list: the browser
 * has no way to say which languages its speech service takes. The names are
 * each language's own, the same whatever the interface language.
 */
export const DICTATION_LANGUAGES: readonly DictationLanguage[] = [
  { tag: 'zh-CN', name: '中文（普通话，简体）' },
  { tag: 'zh-TW', name: '中文（國語，繁體）' },
  { tag: 'zh-HK', name: '中文（粵語，香港）' },
  { tag: 'en-US', name: 'English (United States)' },
  { tag: 'en-GB', name: 'English (United Kingdom)' },
  { tag: 'ja-JP', name: '日本語' },
  { tag: 'ko-KR', name: '한국어' },
  { tag: 'es-ES', name: 'Español (España)' },
  { tag: 'es-MX', name: 'Español (México)' },
  { tag: 'fr-FR', name: 'Français' },
  { tag: 'de-DE', name: 'Deutsch' },
  { tag: 'pt-BR', name: 'Português (Brasil)' },
  { tag: 'it-IT', name: 'Italiano' },
  { tag: 'ru-RU', name: 'Русский' },
]

/** Where the page keeps the chosen dictation language; absent means automatic. */
export const DICTATION_LANGUAGE_STORAGE_KEY = 'nexus.dictationLanguage'

/** The part of `Storage` the choice is kept in. */
export type DictationChoiceStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function offeredTag(tag: string | null | undefined): string | null {
  return DICTATION_LANGUAGES.find(language => language.tag === tag)?.tag ?? null
}

/**
 * The language the person chose, or null for automatic: nothing stored, a
 * value that is not on the list, or a store that cannot be read.
 */
export function readDictationChoice(store: DictationChoiceStore | null): string | null {
  try {
    return offeredTag(store?.getItem(DICTATION_LANGUAGE_STORAGE_KEY))
  } catch {
    return null
  }
}

/** Keeps the choice; null, or a tag that is not on the list, puts it back to automatic. */
export function writeDictationChoice(store: DictationChoiceStore | null, tag: string | null): void {
  try {
    const offered = offeredTag(tag)
    if (offered) store?.setItem(DICTATION_LANGUAGE_STORAGE_KEY, offered)
    else store?.removeItem(DICTATION_LANGUAGE_STORAGE_KEY)
  } catch {
    // A page that may not store keeps the choice until it is closed.
  }
}

// A language tag as a browser reports one: `en`, `en-US`, `zh-Hant-TW`.
const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i

/**
 * The language of automatic dictation: the browser's own first language,
 * which follows the system's, whatever the interface language is; where the
 * browser reports none, the interface language's (`dictationLanguage`).
 */
export function automaticDictationLanguage(
  locale: Locale,
  browserLanguages: readonly string[],
): string {
  const first = browserLanguages[0]?.trim()
  return first && LANGUAGE_TAG.test(first) ? first : dictationLanguage(locale, browserLanguages)
}

/** The language to recognise: the person's choice when it is on the list, else the automatic one. */
export function resolveDictationLanguage(
  choice: string | null,
  locale: Locale,
  browserLanguages: readonly string[],
): string {
  return offeredTag(choice) ?? automaticDictationLanguage(locale, browserLanguages)
}

/** A language's own name where the list has the tag, else the tag itself. */
export function dictationLanguageName(tag: string): string {
  const lower = tag.toLowerCase()
  return DICTATION_LANGUAGES.find(language => language.tag.toLowerCase() === lower)?.name ?? tag
}

/** The transcript of the results from index `from` on, final and interim. */
export function spokenText(results: SpeechResultList, from: number): string {
  let text = ''
  for (let i = Math.max(0, from); i < results.length; i += 1) {
    text += results[i]?.[0]?.transcript ?? ''
  }
  return text.trim()
}

// Scripts written without spaces between words: CJK punctuation, kana,
// ideographs and fullwidth forms. Hangul is spaced and is not here.
const UNSPACED = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/

/**
 * `before` with `spoken` added after it: one space between them unless
 * `before` is empty or already ends in whitespace, or either side of the join
 * is in a script written without spaces.
 */
export function joinDictation(before: string, spoken: string): string {
  const said = spoken.trim()
  if (!said) return before
  if (!before || /\s$/.test(before)) return before + said
  const last = before[before.length - 1]!
  const first = said[0]!
  if (UNSPACED.test(last) || UNSPACED.test(first)) return before + said
  return `${before} ${said}`
}

/** Why dictation stopped working, for the message under the button. */
export type DictationFailure = 'denied' | 'failed'

/**
 * A recognition error as a failure to show: a refused microphone is `denied`,
 * silence and a deliberate stop are nothing, the rest is `failed`.
 */
export function dictationFailureOf(error: string | undefined): DictationFailure | null {
  if (error === 'not-allowed' || error === 'service-not-allowed') return 'denied'
  if (error === 'no-speech' || error === 'aborted') return null
  return 'failed'
}

export type DictationStatus = 'idle' | 'listening'

/**
 * What a listening dictation is doing, for the button to show: `opening`
 * until the microphone is open (the browser may be asking for it), `ready`
 * while it is open and no words are arriving, `speech` while a phrase is
 * being recognised, `closing` once the microphone is closed or was asked to
 * close and only the results still owed can arrive.
 * `speech` is read from the results alone, an interim result with words in
 * it being a phrase in progress: a recognizer's sound and speech events fire for any noise and,
 * in a continuous recognition, do not end until the microphone closes.
 */
export type DictationActivity = 'opening' | 'ready' | 'speech' | 'closing'

export type DictationOptions = {
  /** A new recognizer; may throw where the browser refuses one. */
  create: () => SpeechRecognizer
  language: string
  /** The composer's text now. */
  readText: () => string
  /** Replaces the composer's text. */
  writeText: (text: string) => void
  onStatus: (status: DictationStatus) => void
  onFailure: (failure: DictationFailure) => void
  /** Told while listening, each time the activity changes; starts at `opening`. */
  onActivity?: (activity: DictationActivity) => void
}

export type Dictation = {
  /** Starts listening; a no-op while already listening. */
  start(): void
  /** Asks the recognizer to finish: what was said so far still arrives. */
  stop(): void
  /** Ends listening at once; nothing further is written. */
  dispose(): void
  listening(): boolean
}

/**
 * One composer's dictation. While listening, each result rewrites the
 * composer as "the text before" + "what was said since". Text changed by
 * anything else in between (typing, a send, a clear) becomes the new "before",
 * with whatever speech was on screen at that moment kept as the person left
 * it: only results that began after it are added, so a phrase still being
 * revised when the person typed is not written a second time. A box found
 * empty after dictation wrote into it was sent or cleared: the dictation ends
 * there, so nothing said afterwards starts the next message unasked.
 * `onActivity` follows the microphone: `opening` from the start until it is
 * open, `ready` and `speech` as phrases come and go, `closing` once `stop()`
 * asked the recognizer to finish or the browser closed the microphone itself.
 */
export function createDictation(options: DictationOptions): Dictation {
  let recognizer: SpeechRecognizer | null = null
  let before = ''
  let from = 0
  // The count of results the last write put on screen.
  let shown = 0
  let written: string | null = null
  let activity: DictationActivity = 'opening'

  const show = (next: DictationActivity) => {
    if (activity === next) return
    activity = next
    options.onActivity?.(next)
  }

  const finish = () => {
    const ended = recognizer
    if (!ended) return
    ended.onresult = null
    ended.onerror = null
    ended.onend = null
    ended.onaudiostart = null
    ended.onaudioend = null
    recognizer = null
    options.onStatus('idle')
  }

  const end = () => {
    const ended = recognizer
    if (!ended) return
    finish()
    try {
      ended.abort()
    } catch {
      // Already ended.
    }
  }

  return {
    start() {
      if (recognizer) return
      let next: SpeechRecognizer
      try {
        next = options.create()
      } catch {
        options.onFailure('failed')
        return
      }
      next.lang = options.language
      next.continuous = true
      next.interimResults = true
      before = options.readText()
      from = 0
      shown = 0
      written = null
      activity = 'opening'
      next.onresult = event => {
        if (recognizer !== next) return
        const current = options.readText()
        if (written && current === '') {
          end()
          return
        }
        if (current !== (written ?? before)) {
          before = current
          from = shown
        }
        const text = joinDictation(before, spokenText(event.results, from))
        written = text
        shown = event.results.length
        if (text !== current) options.writeText(text)
        // A phrase still being revised is speech in progress, unless the
        // recognizer took it back to nothing; a result also shows the
        // microphone open where no audio event said so.
        const last = event.results[event.results.length - 1]
        const inProgress =
          last !== undefined && last.isFinal !== true && (last[0]?.transcript ?? '').trim() !== ''
        if (activity !== 'closing') show(inProgress ? 'speech' : 'ready')
      }
      next.onaudiostart = () => {
        if (recognizer === next && activity === 'opening') show('ready')
      }
      next.onaudioend = () => {
        if (recognizer === next) show('closing')
      }
      next.onerror = event => {
        if (recognizer !== next) return
        const failure = dictationFailureOf(event?.error)
        if (failure) options.onFailure(failure)
      }
      next.onend = () => {
        if (recognizer === next) finish()
      }
      recognizer = next
      options.onActivity?.('opening')
      try {
        next.start()
      } catch {
        finish()
        options.onFailure('failed')
        return
      }
      // A recognizer that ended inside `start()` is not listening.
      if (recognizer === next) options.onStatus('listening')
    },
    stop() {
      if (!recognizer) return
      show('closing')
      try {
        recognizer.stop()
      } catch {
        finish()
      }
    },
    dispose: end,
    listening: () => recognizer !== null,
  }
}
