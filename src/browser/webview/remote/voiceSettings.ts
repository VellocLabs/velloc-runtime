/**
 * Voice settings and voice commands on a remote client page (F-24): how a
 * pause or a spoken command sends, what a send does while a reply runs, how a
 * voice conversation reads its replies, and the phrases each command answers
 * to in each recognition language. The settings belong to the browser the
 * page is open in (its voices are that browser's own) and are kept in the
 * page's storage, like the dictation language.
 */

/** What can be said at the end of a sentence to act instead of being written. */
export type VoiceAction =
  | 'send'
  | 'sendNow'
  | 'cancel'
  | 'clear'
  | 'deleteLast'
  | 'stopReading'
  | 'endCall'
  | 'comma'
  | 'period'
  | 'question'
  | 'exclamation'
  | 'colon'
  | 'newLine'
  | 'newParagraph'

/** Every action, in the order the settings list them. */
export const VOICE_ACTIONS: readonly VoiceAction[] = [
  'send',
  'sendNow',
  'cancel',
  'clear',
  'deleteLast',
  'stopReading',
  'endCall',
  'comma',
  'period',
  'question',
  'exclamation',
  'colon',
  'newLine',
  'newParagraph',
]

/** `pause`: a pause sends; `command`: only a send command does; `both`: either. */
export type VoiceSendMode = 'pause' | 'command' | 'both'
/** A send while a reply runs: queued for after it, or added to it. */
export type VoiceWhileRunning = 'queue' | 'inject'
/** What a reading does when the person starts talking over it. */
export type VoiceBargeIn = 'lower' | 'pause' | 'off'

export type VoicePhrases = Record<VoiceAction, readonly string[]>

export type VoiceSettings = {
  sendMode: VoiceSendMode
  pauseMs: number
  whileRunning: VoiceWhileRunning
  /** Dictation sends after a pause too (a send command always does). */
  dictationSends: boolean
  bargeIn: VoiceBargeIn
  /** The reading voice's `voiceURI`, or null for the language's default. */
  voice: string | null
  rate: number
  /** Per recognition language (`zh`, `en`, ...): the person's phrases for an action; an empty list turns it off. */
  phrases: Readonly<Record<string, Partial<VoicePhrases>>>
}

export const VOICE_PAUSE_MIN_MS = 1_000
export const VOICE_PAUSE_MAX_MS = 5_000
export const VOICE_RATE_MIN = 0.8
export const VOICE_RATE_MAX = 1.5
/** The most phrases one action answers to. */
export const VOICE_MAX_PHRASES = 8

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  sendMode: 'pause',
  pauseMs: 3_000,
  whileRunning: 'queue',
  dictationSends: false,
  bargeIn: 'lower',
  voice: null,
  rate: 1,
  phrases: {},
}

/**
 * The phrases each command answers to by default, per recognition language.
 * Each list is in the language it is spoken in, whatever the interface
 * language, so these are deliberately not catalog entries.
 */
