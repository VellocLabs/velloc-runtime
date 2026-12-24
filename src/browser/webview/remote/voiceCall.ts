/**
 * A hands-free voice conversation on a remote client page (F-24): the
 * browser's speech recognition listens for the whole call, a pause in speech
 * or a spoken send command sends what was said, and the reply is read aloud
 * sentence by sentence through the browser's speech synthesis. The person's
 * voice comes first: talking over a reading lowers or pauses it, and what
 * they say then is sent in its place. The model that answers is the
 * session's own: speech is only the way in and out of an ordinary text turn.
 * Security: the microphone is open while the call is on and not muted; what
 * it hears of the reading itself is recognised as an echo and dropped. Audio
 * goes from the browser to its own speech service and never through the
 * runtime.
 */
import {
  dictationFailureOf,
  joinDictation,
  spokenText,
  type DictationFailure,
  type SpeechRecognizer,
} from './speechDictation'
import {
  applyVoiceEdit,
  defaultVoiceFor,
  isVoiceEdit,
  matchVoiceCommand,
  type VoiceAction,
  type VoiceBargeIn,
  type VoicePhrases,
  type VoiceSendMode,
  voiceOffered,
} from './voiceSettings'

/** How long a pause in speech lasts before what was said is sent, unless set. */
export const VOICE_CALL_PAUSE_MS = 3_000

// A recognition the browser ends this many times in a row without opening
// the microphone, or with an error, is not going to work: the call ends.
const MAX_SILENT_RESTARTS = 3

// A reply this long with no sentence end in it is read up to its last comma.
const LONG_CLAUSE = 120

// Speech over a reading shorter than this is not sent by a pause ("mm", "ok"):
// it is dropped, and the reading goes on as before.
const MIN_BARGE_CHARS = 4

// How long after the last words heard over a reading it goes back to normal
// when nothing is being sent.
export const BARGE_RESTORE_MS = 1_500

// Each time in one reply that a reading made way and nothing came of it, it
// takes this many more words of the person's to make way again, up to the
// limit: a noise or a misheard echo does not keep breaking the reading up.
const FALSE_ALARM_WORDS = 3
const FALSE_ALARM_LIMIT = 2

// How long after a reading ends what is heard may still be its echo.
const ECHO_TAIL_MS = 1_500

// The share of what was heard found in what was being read that makes it an echo.
const ECHO_OVERLAP = 0.6

// How many words in a row that are not the reading's, inside its echo, are
// the person's: fewer may be the echo misheard. A character counts as a word
// in a script written without spaces.
const OWN_WORDS_RUN = 2
const OWN_CHARACTERS_RUN = 3
// A word this long inside one of the reading's is the reading's: the
// recognizer splits joined names (`voiceCall` is heard as "voice call").
const PART_WORD = 3

// How many of the sentences read last an echo is compared with, and how many
// the person's words in it are: one phrase can hold the echo of many.
const ECHO_SENTENCES = 3
const OWN_WORDS_SENTENCES = 12

// How long a sent message waits in Thinking, with no run started and no reply
// text, before the call clears the awaited reply and listens again.
export const VOICE_CALL_THINKING_TIMEOUT_MS = 10_000

/** What a call is doing, for the call panel. */
export type VoiceCallMode = 'connecting' | 'listening' | 'thinking' | 'speaking'

/** How a message goes out: the normal send, or stopping the running reply first. */
export type VoiceSendHow = 'normal' | 'now'

/** Reads text aloud. `speak` resolves when the text has been read or was cancelled. */
export type Speaker = {
  speak(text: string): Promise<void>
  cancel(): void
  /** Lowers (true) or restores (false) the volume of what is being read. */
  setDucked?(ducked: boolean): void
  pause?(): void
  resume?(): void
  /** The chosen voice or speed changed: what is being read goes on in it. */
  refresh?(): void
}

/** The settings a call reads each time it needs one, so a change applies at once. */
export type VoiceCallConfig = {
  sendMode: VoiceSendMode
  pauseMs: number
  bargeIn: VoiceBargeIn
  phrases: VoicePhrases
}

