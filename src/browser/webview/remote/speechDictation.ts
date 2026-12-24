/**
 * Dictation into the composer on a remote client page (F-24): the browser's
 * own speech recognition (the Web Speech API's `SpeechRecognition`, prefixed
 * `webkit` in Chromium browsers) turns speech into text, and the text is
 * written into the composer after what it already holds. Spoken commands
 * edit the text or ask for a send, and a pause may ask for one where the
 * voice settings say so; the send itself is the composer's.
 * Security: recognition runs only between `start()` and the end the browser
 * reports; the audio goes from the browser to its own speech service and
 * never through the runtime. The browser asks for the microphone itself, and
 * dictation is offered only on the desktop's own loopback page.
 */
import type { Locale } from '../i18n/translate'
import {
  applyVoiceEdit,
  dictationPhrases,
  isVoiceEdit,
  matchVoiceCommand,
  type VoicePhrases,
} from './voiceSettings'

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
  /** Listens to `track`, or without one to the browser's default microphone. */
  start(track?: MediaStreamTrack): void
  stop(): void
  abort(): void
}

export type SpeechRecognizerCtor = new () => SpeechRecognizer

// The names a page on the desktop itself is opened under.
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

const isLoopback = (host: unknown): boolean => typeof host === 'string' && LOOPBACK_HOSTS.has(host.toLowerCase())

/** Whether this page was opened at this computer's own address. */
export function isOwnComputerPage(): boolean {
  return isLoopback(globalThis.location?.hostname)
}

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
  if (!isLoopback(page.location?.hostname)) return null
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

// The region a script stands for where a tag names the script and no region.
const SCRIPT_REGION: Record<string, string> = { 'zh-hant': 'TW', 'zh-hans': 'CN' }

// A browser's language tag as a recognition language: the language and, where
// the tag has one, the region (`zh-Hant-TW` is `zh-TW`, `zh-Hant` too, and
// `zh-yue-HK` is `zh-HK`). Only the subtag after the language, its
// three-letter extensions and the script is a region: what follows
// (variants, `-u-` and `-x-` extensions) is not read. Null for what is not
// a tag.
function recognitionTag(tag: string | undefined): string | null {
  const parts = (tag ?? '').trim().split('-')
  const language = (parts[0] ?? '').toLowerCase()
  if (!/^[a-z]{2,3}$/.test(language)) return null
  let at = 1
  while (at <= 3 && /^[a-z]{3}$/i.test(parts[at] ?? '')) at += 1
  const script = /^[a-z]{4}$/i.test(parts[at] ?? '') ? parts[at]!.toLowerCase() : null
  const next = parts[script ? at + 1 : at] ?? ''
  const region = /^([a-z]{2}|[0-9]{3})$/i.test(next)
    ? next.toUpperCase()
    : script
      ? SCRIPT_REGION[`${language}-${script}`]
      : undefined
  return region ? `${language}-${region}` : language
}

/**
 * The interface language as a recognition language: in the browser's own
 * regional form when the browser lists one (`en-GB`, `zh-TW`), else that
 * language's default region.
 */
export function dictationLanguage(locale: Locale, browserLanguages: readonly string[]): string {
  for (const listed of browserLanguages) {
    const tag = recognitionTag(listed)
    if (tag?.startsWith(`${locale}-`)) return tag
  }
  return DEFAULT_SPEECH_LANGUAGE[locale]
}

/**
 * A language dictation can be set to: its recognition tag, its name in that
 * language, and a shorter form of the name where a button needs one.
 */
export type DictationLanguage = { tag: string; name: string; short?: string }

/**
 * The languages the person can set dictation to. A fixed list: the browser
 * has no way to say which languages its speech service takes. The names are
 * each language's own endonym, the same whatever the interface language, and
 * deliberately not catalog entries.
 */
export const DICTATION_LANGUAGES: readonly DictationLanguage[] = [
  { tag: 'zh-CN', name: '中文（普通话，简体）', short: '中文（简体）' },
  { tag: 'zh-TW', name: '中文（國語，繁體）', short: '中文（繁體）' },
  { tag: 'zh-HK', name: '中文（粵語，香港）', short: '粵語' },
  { tag: 'en-US', name: 'English (United States)', short: 'English (US)' },
  { tag: 'en-GB', name: 'English (United Kingdom)', short: 'English (UK)' },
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
    // A page that may not store has nothing kept.
  }
}