const DEFAULT_PHRASES: Readonly<Record<string, VoicePhrases>> = {
  zh: {
    send: ['发送', '发出去'],
    sendNow: ['立刻发送', '马上发送', '马上发'],
    cancel: ['取消发送', '取消'],
    clear: ['清空', '全部删除'],
    deleteLast: ['删除上一句', '删掉上一句'],
    stopReading: ['停止朗读', '别读了'],
    endCall: ['结束通话', '挂断'],
    comma: ['逗号'],
    period: ['句号'],
    question: ['问号'],
    exclamation: ['感叹号'],
    colon: ['冒号'],
    newLine: ['换行'],
    newParagraph: ['新段落', '另起一段'],
  },
  en: {
    send: ['send', 'send it'],
    sendNow: ['send now'],
    cancel: ['cancel'],
    clear: ['clear all text', 'clear all'],
    deleteLast: ['delete last sentence'],
    stopReading: ['stop reading'],
    endCall: ['end call', 'hang up'],
    comma: ['comma'],
    period: ['period', 'full stop'],
    question: ['question mark'],
    exclamation: ['exclamation mark', 'exclamation point'],
    colon: ['colon'],
    newLine: ['new line'],
    newParagraph: ['new paragraph'],
  },
  ja: {
    send: ['送信'],
    sendNow: ['今すぐ送信'],
    cancel: ['キャンセル'],
    clear: ['全部消して', 'すべて消去'],
    deleteLast: ['前の文を削除'],
    stopReading: ['読み上げ停止'],
    endCall: ['通話終了'],
    comma: ['読点'],
    period: ['句点'],
    question: ['疑問符', 'はてな'],
    exclamation: ['感嘆符'],
    colon: ['コロン'],
    newLine: ['改行'],
    newParagraph: ['新しい段落'],
  },
  ko: {
    send: ['전송', '보내기'],
    sendNow: ['지금 전송', '바로 보내기'],
    cancel: ['취소'],
    clear: ['모두 지우기'],
    deleteLast: ['마지막 문장 삭제'],
    stopReading: ['읽기 중지'],
    endCall: ['통화 종료'],
    comma: ['쉼표'],
    period: ['마침표'],
    question: ['물음표'],
    exclamation: ['느낌표'],
    colon: ['콜론'],
    newLine: ['줄 바꿈', '새 줄'],
    newParagraph: ['새 단락'],
  },
  de: {
    send: ['senden', 'abschicken'],
    sendNow: ['sofort senden', 'jetzt senden'],
    cancel: ['abbrechen'],
    clear: ['alles löschen'],
    deleteLast: ['letzten Satz löschen'],
    stopReading: ['vorlesen stoppen'],
    endCall: ['Gespräch beenden', 'auflegen'],
    comma: ['Komma'],
    period: ['Punkt'],
    question: ['Fragezeichen'],
    exclamation: ['Ausrufezeichen'],
    colon: ['Doppelpunkt'],
    newLine: ['neue Zeile'],
    newParagraph: ['neuer Absatz'],
  },
  es: {
    send: ['enviar', 'envíalo'],
    sendNow: ['enviar ahora'],
    cancel: ['cancelar'],
    clear: ['borrar todo'],
    deleteLast: ['borrar última frase'],
    stopReading: ['deja de leer'],
    endCall: ['terminar llamada', 'colgar'],
    comma: ['coma'],
    period: ['punto'],
    question: ['signo de interrogación'],
    exclamation: ['signo de exclamación'],
    colon: ['dos puntos'],
    newLine: ['nueva línea'],
    newParagraph: ['nuevo párrafo'],
  },
  fr: {
    send: ['envoyer', 'envoie'],
    sendNow: ['envoyer maintenant'],
    cancel: ['annuler'],
    clear: ['tout effacer'],
    deleteLast: ['effacer la dernière phrase'],
    stopReading: ['arrête de lire'],
    endCall: ['raccrocher', "fin de l'appel"],
    comma: ['virgule'],
    period: ['point'],
    question: ["point d'interrogation"],
    exclamation: ["point d'exclamation"],
    colon: ['deux points', 'deux-points'],
    newLine: ['à la ligne', 'nouvelle ligne'],
    newParagraph: ['nouveau paragraphe'],
  },
}

/** The language part of a recognition tag (`zh-CN` → `zh`). */
export function voiceLanguageBase(language: string): string {
  return language.split(/[-_]/)[0]!.toLowerCase()
}

/** Whether `language` has default command phrases; one without starts with none. */
export function hasDefaultPhrases(language: string): boolean {
  return Object.hasOwn(DEFAULT_PHRASES, voiceLanguageBase(language))
}

/** The default phrases of `language`'s commands; none for a language without a list. */
export function defaultPhrases(language: string): VoicePhrases {
  const base = voiceLanguageBase(language)
  if (Object.hasOwn(DEFAULT_PHRASES, base)) return DEFAULT_PHRASES[base]!
  return Object.fromEntries(VOICE_ACTIONS.map(action => [action, []])) as unknown as VoicePhrases
}