export type VoiceCallOptions = {
  /** A new recognizer; may throw where the browser refuses one. */
  create: () => SpeechRecognizer
  language: string
  speaker: Speaker
  config: () => VoiceCallConfig
  /** Sends what was said as the person's message. */
  send: (text: string, how: VoiceSendHow) => void
  onMode: (mode: VoiceCallMode) => void
  /** What is waiting to be sent (interim included), or '' once it was sent or dropped. */
  onHeard?: (text: string) => void
  /** The sentence being read now, or '' between sentences. */
  onSpeaking?: (text: string) => void
  /** When a pause will send (a `Date.now()` time), or null when nothing is counting down. */
  onCountdown?: (endsAt: number | null) => void
  /** `error` is the recognizer's last error name, when it gave one. */
  onFailure: (failure: DictationFailure, error?: string) => void
  /** The call ended, by `end()`, a command or a failure. */
  onEnd: () => void
}

export type VoiceCall = {
  /** Starts listening; a no-op once started. */
  start(): void
  /** Ends the call: the microphone closes and any reading stops. */
  end(): void
  /** Stops reading the current reply; the rest of that reply is not read. */
  interrupt(): void
  /** Drops what is waiting to be sent and its countdown. */
  cancelSend(): void
  /** Closes (true) or reopens (false) the microphone while the call goes on. */
  setMuted(muted: boolean): void
  /**
   * The reply to the last sent message so far: the whole text each time, and
   * `done` once the turn has finished. Ignored unless a sent message is
   * waiting for its reply.
   */
  reply(text: string, done: boolean): void
  /** The session started a turn for the last sent message: the thinking wait no longer times out. */
  runStarted(): void
  mode(): VoiceCallMode
  active(): boolean
}