/**
 * The language of automatic dictation: the interface language's
 * (`dictationLanguage`), unless the interface is in English, the language
 * `resolveLocale` falls back to, and the browser's own first language is one
 * the interface does not come in. There English is only a stand-in, and the browser's
 * language is recognised: as an offered language where its region is not
 * given, else as the browser names it.
 */
export function automaticDictationLanguage(
  locale: Locale,
  browserLanguages: readonly string[],
): string {
  const first = recognitionTag(browserLanguages[0])
  if (first === null || locale !== 'en') return dictationLanguage(locale, browserLanguages)
  const language = first.split('-')[0]!
  if (Object.hasOwn(DEFAULT_SPEECH_LANGUAGE, language)) return dictationLanguage(locale, browserLanguages)
  if (first !== language) return first
  return DICTATION_LANGUAGES.find(offered => offered.tag.startsWith(`${language}-`))?.tag ?? first
}

/** The language to recognise: the person's choice when it is on the list, else the automatic one. */
export function resolveDictationLanguage(
  choice: string | null,
  locale: Locale,
  browserLanguages: readonly string[],
): string {
  return offeredTag(choice) ?? automaticDictationLanguage(locale, browserLanguages)
}

/**
 * A language's own name: the list's where it has the tag, else the browser's
 * name for it, else the tag itself.
 */
export function dictationLanguageName(tag: string): string {
  const lower = tag.toLowerCase()
  const offered = DICTATION_LANGUAGES.find(language => language.tag.toLowerCase() === lower)
  if (offered) return offered.name
  try {
    return new Intl.DisplayNames([tag], { type: 'language', languageDisplay: 'standard' }).of(tag) ?? tag
  } catch {
    return tag
  }
}

/** `dictationLanguageName`, in the shorter form where the list has one. */
export function dictationLanguageShortName(tag: string): string {
  const lower = tag.toLowerCase()
  const offered = DICTATION_LANGUAGES.find(language => language.tag.toLowerCase() === lower)
  return offered?.short ?? dictationLanguageName(tag)
}

// The page's storage, or null where the browser refuses it.
function pageStorage(): DictationChoiceStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

// The choice as every composer on the page shows it: read from the page's
// storage when first asked for, held here while anything listens for it.
let heldChoice: string | null | undefined
const choiceListeners = new Set<() => void>()
// Counts the choices made on this page, so a listener can tell its own page's
// pick from one another tab stored.
let localPicks = 0

export function localDictationPickCount(): number {
  return localPicks
}

function holdChoice(tag: string | null): void {
  if (tag === heldChoice) return
  heldChoice = tag
  for (const listener of [...choiceListeners]) listener()
}

// Another tab of the same page chose, or its storage was cleared: this one follows.
function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== DICTATION_LANGUAGE_STORAGE_KEY) return
  holdChoice(readDictationChoice(pageStorage()))
}

/** The dictation language chosen on this page, or null for automatic. */
export function dictationChoice(): string | null {
  if (heldChoice === undefined) heldChoice = readDictationChoice(pageStorage())
  return heldChoice
}

/**
 * Chooses the dictation language (null for automatic) for every composer on
 * the page and keeps it in the page's storage; a page that may not store
 * has it for as long as a composer shows it.
 */
export function chooseDictationLanguage(tag: string | null): void {
  const offered = offeredTag(tag)
  const held = dictationChoice()
  writeDictationChoice(pageStorage(), offered)
  if (offered !== held) localPicks += 1
  holdChoice(offered)
}

/** Calls `listener` whenever the choice changes, here or in another tab. Returns the unsubscribe. */
export function subscribeDictationChoice(listener: () => void): () => void {
  if (choiceListeners.size === 0) {
    // Nothing followed the storage until now: the next read is a fresh one.
    heldChoice = undefined
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  }
  choiceListeners.add(listener)
  return () => {
    choiceListeners.delete(listener)
    if (choiceListeners.size > 0) return
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
    heldChoice = undefined
  }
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

/**
 * How long `windDown` waits for a recognizer to report its end before it ends
 * the recognizer itself.
 */
export const DICTATION_WIND_DOWN_MS = 2000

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
  /** The command phrases in force, read at each finished phrase; null where commands are off. */
  phrases?: () => VoicePhrases | null
  /** How long a pause after a finished phrase waits before sending, or null where a pause does not send. */
  autoSendMs?: () => number | null
  /** A send command was said, or a pause ran out: `now` stops the running reply first. */
  onSend?: (how: 'normal' | 'now') => void
  /** When a pause will send (a `Date.now()` time), or null when nothing is counting down. */
  onCountdown?: (endsAt: number | null) => void
}