/** The phrases in force for `language`: the person's where set, else the defaults. */
export function phrasesFor(settings: VoiceSettings, language: string): VoicePhrases {
  const own = settings.phrases[voiceLanguageBase(language)] ?? {}
  const defaults = defaultPhrases(language)
  return Object.fromEntries(
    VOICE_ACTIONS.map(action => [action, own[action] ?? defaults[action]]),
  ) as unknown as VoicePhrases
}

// Punctuation a recognizer may put around a command.
const EDGE_PUNCTUATION = /[\s.,;:!?。，、；：！？…"'“”‘’「」]+$/u

function trimEnd(text: string): string {
  return text.replace(EDGE_PUNCTUATION, '')
}

// A letter or digit: a phrase in a spaced script must not start inside a word.
const WORD_CHAR = /[\p{L}\p{N}]/u
const UNSPACED = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/

/**
 * The command said at the end of `text`, if any, and the text before it with
 * the punctuation between them removed. The longest matching phrase wins, so
 * a phrase that ends another (`发送` in `立刻发送`) does not take it. Case is
 * ignored; a phrase must start at a word start unless it is in a script
 * written without spaces.
 */
export function matchVoiceCommand(
  text: string,
  phrases: VoicePhrases,
): { action: VoiceAction; before: string } | null {
  const said = trimEnd(text)
  const lower = said.toLocaleLowerCase()
  let best: { action: VoiceAction; length: number } | null = null
  for (const action of VOICE_ACTIONS) {
    for (const raw of phrases[action]) {
      const phrase = trimEnd(raw.trim()).toLocaleLowerCase()
      if (!phrase || !lower.endsWith(phrase)) continue
      if (best && best.length >= phrase.length) continue
      const at = lower.length - phrase.length
      const prev = lower[at - 1]
      if (prev !== undefined && WORD_CHAR.test(prev) && !UNSPACED.test(phrase[0]!) && !UNSPACED.test(prev)) continue
      best = { action, length: phrase.length }
    }
  }
  if (!best) return null
  return { action: best.action, before: trimEnd(said.slice(0, said.length - best.length)) }
}

const SYMBOL_ACTIONS = new Set<VoiceAction>(['comma', 'period', 'question', 'exclamation', 'colon'])

/** Whether `action` changes the text (a mark, a line, a clear, a deletion). */
export function isVoiceEdit(action: VoiceAction): boolean {
  return SYMBOL_ACTIONS.has(action) || action === 'newLine' || action === 'newParagraph' || action === 'clear' || action === 'deleteLast'
}

/** The phrases dictation acts on: the call-only commands are ignored there. */
export function dictationPhrases(phrases: VoicePhrases): VoicePhrases {
  return { ...phrases, stopReading: [], endCall: [] }
}

const FULLWIDTH = { comma: '，', period: '。', question: '？', exclamation: '！', colon: '：' }
const HALFWIDTH = { comma: ',', period: '.', question: '?', exclamation: '!', colon: ':' }

/**
 * `text` with an edit command applied: a mark (fullwidth for Chinese and
 * Japanese) or a line break added at its end, everything cleared, or its last
 * sentence removed. Text unchanged for an action that is not an edit.
 */
export function applyVoiceEdit(text: string, action: VoiceAction, language: string): string {
  if (action === 'clear') return ''
  if (action === 'newLine') return `${text.trimEnd()}\n`
  if (action === 'newParagraph') return `${text.trimEnd()}\n\n`
  if (action === 'deleteLast') {
    const body = text.replace(/[\s]+$/, '').replace(/[.!?。！？…]+$/u, '')
    const cut = Math.max(...['.', '!', '?', '。', '！', '？', '\n'].map(mark => body.lastIndexOf(mark)))
    return cut < 0 ? '' : body.slice(0, cut + 1)
  }
  if (!SYMBOL_ACTIONS.has(action)) return text
  const base = voiceLanguageBase(language)
  const marks = base === 'zh' || base === 'ja' ? FULLWIDTH : HALFWIDTH
  return trimEnd(text) + marks[action as keyof typeof marks]
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

function phraseList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const phrase = item.trim().slice(0, 60)
    const key = phrase.toLocaleLowerCase()
    if (!phrase || seen.has(key)) continue
    seen.add(key)
    out.push(phrase)
  }
  return out.slice(0, VOICE_MAX_PHRASES)
}

