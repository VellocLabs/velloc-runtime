/**
 * A hands-free voice conversation on a remote client page (F-24): the
 * browser's speech recognition listens, a pause in speech sends what was
 * said, and the reply is read aloud sentence by sentence through the
 * browser's speech synthesis; when the reading ends, listening starts again.
 * The model that answers is the session's own: speech is only the way in and
 * out of an ordinary text turn.
 * Security: the microphone is open only while the call is listening; it is
 * closed while a turn is sent, worked on and read, so the reading is never
 * heard as the person's speech. Audio goes from the browser to its own speech
 * service and never through the runtime.
 */
import {
  dictationFailureOf,
  spokenText,
  type DictationFailure,
  type SpeechRecognizer,
} from './speechDictation'

/** How long a pause in speech must last before what was said is sent. */
export const VOICE_CALL_PAUSE_MS = 1_500

// A recognition the browser ends this many times in a row without opening
// the microphone, or with an error, is not going to work: the call ends.
const MAX_SILENT_RESTARTS = 3

// A reply this long with no sentence end in it is read up to its last comma.
const LONG_CLAUSE = 120

/** What a call is doing, for the call panel. */
export type VoiceCallMode = 'connecting' | 'listening' | 'thinking' | 'speaking'

/** Reads text aloud. `speak` resolves when the text has been read or was cancelled. */
export type Speaker = {
  speak(text: string): Promise<void>
  cancel(): void
}

export type VoiceCallOptions = {
  /** A new recognizer; may throw where the browser refuses one. */
  create: () => SpeechRecognizer
  language: string
  speaker: Speaker
  /** Sends what was said as the person's message. */
  send: (text: string) => void
  onMode: (mode: VoiceCallMode) => void
  /** What is being heard now (interim included), or '' once it was sent. */
  onHeard?: (text: string) => void
  /** The sentence being read now, or '' between sentences. */
  onSpeaking?: (text: string) => void
  onFailure: (failure: DictationFailure) => void
  /** The call ended, by `end()` or by a failure. */
  onEnd: () => void
  pauseMs?: number
}

export type VoiceCall = {
  /** Starts listening; a no-op once started. */
  start(): void
  /** Ends the call: the microphone closes and any reading stops. */
  end(): void
  /** Stops reading the current reply and listens again; the rest of that reply is not read. */
  interrupt(): void
  /** Closes (true) or reopens (false) the microphone while the call goes on. */
  setMuted(muted: boolean): void
  /**
   * The reply to the last sent message so far: the whole text each time, and
   * `done` once the turn has finished. Ignored unless a sent message is
   * waiting for its reply.
   */
  reply(text: string, done: boolean): void
  mode(): VoiceCallMode
  active(): boolean
}