export type Dictation = {
  /** Starts listening; a no-op while already listening. */
  start(): void
  /** Asks the recognizer to finish: what was said so far still arrives. */
  stop(): void
  /** Ends listening at once; nothing further is written. */
  dispose(): void
  /**
   * Asks the recognizer to finish, as `stop()` does, and calls `then` once it
   * has ended: what it still owed lands first. One that has not ended within
   * `DICTATION_WIND_DOWN_MS` is ended as `dispose()` ends it. Not listening:
   * `then` is called at once. A later `windDown` replaces an earlier `then`.
   */
  windDown(then: () => void): void
  listening(): boolean
  /** Listening and meant to go on: neither asked to stop nor closed by the browser. */
  continuing(): boolean
  /** Stops a pause from sending what is in the box. */
  cancelSend(): void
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
 * A finished phrase that ends in a command phrase is not written as words: an
 * edit command changes the box, a send command calls `onSend`. Where
 * `autoSendMs` gives a time, a finished phrase starts a countdown that any
 * later result stops, and `onSend` is called when it runs out.
 */
export function createDictation(options: DictationOptions): Dictation {
  let recognizer: SpeechRecognizer | null = null
  let before = ''
  let from = 0
  // The count of results the last write put on screen.
  let shown = 0
  let written: string | null = null
  let activity: DictationActivity = 'opening'
  let countdown: ReturnType<typeof setTimeout> | null = null
  // What `windDown` runs once the recognizer has ended, and its bound.
  let afterEnd: (() => void) | null = null
  let windDownBound: ReturnType<typeof setTimeout> | null = null

  const clearCountdown = () => {
    if (countdown === null) return
    clearTimeout(countdown)
    countdown = null
    options.onCountdown?.(null)
  }

  const startCountdown = () => {
    const wait = options.autoSendMs?.() ?? null
    if (wait === null || !options.readText().trim()) return
    countdown = setTimeout(() => {
      countdown = null
      options.onCountdown?.(null)
      options.onSend?.('normal')
    }, wait)
    options.onCountdown?.(Date.now() + wait)
  }

  const show = (next: DictationActivity) => {
    if (activity === next) return
    activity = next
    options.onActivity?.(next)
  }

  const finish = () => {
    clearCountdown()
    const done = recognizer
    if (!done) return
    done.onresult = null
    done.onerror = null
    done.onend = null
    done.onaudiostart = null
    done.onaudioend = null
    recognizer = null
    options.onStatus('idle')
  }

  // Runs what `windDown` left for the end, after the recognizer is let go.
  const ended = () => {
    if (windDownBound !== null) clearTimeout(windDownBound)
    windDownBound = null
    const then = afterEnd
    afterEnd = null
    then?.()
  }

  const end = () => {
    const ending = recognizer
    if (!ending) return
    finish()
    try {
      ending.abort()
    } catch {
      // Already ended.
    }
    ended()
  }

  const stop = () => {
    if (!recognizer) return
    show('closing')
    try {
      recognizer.stop()
    } catch {
      finish()
      ended()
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
        clearCountdown()
        const count = event.results.length
        const final = event.results[count - 1]?.isFinal === true
        const spoken = spokenText(event.results, from)
        const phrases = final ? (options.phrases?.() ?? null) : null
        const command = phrases ? matchVoiceCommand(spoken, dictationPhrases(phrases)) : null
        if (command) {
          let next = joinDictation(before, command.before)
          if (isVoiceEdit(command.action)) next = applyVoiceEdit(next, command.action, options.language)
          before = next
          from = count
          shown = count
          written = next
          if (next !== current) options.writeText(next)
          if (activity !== 'closing') show('ready')
          if (command.action === 'send' || command.action === 'sendNow') {
            options.onSend?.(command.action === 'sendNow' ? 'now' : 'normal')
          } else if (isVoiceEdit(command.action)) startCountdown()
          return
        }
        const text = joinDictation(before, spoken)
        written = text
        shown = count
        if (text !== current) options.writeText(text)
        if (final) startCountdown()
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
        if (recognizer !== next) return
        finish()
        ended()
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
    stop,
    dispose: end,
    windDown(then) {
      if (!recognizer) {
        then()
        return
      }
      afterEnd = then
      if (windDownBound === null) windDownBound = setTimeout(end, DICTATION_WIND_DOWN_MS)
      if (activity !== 'closing') stop()
    },
    listening: () => recognizer !== null,
    continuing: () => recognizer !== null && activity !== 'closing',
    cancelSend: clearCountdown,
  }
}