/** Settings read from storage, every field checked: what is missing or wrong is the default. */
export function normalizeVoiceSettings(raw: unknown): VoiceSettings {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const phrases: Record<string, Partial<VoicePhrases>> = {}
  const rawPhrases = value.phrases && typeof value.phrases === 'object' ? (value.phrases as Record<string, unknown>) : {}
  for (const [language, entry] of Object.entries(rawPhrases)) {
    if (!/^[a-z]{2,3}$/.test(language) || !entry || typeof entry !== 'object') continue
    const own: Partial<Record<VoiceAction, string[]>> = {}
    for (const action of VOICE_ACTIONS) {
      const list = phraseList((entry as Record<string, unknown>)[action])
      if (list) own[action] = list
    }
    if (Object.keys(own).length > 0) phrases[language] = own
  }
  const d = DEFAULT_VOICE_SETTINGS
  return {
    sendMode: oneOf(value.sendMode, ['pause', 'command', 'both'], d.sendMode),
    pauseMs: Math.round(clamp(value.pauseMs, VOICE_PAUSE_MIN_MS, VOICE_PAUSE_MAX_MS, d.pauseMs)),
    whileRunning: oneOf(value.whileRunning, ['queue', 'inject'], d.whileRunning),
    dictationSends: typeof value.dictationSends === 'boolean' ? value.dictationSends : d.dictationSends,
    bargeIn: oneOf(value.bargeIn, ['lower', 'pause', 'off'], d.bargeIn),
    voice: typeof value.voice === 'string' && value.voice ? value.voice.slice(0, 300) : null,
    rate: Math.round(clamp(value.rate, VOICE_RATE_MIN, VOICE_RATE_MAX, d.rate) * 10) / 10,
    phrases,
  }
}

/** Where the page keeps the voice settings. */
export const VOICE_SETTINGS_STORAGE_KEY = 'nexus.voiceSettings'

type SettingsStore = Pick<Storage, 'getItem' | 'setItem'>

export function readVoiceSettings(store: SettingsStore | null): VoiceSettings {
  try {
    const raw = store?.getItem(VOICE_SETTINGS_STORAGE_KEY)
    return normalizeVoiceSettings(raw ? JSON.parse(raw) : null)
  } catch {
    return DEFAULT_VOICE_SETTINGS
  }
}

export function writeVoiceSettings(store: SettingsStore | null, settings: VoiceSettings): void {
  try {
    store?.setItem(VOICE_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // A page that may not store keeps them for as long as it is open.
  }
}

function pageStorage(): SettingsStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

let held: VoiceSettings | undefined
const listeners = new Set<() => void>()

function hold(next: VoiceSettings): void {
  held = next
  for (const listener of [...listeners]) listener()
}

function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== VOICE_SETTINGS_STORAGE_KEY) return
  hold(readVoiceSettings(pageStorage()))
}

/** The page's voice settings now. */
export function voiceSettings(): VoiceSettings {
  if (held === undefined) held = readVoiceSettings(pageStorage())
  return held
}

/** Changes some settings for every control on the page and keeps them. */
export function updateVoiceSettings(change: Partial<VoiceSettings>): void {
  const next = normalizeVoiceSettings({ ...voiceSettings(), ...change })
  writeVoiceSettings(pageStorage(), next)
  hold(next)
}

/** Sets `language`'s phrases for `action`; null puts back the defaults. */
export function setVoicePhrases(language: string, action: VoiceAction, list: readonly string[] | null): void {
  const base = voiceLanguageBase(language)
  const current = voiceSettings().phrases
  const own: Partial<Record<VoiceAction, readonly string[]>> = { ...(current[base] ?? {}) }
  if (list === null) delete own[action]
  else own[action] = list
  updateVoiceSettings({ phrases: { ...current, [base]: own } })
}

