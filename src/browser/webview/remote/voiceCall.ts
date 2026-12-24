/**
 * A hands-free voice conversation on a remote client page (F-24): the
 * browser's speech recognition listens for the whole call, a pause in speech
 * or a spoken send command sends what was said, and the reply is read aloud
 * sentence by sentence through the browser's speech synthesis. The person's
 * voice comes first: talking over a reading lowers or pauses it, and what
 * they say then is sent in its place. The model that answers is the
 * session's own: speech is only the way in and out of an ordinary text turn.
 * The reading is taken out of the sound before it is recognised where the
 * browser can do that; where it cannot, the call does not listen while it reads.
 * Security: the microphone is open while the call is on and not muted. Audio
 * goes from the browser to its own speech service and never through the
 * runtime.
 */
import { MicrophoneRefused, type CallMicrophone } from './callMicrophone'
import { bare, isMisheardReading, isReadingEcho, longerThanAnswer, wordsOverReading } from './readingEcho'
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

// How long after a reading a call that did not listen during it listens again.
const HOLD_TAIL_MS = 500

// How much reading the echo cancellation of a microphone just opened needs to
// hear before it takes readings out: until then the call does not listen to one.
export const ECHO_SETTLE_MS = 5_000

// After this many long phrases of the reading heard back in one call, the
// echo cancellation does not work here: the call stops listening while it reads.
const ECHO_LEAK_LIMIT = 3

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
  /** Whether the browser itself makes the sound of the next reading, not a voice of the system. */
  playedByBrowser?(): boolean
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
  /**
   * The page's own microphone for the recognizer. Null where the browser has
   * none for it: the recognizer opens its own, which hears the reading, so
   * the call does not listen while it reads. Absent: always listens.
   */
  microphone?: CallMicrophone | null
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
  /** Whether the call has stopped listening because it is reading. */
  onHeld?: (held: boolean) => void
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
  /** The microphone closed or changed by itself: listening starts over. */
  microphoneChanged(): void
  /** Another voice reads on: the call stops listening if it would hear that one. */
  readerChanged(): void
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
  // How many of the results seen will not change any more.
  let settled = 0
  // The phrase dropped during a reading, as letters only, until it is finished.
  let dropped = ''
  let countdown: ReturnType<typeof setTimeout> | null = null
  // Whether the recognizer has finished the phrase in `heard`, and the timer
  // that takes an unfinished one for finished once it stays as it is.
  let heardWhole = false
  let quiet: ReturnType<typeof setTimeout> | null = null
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
  // The microphone is being opened.
  let opening = false
  // Not listening because of the reading, and until when after it.
  let holding = false
  let releaseTimer: ReturnType<typeof setTimeout> | null = null
  // How much more reading the echo cancellation has to hear, and the timer
  // that ends it, with its start, while a sentence is read.
  let settleLeft = ECHO_SETTLE_MS
  let settling: { timer: ReturnType<typeof setTimeout>; since: number } | null = null
  // Long phrases of the reading this call has heard back.
  let leaks = 0

  const config = () => options.config()
  const draft = () => joinDictation(kept, heard)

  const show = (next: VoiceCallMode) => {
    if (mode === next) return
    mode = next
    options.onMode(next)
  }

  const showResting = () => show(awaitingReply ? (reading ? 'speaking' : 'thinking') : 'listening')

  const clearQuiet = () => {
    if (quiet !== null) clearTimeout(quiet)
    quiet = null
  }

  const clearCountdown = () => {
    clearQuiet()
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
    clearQuiet()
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

  const clearRelease = () => {
    if (releaseTimer !== null) clearTimeout(releaseTimer)
    releaseTimer = null
  }

  // Whether the call can listen while it reads without hearing the reading.
  const mayListenOver = () => {
    if (options.microphone === undefined) return true
    if (settleLeft > 0 || leaks >= ECHO_LEAK_LIMIT) return false
    return options.microphone?.removesReading(options.speaker.playedByBrowser?.() === true) === true
  }

  // Ends the current recognition; what it heard is kept and still sent.
  const restListening = () => {
    closeMicrophone()
    kept = draft()
    heard = ''
    if (kept.trim() && countdown === null) startCountdown()
  }

  const hold = () => {
    clearRelease()
    if (holding) return
    holding = true
    restListening()
    options.onHeld?.(true)
  }

  const release = () => {
    clearRelease()
    if (!holding) return
    holding = false
    options.onHeld?.(false)
    if (ended) return
    if (kept.trim() && countdown === null) startCountdown()
    listen()
  }

  // The echo cancellation hears a sentence from here until `pauseSettling`.
  const startSettling = () => {
    if (!options.microphone?.isOpen() || settleLeft <= 0 || settling) return
    const timer = setTimeout(() => {
      settling = null
      settleLeft = 0
      if (holding && mayListenOver()) release()
    }, settleLeft)
    settling = { timer, since: Date.now() }
  }

  const pauseSettling = () => {
    if (!settling) return
    clearTimeout(settling.timer)
    settleLeft = Math.max(0, settleLeft - (Date.now() - settling.since))
    settling = null
  }

  const stopReading = () => {
    pauseSettling()
    if (reading) echoUntil = Date.now() + ECHO_TAIL_MS
    readGeneration += 1
    reading = false
    barging = false
    clearRestore()
    queue = []
    options.speaker.cancel()
    options.onSpeaking?.('')
    release()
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
    const unfinished = heard !== '' && !heardWhole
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
    // What the person says next would go on in the phrase just sent.
    if (unfinished) {
      closeMicrophone()
      listen()
    }
    options.send(said, how)
  }

  // What is waiting is sent after a pause, where the settings let a pause
  // send; over a reading only once it is long enough to be meant.
  // `since`: how long the person has been quiet already.
  const startCountdown = (since = 0) => {
    clearCountdown()
    const settings = config()
    const text = draft().trim()
    if (settings.sendMode === 'command' || !text) return
    if (reading && text.length < MIN_BARGE_CHARS) return
    countdown = setTimeout(() => {
      countdown = null
      options.onCountdown?.(null)
      commit('normal')
    }, Math.max(0, settings.pauseMs - since))
    options.onCountdown?.(Date.now() + Math.max(0, settings.pauseMs - since))
  }

  // Enough of the person's own words (`own`) over a reading lower or pause it.
  // It comes back once the person is quiet; a short sound is dropped with it,
  // anything longer still waits to be sent.
  const talkedOver = (own: number) => {
    if (own > falseAlarms * FALSE_ALARM_WORDS) startBarge()
    clearRestore()
    restoreTimer = setTimeout(() => {
      restoreTimer = null
      if (countdown !== null) return
      const waiting = draft().trim()
      if (waiting.length < MIN_BARGE_CHARS) {
        if (barging) falseAlarms = Math.min(falseAlarms + 1, FALSE_ALARM_LIMIT)
        if (waiting) {
          // A phrase still going on stays: more of it makes it long enough.
          dropped = heardWhole ? '' : bare(heard)
          kept = ''
          heard = ''
          from = settled
          options.onHeard?.('')
        }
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

  // Whether a phrase is the reading heard back, with nothing of the person's
  // in it. Just after the reading, a short one is their answer once it is whole.
  const isEcho = (text: string, own: number, final: boolean) => {
    if (!text || own > 0 || !(reading || Date.now() < echoUntil)) return false
    const lastRead = recentlyRead.slice(-ECHO_SENTENCES).join(' ')
    if (!isReadingEcho(text, lastRead) && !(reading && isMisheardReading(text, lastRead))) return false
    if (final && matchVoiceCommand(text, config().phrases)?.before.trim() === '') return false
    return reading || !final || longerThanAnswer(text)
  }

  const openMicrophone = (microphone: CallMicrophone) => {
    if (opening) return
    opening = true
    microphone.open().then(
      () => {
        opening = false
        settleLeft = ECHO_SETTLE_MS
        if (reading) startSettling()
        listen()
      },
      (error: unknown) => {
        opening = false
        if (ended) return
        lastError = error instanceof MicrophoneRefused ? 'not-allowed' : undefined
        fail(dictationFailureOf(lastError) ?? 'failed')
      },
    )
  }

  const listen = () => {
    if (ended || recognizer) return
    if (muted) {
      showResting()
      return
    }
    const microphone = options.microphone
    if (microphone && !microphone.isOpen()) {
      openMicrophone(microphone)
      return
    }
    if (holding) return
    if (reading && !mayListenOver()) {
      hold()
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
    settled = 0
    dropped = ''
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
      // A recognizer also reports results with no words in them after a phrase.
      // They are not counted: what is said next takes their place.
      let count = event.results.length
      while (count > 0 && !event.results[count - 1]?.isFinal && !event.results[count - 1]?.[0]?.transcript.trim()) {
        count -= 1
      }
      seen = count
      const whole = event.results[count - 1]?.isFinal === true
      settled = whole ? count : Math.max(0, count - 1)
      const final = whole && count > from
      const text = spokenText(event.results, from)
      // Dropped during the reading, and finished only after it: still dropped.
      if (!reading && dropped && bare(text) === dropped) {
        if (final) {
          from = count
          dropped = ''
        }
        return
      }
      if (final) dropped = ''
      // Nothing new was said: what counts down keeps doing so.
      const same = text === heard && (countdown !== null || quiet !== null)
      if (same && (!final || heardWhole)) return
      const own =
        reading || Date.now() < echoUntil ? wordsOverReading(text, recentlyRead.join(' ')) : 0
      // An answer already taken for the person's stays theirs while it goes on.
      if (isEcho(text, own, final || (heard !== '' && countdown !== null))) {
        // What was taken for the person's from the start of the phrase goes too.
        if (heard) {
          heard = ''
          clearCountdown()
          options.onHeard?.(draft())
          // Words kept from before it wait to be sent as they did.
          if (kept.trim()) startCountdown()
          else if (restoreTimer === null) endBarge()
        }
        if (!final) {
          if (reading) dropped = bare(text)
          return
        }
        from = count
        if (longerThanAnswer(text)) leaks += 1
        if (reading && !mayListenOver()) hold()
        return
      }
      heard = text
      heardWhole = final
      if (!same) {
        clearCountdown()
        options.onHeard?.(draft())
      }
      // A recognizer can take ten seconds to finish a phrase: one that stays as
      // it is counts as finished before a reading that made way for it goes on.
      if (heard && !final) {
        quiet = setTimeout(() => {
          quiet = null
          if (countdown === null) startCountdown(BARGE_RESTORE_MS)
        }, BARGE_RESTORE_MS)
      }
      if (heard && reading && !same) talkedOver(own)
      if (!final) return
      const command = matchVoiceCommand(draft(), config().phrases)
      if (command) {
        kept = command.before
        heard = ''
        from = count
        act(command.action)
        return
      }
      if (countdown === null || !same) startCountdown()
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
      if (microphone) microphone.start(next)
      else next.start()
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
      if (holding && releaseTimer === null) releaseTimer = setTimeout(release, HOLD_TAIL_MS)
      if (replyDone) {
        awaitingReply = false
        endBarge()
        show('listening')
        listen()
      } else show('thinking')
      return
    }
    clearRelease()
    // Before the sentence counts as being read: what was said until now is no
    // sound over it, however short.
    if (!mayListenOver()) hold()
    reading = true
    recentlyRead = [...recentlyRead.slice(1 - OWN_WORDS_SENTENCES), sentence]
    startSettling()
    const generation = readGeneration
    show('speaking')
    options.onSpeaking?.(sentence)
    void options.speaker
      .speak(sentence)
      .catch(() => undefined)
      .then(() => {
        if (generation !== readGeneration) return
        reading = false
        pauseSettling()
        echoUntil = Date.now() + ECHO_TAIL_MS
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
    options.microphone?.close()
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
        pauseSettling()
        closeMicrophone()
        options.microphone?.close()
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
    microphoneChanged() {
      if (ended || !started || muted) return
      if (options.microphone?.isOpen() === false) pauseSettling()
      if (!holding) restListening()
      listen()
    },
    readerChanged() {
      if (reading && !mayListenOver()) hold()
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
    playedByBrowser: () => pickVoice()?.localService === false,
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