// Sentence ends: CJK full stops and marks, and Latin ones followed by space.
const SENTENCE_END = /[。！？；!?;]+["'”’」』)）]*|[.:]+["'”’)]*(?=\s)|\n+/g
const CLAUSE_END = /[，、,]/g

/**
 * The part of a reply to read: closed code blocks are left out, and an open
 * one cuts the reply where it begins (its text is code until it closes). Grows
 * only at its end while the reply grows, so an offset into it stays valid.
 */
export function readableReply(text: string): string {
  let out = ''
  let at = 0
  for (;;) {
    const open = text.indexOf('```', at)
    if (open < 0) return out + text.slice(at)
    out += text.slice(at, open)
    const close = text.indexOf('```', open + 3)
    if (close < 0) return out
    at = close + 3
  }
}

/** One sentence of markdown as words to say: markup, links and inline code marks removed. */
export function speakable(sentence: string): string {
  return sentence
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/[`*_~|#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The whole sentences at the start of `text`, and how many characters they
 * take. With `flush`, what is left at the end is a sentence too. A long run
 * with no sentence end is cut at its last comma so reading does not wait for it.
 */
export function takeSentences(text: string, flush: boolean): { sentences: string[]; used: number } {
  const sentences: string[] = []
  let used = 0
  SENTENCE_END.lastIndex = 0
  for (let match = SENTENCE_END.exec(text); match; match = SENTENCE_END.exec(text)) {
    const end = match.index + match[0].length
    sentences.push(text.slice(used, end))
    used = end
  }
  const rest = text.slice(used)
  if (flush) {
    if (rest.trim()) sentences.push(rest)
    return { sentences, used: text.length }
  }
  if (rest.length > LONG_CLAUSE) {
    let cut = -1
    CLAUSE_END.lastIndex = 0
    for (let match = CLAUSE_END.exec(rest); match; match = CLAUSE_END.exec(rest)) cut = match.index + 1
    if (cut > 0) {
      sentences.push(rest.slice(0, cut))
      used += cut
    }
  }
  return { sentences, used }
}

export function createVoiceCall(options: VoiceCallOptions): VoiceCall {
  const pauseMs = options.pauseMs ?? VOICE_CALL_PAUSE_MS
  let started = false
  let ended = false
  let muted = false
  let mode: VoiceCallMode = 'connecting'
  let recognizer: SpeechRecognizer | null = null
  let heard = ''
  let pauseTimer: ReturnType<typeof setTimeout> | null = null
  let silentRestarts = 0
  // The reply being read: how much of its readable text is queued, the
  // sentences still to read, whether it is complete, whether one is being read.
  let awaitingReply = false
  let consumed = 0
  let queue: string[] = []
  let replyDone = false
  let reading = false
  // Bumped whenever reading is cut short, so a cancelled sentence's end is not acted on.
  let readGeneration = 0

  const show = (next: VoiceCallMode) => {
    if (mode === next) return
    mode = next
    options.onMode(next)
  }

  const clearPause = () => {
    if (pauseTimer !== null) clearTimeout(pauseTimer)
    pauseTimer = null
  }

  const closeMicrophone = () => {
    clearPause()
    const closing = recognizer
    if (!closing) return
    recognizer = null
    closing.onresult = null
    closing.onerror = null
    closing.onend = null
    closing.onaudiostart = null
    closing.onaudioend = null
    try {
      closing.abort()
    } catch {
      // Already ended.
    }
  }

  const fail = (failure: DictationFailure) => {
    options.onFailure(failure)
    end()
  }

  const commit = () => {
    pauseTimer = null
    const said = heard.trim()
    if (!said || ended) return
    closeMicrophone()
    heard = ''
    options.onHeard?.('')
    awaitingReply = true
    consumed = 0
    queue = []
    replyDone = false
    show('thinking')
    options.send(said)
  }

  const listen = () => {
    if (ended || recognizer) return
    heard = ''
    if (muted) {
      show('listening')
      return
    }
    let next: SpeechRecognizer
    try {
      next = options.create()
    } catch {
      fail('failed')
      return
    }
    next.lang = options.language
    next.continuous = true
    next.interimResults = true
    let opened = false
    // An error other than silence: a recognition that ends with one counts
    // toward giving up even though the microphone opened.
    let broke = false
    next.onaudiostart = () => {
      if (recognizer !== next) return
      opened = true
      silentRestarts = 0
      show('listening')
    }
    next.onresult = event => {
      if (recognizer !== next) return
      opened = true
      silentRestarts = 0
      broke = false
      show('listening')
      heard = spokenText(event.results, 0)
      options.onHeard?.(heard)
      clearPause()
      if (heard) pauseTimer = setTimeout(commit, pauseMs)
    }
    next.onerror = event => {
      if (recognizer !== next) return
      const failure = dictationFailureOf(event?.error)
      if (failure === 'denied') fail(failure)
      else if (failure) broke = true
    }
    // The browser ends a recognition by itself (a long silence, a network
    // hiccup): what was heard is sent, else listening starts over.
    next.onend = () => {
      if (recognizer !== next) return
      recognizer = null
      if (heard.trim()) {
        commit()
        return
      }
      clearPause()
      silentRestarts = opened && !broke ? 0 : silentRestarts + 1
      if (silentRestarts >= MAX_SILENT_RESTARTS) fail('failed')
      else listen()
    }
    recognizer = next
    try {
      next.start()
    } catch {
      recognizer = null
      fail('failed')
    }
  }

  const readNext = () => {
    if (ended || reading) return
    const sentence = queue.shift()
    if (sentence === undefined) {
      options.onSpeaking?.('')
      if (replyDone) {
        awaitingReply = false
        show('listening')
        listen()
      } else show('thinking')
      return
    }
    reading = true
    const generation = readGeneration
    show('speaking')
    options.onSpeaking?.(sentence)
    void options.speaker
      .speak(sentence)
      .catch(() => undefined)
      .then(() => {
        if (generation !== readGeneration) return
        reading = false
        readNext()
      })
  }

  const stopReading = () => {
    readGeneration += 1
    reading = false
    queue = []
    options.speaker.cancel()
    options.onSpeaking?.('')
  }

  function end() {
    if (ended) return
    ended = true
    awaitingReply = false
    closeMicrophone()
    stopReading()
    options.onEnd()
  }

  return {
    start() {
      if (started) return
      started = true
      options.onMode('connecting')
      listen()
    },
    end,
    interrupt() {
      if (ended || !awaitingReply) return
      awaitingReply = false
      stopReading()
      show('listening')
      listen()
    },
    setMuted(next) {
      if (muted === next) return
      muted = next
      if (ended || awaitingReply) return
      if (muted) closeMicrophone()
      else listen()
    },
    reply(text, done) {
      if (ended || !awaitingReply) return
      const readable = readableReply(text)
      // A reply that changed under what was queued starts its reading over.
      if (readable.length < consumed) consumed = 0
      const taken = takeSentences(readable.slice(consumed), done)
      consumed += taken.used
      for (const sentence of taken.sentences) {
        const words = speakable(sentence)
        if (words) queue.push(words)
      }
      if (done) replyDone = true
      readNext()
    },
    mode: () => mode,
    active: () => started && !ended,
  }
}

/** The part of a thread message the reply is read from. */
export type ReplySourceMessage = {
  id: string
  role: string
  content: readonly unknown[]
}

/** The id of the newest message the person sent, or null for none. */
export function lastUserMessageId(messages: readonly ReplySourceMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === 'user') return messages[i]!.id
  }
  return null
}

/**
 * The text of the reply to the person's newest message: the text parts of
 * every assistant message after it, a blank line between messages. Null while
 * the newest user message is still `before`, the one that was newest when the
 * call sent: the sent message has not reached the thread yet.
 */
export function replyText(messages: readonly ReplySourceMessage[], before: string | null): string | null {
  let at = messages.length - 1
  while (at >= 0 && messages[at]!.role !== 'user') at -= 1
  if (at < 0 || messages[at]!.id === before) return null
  const texts: string[] = []
  for (const message of messages.slice(at + 1)) {
    if (message.role !== 'assistant') continue
    const text = message.content
      .map(part => {
        const piece = part as { type?: unknown; text?: unknown }
        return piece.type === 'text' && typeof piece.text === 'string' ? piece.text : ''
      })
      .join('')
    if (text.trim()) texts.push(text)
  }
  return texts.join('\n\n')
}

/**
 * A speaker over the browser's speech synthesis, in `language`'s voice where
 * the browser has one.
 */
export function createBrowserSpeaker(
  synth: SpeechSynthesis,
  Utterance: typeof SpeechSynthesisUtterance,
  language: string,
): Speaker {
  const wanted = language.toLowerCase()
  const base = wanted.split('-')[0]!
  const pickVoice = () => {
    const voices = synth.getVoices()
    const tagOf = (voice: SpeechSynthesisVoice) => voice.lang.replace('_', '-').toLowerCase()
    return (
      voices.find(voice => tagOf(voice) === wanted) ??
      voices.find(voice => tagOf(voice).split('-')[0] === base) ??
      null
    )
  }
  let finishCurrent: (() => void) | null = null
  // The utterance being spoken, held so the browser keeps delivering its end.
  let current: SpeechSynthesisUtterance | null = null
  return {
    speak(text) {
      return new Promise<void>(resolve => {
        const utterance = new Utterance(text)
        utterance.lang = language
        const voice = pickVoice()
        if (voice) utterance.voice = voice
        const finish = () => {
          if (finishCurrent === finish) finishCurrent = null
          if (current === utterance) current = null
          resolve()
        }
        finishCurrent = finish
        current = utterance
        utterance.onend = finish
        utterance.onerror = finish
        synth.speak(utterance)
      })
    },
    cancel() {
      const finish = finishCurrent
      finishCurrent = null
      current = null
      synth.cancel()
      finish?.()
    },
  }
}

/** The page's speech synthesis, or null where the browser has none. */
export function browserSpeechSynthesis(
  scope: unknown,
): { synth: SpeechSynthesis; Utterance: typeof SpeechSynthesisUtterance } | null {
  if (!scope || typeof scope !== 'object') return null
  const page = scope as { speechSynthesis?: unknown; SpeechSynthesisUtterance?: unknown }
  if (!page.speechSynthesis || typeof page.SpeechSynthesisUtterance !== 'function') return null
  return {
    synth: page.speechSynthesis as SpeechSynthesis,
    Utterance: page.SpeechSynthesisUtterance as typeof SpeechSynthesisUtterance,
  }
}