/** Puts every phrase of `language` back to the defaults. */
export function resetVoicePhrases(language: string): void {
  const { [voiceLanguageBase(language)]: _dropped, ...rest } = voiceSettings().phrases
  updateVoiceSettings({ phrases: rest })
}

/** Calls `listener` whenever the settings change, here or in another tab. Returns the unsubscribe. */
export function subscribeVoiceSettings(listener: () => void): () => void {
  if (listeners.size === 0) {
    held = undefined
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
    held = undefined
  }
}

/** A reading voice the settings can offer. */
export type VoiceChoice = { uri: string; name: string; online: boolean }

// A voice's language as a tag: some browsers write it with an underscore.
function voiceTag(voice: Pick<SpeechSynthesisVoice, 'lang'>): string {
  return voice.lang.replace(/_/g, '-')
}

/**
 * The language a tag is spoken in: its language part, except that Cantonese
 * (`zh-HK`, `zh-MO`, `zh-yue`, `yue`) is `yue`, since it and Mandarin share
 * `zh` but a listener of one may not follow the other.
 */
function spokenLanguage(tag: string): string {
  const base = voiceLanguageBase(tag)
  return base === 'zh' && /-(?:hk|mo|yue)(?:-|$)/i.test(tag) ? 'yue' : base
}

// Whether `voice` speaks `language`, in whatever region's accent.
function voiceSpeaks(voice: Pick<SpeechSynthesisVoice, 'lang'>, language: string): boolean {
  return spokenLanguage(voiceTag(voice)) === spokenLanguage(language)
}

/**
 * Whether `voice` can be chosen to read `language`: any voice of the
 * language, Cantonese and Mandarin ones for either.
 */
export function voiceOffered(voice: Pick<SpeechSynthesisVoice, 'lang'>, language: string): boolean {
  const written = (tag: string) => voiceLanguageBase(tag).replace(/^yue$/, 'zh')
  return written(voice.lang) === written(language)
}

/**
 * The voice that reads `language` when none is chosen: one of its own region
 * before another's, and in each an online (natural) voice before one built
 * into the system. Never Cantonese for Mandarin or the reverse: that is only
 * read when chosen. Null when no voice speaks the language.
 */
export function defaultVoiceFor<V extends Pick<SpeechSynthesisVoice, 'lang' | 'localService'>>(
  voices: readonly V[],
  language: string,
): V | null {
  const wanted = language.toLowerCase()
  const speaking = voices.filter(voice => voiceSpeaks(voice, language))
  const ofRegion = speaking.filter(voice => voiceTag(voice).toLowerCase() === wanted)
  const from = ofRegion.length > 0 ? ofRegion : speaking
  return from.find(voice => voice.localService === false) ?? from[0] ?? null
}

/**
 * A voice's own name, without what Edge and Windows add around it (the maker,
 * *Online (Natural)*, the language): *Microsoft Yunxi Online (Natural) -
 * Chinese (Mainland)* is *Yunxi*. A name in any other form is returned as it
 * is.
 */
export function shortVoiceName(name: string): string {
  return /^Microsoft\s+(\S.*?)(?:\s+Online)?(?:\s*\(Natural\))?\s+-\s+\S/.exec(name)?.[1] ?? name
}

/**
 * The voices offered for `language` (`voiceOffered`): those that speak it
 * before those of its other spoken form (Cantonese for Mandarin), online
 * (natural) voices first in each, then by name.
 */
export function voicesFor(
  voices: readonly Pick<SpeechSynthesisVoice, 'voiceURI' | 'name' | 'lang' | 'localService'>[],
  language: string,
): VoiceChoice[] {
  return voices
    .filter(voice => voiceOffered(voice, language))
    .sort(
      (a, b) =>
        Number(voiceSpeaks(b, language)) - Number(voiceSpeaks(a, language)) ||
        Number(a.localService) - Number(b.localService) ||
        a.name.localeCompare(b.name),
    )
    .map(voice => ({ uri: voice.voiceURI, name: voice.name, online: !voice.localService }))
}