// Sentence ends: CJK full stops and marks, and Latin ones followed by space.
// A line-start list number (1.) or an abbreviation (e.g., i.e.) does not end one.
const SENTENCE_END = /[。！？；!?;]+["'”’」』)）]*|(?<!^[ \t]*\d+)(?<!\be\.g)(?<!\bi\.e)[.:]+["'”’)]*(?=\s)|\n+/gim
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

// Letters and digits only, lower case: what echo matching compares.
function bare(text: string): string {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

/**
 * Whether `heard` is the reading coming back through the microphone: most of
 * its letter pairs are in what was being read.
 */
export function isReadingEcho(heard: string, read: string): boolean {
  const said = bare(heard)
  const source = bare(read)
  if (!said || !source) return false
  if (said.length === 1) return source.includes(said)
  let found = 0
  for (let i = 0; i + 1 < said.length; i += 1) {
    if (source.includes(said.slice(i, i + 2))) found += 1
  }
  return found / (said.length - 1) >= ECHO_OVERLAP
}

// A character of a script written without spaces, or a whole word of any other.
const HEARD_UNIT =
  /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]|[^\P{L}\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]+|\p{N}+/gu
const UNSPACED_UNIT = /^[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]$/

/**
 * How many of the words in `heard` are the person's own, said over the
 * reading `read` and recognised together with its echo: those in runs of
 * words the reading does not have. 0 when it is all echo.
 */
export function wordsOverReading(heard: string, read: string): number {
  const units = heard.toLocaleLowerCase().match(HEARD_UNIT) ?? []
  const source = read.toLocaleLowerCase().match(HEARD_UNIT) ?? []
  const words = new Set<string>(source)
  const isRead = (word: string) =>
    words.has(word) || (word.length >= PART_WORD && source.some(other => other.includes(word)))
  const pairs = new Set(source.slice(1).map((unit, i) => `${source[i]} ${unit}`))
  const paired = (i: number) => i >= 0 && i + 1 < units.length && pairs.has(`${units[i]} ${units[i + 1]}`)
  let own = 0
  let run = 0
  let characters = 0
  const closeRun = () => {
    if (run >= (characters === run ? OWN_CHARACTERS_RUN : OWN_WORDS_RUN)) own += run
    run = 0
    characters = 0
  }
  units.forEach((unit, i) => {
    const unspaced = UNSPACED_UNIT.test(unit)
    // One character is in too many words to tell: a neighbour must match too.
    if (unspaced ? paired(i - 1) || paired(i) : isRead(unit)) {
      closeRun()
      return
    }
    run += 1
    if (unspaced) characters += 1
  })
  closeRun()
  return own
}

/**
 * Whether `heard` is the reading `read` misheard: a phrase in a script written
 * without spaces with no word of the person's, and longer than one of theirs.
 */
function isMisheardReading(heard: string, read: string): boolean {
  const units = heard.match(HEARD_UNIT) ?? []
  return (
    units.length > OWN_CHARACTERS_RUN &&
    units.every(unit => UNSPACED_UNIT.test(unit)) &&
    wordsOverReading(heard, read) === 0
  )
}

export function createVoiceCall(options: VoiceCallOptions): VoiceCall {
  let started = false
  let ended = false
  let muted = false
  let mode: VoiceCallMode = 'connecting'
  let recognizer: SpeechRecognizer | null = null
  // What is waiting to be sent: `kept` from earlier recognitions and
  // commands, `heard` from the current recognition's results since `from`.
  let kept = ''
  let heard = ''
  let from = 0
  let seen = 0
  let countdown: ReturnType<typeof setTimeout> | null = null
  let restoreTimer: ReturnType<typeof setTimeout> | null = null
  let thinkingWait: ReturnType<typeof setTimeout> | null = null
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
  // The sentences read lately, and until when an echo of them may still arrive.
  let recentlyRead: string[] = []
  let echoUntil = 0
  // The reading is lowered or paused because the person is talking over it.
  let barging = false
  // How often a reading of this reply made way for nothing.
  let falseAlarms = 0
  // The person's own words in the newest result of a phrase heard with the echo.
  let ownWords = 0
  // As many of them as the reading has already made way for in vain.
  let ownPassed = 0

  const config = () => options.config()
  const draft = () => joinDictation(kept, heard)

  const show = (next: VoiceCallMode) => {
    if (mode === next) return
    mode = next
    options.onMode(next)
  }

  const showResting = () => show(awaitingReply ? (reading ? 'speaking' : 'thinking') : 'listening')

  const clearCountdown = () => {
    if (countdown === null) return
    clearTimeout(countdown)
    countdown = null
    options.onCountdown?.(null)
  }

  const clearRestore = () => {
    if (restoreTimer !== null) clearTimeout(restoreTimer)
    restoreTimer = null
  }

  const clearThinkingWait = () => {
    if (thinkingWait !== null) clearTimeout(thinkingWait)
    thinkingWait = null
  }

  const endBarge = () => {
    clearRestore()
    if (!barging) return
    barging = false
    options.speaker.setDucked?.(false)
    options.speaker.resume?.()
  }

  const startBarge = () => {
    if (barging || !reading) return
    const how = config().bargeIn
    if (how === 'off') return
    barging = true
    if (how === 'lower') options.speaker.setDucked?.(true)
    else options.speaker.pause?.()
  }

  const closeMicrophone = () => {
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

  let lastError: string | undefined
  const fail = (failure: DictationFailure) => {
    options.onFailure(failure, lastError)
    end()
  }

  const stopReading = () => {
    readGeneration += 1
    reading = false
    barging = false
    clearRestore()
    queue = []
    options.speaker.cancel()
    options.onSpeaking?.('')
  }

  // Drops what is waiting to be sent; results already in are not read again.
  const drop = () => {
    clearCountdown()
    kept = ''
    heard = ''
    from = seen
    options.onHeard?.('')
  }

  const commit = (how: VoiceSendHow) => {
    clearCountdown()
    const said = draft().trim()
    drop()
    if (!said || ended) {
      endBarge()
      return
    }
    // A reply still being waited for or read is the old one: it stops for good.
    if (awaitingReply || reading) stopReading()
    recentlyRead = []
    falseAlarms = 0
    awaitingReply = true
    consumed = 0
    replyDone = false
    show('thinking')
    clearThinkingWait()
    thinkingWait = setTimeout(() => {
      thinkingWait = null
      if (ended || !awaitingReply || reading) return
      awaitingReply = false
      consumed = 0
      replyDone = false
      queue = []
      show('listening')
      listen()
    }, VOICE_CALL_THINKING_TIMEOUT_MS)
    options.send(said, how)
  }

  // What is waiting is sent after a pause, where the settings let a pause
  // send; over a reading only once it is long enough to be meant.
  const startCountdown = () => {
    clearCountdown()
    const settings = config()
    const text = draft().trim()
    if (settings.sendMode === 'command' || !text) return
    if (reading && text.length < MIN_BARGE_CHARS) return
    countdown = setTimeout(() => {
      countdown = null
      options.onCountdown?.(null)
      commit('normal')
    }, settings.pauseMs)
    options.onCountdown?.(Date.now() + settings.pauseMs)
  }

  // Enough of the person's own words (`own`) over a reading lower or pause it.
  // It comes back once the person is quiet; a short sound is dropped with it,
  // anything longer still waits to be sent.
  const talkedOver = (own: number) => {
    if (own - ownPassed > falseAlarms * FALSE_ALARM_WORDS) startBarge()
    clearRestore()
    restoreTimer = setTimeout(() => {
      restoreTimer = null
      if (countdown !== null) return
      const waiting = draft().trim()
      if (waiting.length < MIN_BARGE_CHARS) {
        if (barging) {
          falseAlarms = Math.min(falseAlarms + 1, FALSE_ALARM_LIMIT)
          ownPassed = ownWords
        }
        if (waiting) drop()
      }
      endBarge()
    }, BARGE_RESTORE_MS)
  }

  const act = (action: VoiceAction) => {
    if (isVoiceEdit(action)) {
      kept = applyVoiceEdit(kept, action, options.language)
      options.onHeard?.(kept)
      startCountdown()
      return
    }
    if (action === 'send' || action === 'sendNow') {
      commit(action === 'sendNow' ? 'now' : 'normal')
      return
    }
    if (action === 'cancel') {
      drop()
      endBarge()
      return
    }
    if (action === 'stopReading') {
      options.onHeard?.(draft())
      if (awaitingReply) {
        awaitingReply = false
        clearThinkingWait()
        stopReading()
        show('listening')
      }
      return
    }
    end()
  }

  const echoing = () => reading || Date.now() < echoUntil

  const listen = () => {
    if (ended || recognizer) return
    if (muted) {
      showResting()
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
    from = 0
    seen = 0
    ownWords = 0
    ownPassed = 0
    let opened = false
    // An error other than silence: a recognition that ends with one counts
    // toward giving up even though the microphone opened.
    let broke = false
    next.onaudiostart = () => {
      if (recognizer !== next) return
      opened = true
      showResting()
    }
    next.onresult = event => {
      if (recognizer !== next) return
      opened = true
      silentRestarts = 0
      broke = false
      lastError = undefined
      showResting()
      const count = event.results.length
      seen = count
      const last = event.results[count - 1]
      const final = last?.isFinal === true
      const text = spokenText(event.results, from)
      const own = echoing() ? wordsOverReading(text, recentlyRead.join(' ')) : 0
      const moreOwn = own > ownWords
      ownWords = final ? 0 : own
      ownPassed = Math.min(ownPassed, own)
      const lastRead = recentlyRead.slice(-ECHO_SENTENCES).join(' ')
      if (
        echoing() &&
        text &&
        (isReadingEcho(text, lastRead) ||
          (isMisheardReading(text, lastRead) && !matchVoiceCommand(text, config().phrases)))
      ) {
        // The person may be heard in the same phrase: the reading makes way
        // for each new word of theirs, but the mixed phrase is not sent.
        if (reading && moreOwn) talkedOver(own)
        if (final) {
          from = count
          ownPassed = 0
        }
        return
      }
      heard = text
      clearCountdown()
      options.onHeard?.(draft())
      if (heard && reading) talkedOver(own)
      if (final) ownPassed = 0
      if (!final) return
      const command = matchVoiceCommand(draft(), config().phrases)
      if (command) {
        kept = command.before
        heard = ''
        from = count
        act(command.action)
        return
      }
      startCountdown()
    }
    next.onerror = event => {
      if (recognizer !== next) return
      const failure = dictationFailureOf(event?.error)
      if (failure) lastError = event?.error
      if (failure === 'denied') fail(failure)
      else if (failure) broke = true
    }
    // The browser ends a recognition by itself (a long silence, a network
    // hiccup): what was heard is kept and listening starts over.
    next.onend = () => {
      if (recognizer !== next) return
      recognizer = null
      kept = draft()
      heard = ''
      silentRestarts = opened && !broke ? 0 : silentRestarts + 1
      if (silentRestarts >= MAX_SILENT_RESTARTS) {
        fail('failed')
        return
      }
      if (kept.trim() && countdown === null) startCountdown()
      listen()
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
        echoUntil = Date.now() + ECHO_TAIL_MS
        endBarge()
        show('listening')
        listen()
      } else show('thinking')
      return
    }
    reading = true
    recentlyRead = [...recentlyRead.slice(1 - OWN_WORDS_SENTENCES), sentence]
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

  function end() {
    if (ended) return
    ended = true
    awaitingReply = false
    clearThinkingWait()
    clearCountdown()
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
      clearThinkingWait()
      echoUntil = Date.now() + ECHO_TAIL_MS
      stopReading()
      show('listening')
      listen()
    },
    cancelSend() {
      if (ended) return
      drop()
      endBarge()
    },
    setMuted(next) {
      if (muted === next) return
      muted = next
      if (ended) return
      if (muted) {
        closeMicrophone()
        kept = draft()
        heard = ''
      } else listen()
    },
    reply(text, done) {
      if (ended || !awaitingReply) return
      if (text.trim() !== '' || done) clearThinkingWait()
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
    runStarted() {
      clearThinkingWait()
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

// The volume a reading drops to while the person talks over it.
const DUCKED_VOLUME = 0.1
// How long system voices read after an online one failed twice, before it is tried again.
const ONLINE_RETRY_MS = 15_000
// A word this far into its reading is not read again when the reading starts over.
const WORD_READ_MS = 150
// How long the first reading waits for a browser that has not listed its voices yet.
const VOICES_WAIT_MS = 1_000
// Characters read in a second at speed 1, a little under what voices do.
const UNSPACED_PER_SECOND = 4
const SPACED_PER_SECOND = 12

/**
 * About where in `text` a voice is after reading for `ms` from `from`, at a
 * word's start: for voices that do not report the words they reach.
 */
function readingPosition(text: string, from: number, ms: number, rate: number): number {
  const unspaced = /[\u3040-\u30ff\u3400-\u9fff]/.test(text)
  const read = Math.floor((ms / 1000) * rate * (unspaced ? UNSPACED_PER_SECOND : SPACED_PER_SECOND))
  const at = Math.min(text.length - 1, from + read)
  return Math.max(from, unspaced ? at : text.lastIndexOf(' ', at) + 1)
}

/** The reading voice and speed a speaker uses, read for each sentence. */
export type SpeakerVoice = { voice: string | null; rate: number }

/**
 * A speaker over the browser's speech synthesis: the voice `prefs` names
 * where the browser has it, else `language`'s default. Lowering the volume of a
 * sentence being read reads the rest of it anew, after the word being said, at
 * the lower volume: the browser fixes an utterance's volume when it starts. What an online voice fails to read twice is read in a system
 * voice. `onVoice` hears the voice of each reading as it starts.
 */
export function createBrowserSpeaker(
  synth: SpeechSynthesis,
  Utterance: typeof SpeechSynthesisUtterance,
  language: string,
  prefs: () => SpeakerVoice = () => ({ voice: null, rate: 1 }),
  onVoice?: (uri: string | null) => void,
): Speaker {
  const pickVoice = () => {
    const all = synth.getVoices()
    const system = Date.now() < systemUntil ? all.filter(voice => voice.localService) : []
    const voices = defaultVoiceFor(system, language) ? system : all
    const chosen = prefs().voice
    // The chosen voice reads only text of its own language.
    return (
      (chosen
        ? voices.find(voice => voice.voiceURI === chosen && voiceOffered(voice, language))
        : undefined) ?? defaultVoiceFor(voices, language)
    )
  }
  // The sentence being read, how far into it the reading has got, and its end.
  let job: { text: string; at: number; retried: boolean; resolve: () => void } | null = null
  // The utterance being spoken, held so the browser keeps delivering its end.
  let current: SpeechSynthesisUtterance | null = null
  let ducked = false
  let paused = false
  // The speed of the utterance being spoken.
  let rate = 1
  let waitedForVoices = false
  // Until when only system voices read, after an online one failed.
  let systemUntil = 0
  // When the utterance being spoken became audible, while it has reported no word.
  let unreportedSince: number | null = null
  let pausedAt = 0
  // The word last reported: where it ends, and when its reading began.
  let word: { end: number; since: number } | null = null

  // Moves the sentence on past the word being read, or by the time read where
  // the voice reports no words.
  const estimateProgress = (playing: NonNullable<typeof job>) => {
    const until = paused ? pausedAt : Date.now()
    if (word && until - word.since >= WORD_READ_MS) playing.at = Math.max(playing.at, word.end)
    word = null
    if (unreportedSince === null) return
    playing.at = readingPosition(playing.text, playing.at, Math.max(0, until - unreportedSince), rate)
    unreportedSince = null
  }

  const detach = () => {
    const old = current
    current = null
    if (!old) return
    old.onstart = null
    old.onend = null
    old.onerror = null
    old.onboundary = null
  }

  // Reads the rest of the sentence anew. `cutOff` stops the utterance being
  // spoken; one that failed has ended, and what else the page reads goes first.
  const readOn = (playing: NonNullable<typeof job>, cutOff: boolean) => {
    estimateProgress(playing)
    detach()
    if (cutOff) synth.cancel()
    play(playing)
  }

  const play = (playing: NonNullable<typeof job>) => {
    const start = playing.at
    // Nothing left to say: the sentence had been read to its end.
    if (start > 0 && !/[\p{L}\p{N}]/u.test(playing.text.slice(start))) {
      if (job === playing) job = null
      playing.resolve()
      return
    }
    const utterance = new Utterance(playing.text.slice(start))
    utterance.lang = language
    const voice = pickVoice()
    if (voice) utterance.voice = voice
    rate = prefs().rate
    utterance.rate = rate
    utterance.volume = ducked ? DUCKED_VOLUME : 1
    unreportedSince = null
    word = null
    utterance.onstart = () => {
      if (current !== utterance) return
      unreportedSince = Date.now()
      onVoice?.(voice?.voiceURI ?? null)
    }
    utterance.onboundary = event => {
      if (current !== utterance) return
      unreportedSince = null
      playing.at = start + (event?.charIndex ?? 0)
      word = { end: playing.at + (event?.charLength ?? 0), since: Date.now() }
    }
    const finish = () => {
      if (current !== utterance) return
      current = null
      if (job === playing) job = null
      playing.resolve()
    }
    utterance.onend = finish
    utterance.onerror = event => {
      if (current !== utterance) return
      // Refused until the person presses something in the page: no voice's fault.
      if (event?.error === 'not-allowed') return finish()
      // Cut off by another reading in the page (a sample): goes on after it.
      if (event?.error === 'interrupted' || event?.error === 'canceled') return readOn(playing, false)
      // One failure is often a hiccup: the same voice goes on.
      if (!playing.retried) {
        playing.retried = true
        readOn(playing, false)
        return
      }
      const systemVoices = synth.getVoices().filter(other => other.localService)
      if (voice?.localService !== false || !defaultVoiceFor(systemVoices, language)) return finish()
      systemUntil = Date.now() + ONLINE_RETRY_MS
      readOn(playing, false)
    }
    current = utterance
    synth.speak(utterance)
  }

  return {
    speak(text) {
      return new Promise<void>(resolve => {
        const next = { text, at: 0, retried: false, resolve }
        job = next
        if (synth.getVoices().length > 0 || waitedForVoices) {
          play(next)
          return
        }
        // Without a list the browser would read in a voice of its own.
        waitedForVoices = true
        const begin = () => {
          clearTimeout(timer)
          synth.removeEventListener?.('voiceschanged', begin)
          if (job === next && !current) play(next)
        }
        const timer = setTimeout(begin, VOICES_WAIT_MS)
        synth.addEventListener?.('voiceschanged', begin)
      })
    },
    setDucked(next) {
      if (ducked === next) return
      ducked = next
      if (job && current) readOn(job, true)
    },
    refresh() {
      systemUntil = 0
      if (job) job.retried = false
      if (job && current) readOn(job, true)
    },
    pause() {
      if (paused) return
      paused = true
      pausedAt = Date.now()
      synth.pause()
    },
    resume() {
      if (!paused) return
      paused = false
      // Time paused is not time read.
      if (unreportedSince !== null) unreportedSince += Date.now() - Math.max(pausedAt, unreportedSince)
      if (word) word.since += Date.now() - Math.max(pausedAt, word.since)
      synth.resume()
    },
    cancel() {
      const ending = job
      job = null
      detach()
      ducked = false
      if (paused) {
        paused = false
        synth.resume()
      }
      synth.cancel()
      ending?.resolve()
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
