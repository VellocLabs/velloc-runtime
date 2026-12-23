/**
 * Dictation into the composer on a remote client page (F-24): where it is
 * offered, which language it listens for, how spoken text joins the text in
 * the box, and how one dictation follows the box through typing, sending and
 * stopping.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  DICTATION_LANGUAGES,
  DICTATION_LANGUAGE_STORAGE_KEY,
  DICTATION_WIND_DOWN_MS,
  automaticDictationLanguage,
  chooseDictationLanguage,
  createDictation,
  dictationChoice,
  dictationFailureOf,
  dictationLanguage,
  dictationLanguageName,
  dictationLanguageShortName,
  joinDictation,
  readDictationChoice,
  resolveDictationLanguage,
  speechRecognizerCtor,
  spokenText,
  subscribeDictationChoice,
  writeDictationChoice,
  type DictationChoiceStore,
  type SpeechRecognizer,
  type SpeechResultList,
} from '../browser/webview/remote/speechDictation'

/** A result list: each entry is one result's transcript and whether it is final. */
function results(...entries: Array<[string, boolean]>): SpeechResultList {
  return entries.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))
}

/** A recognizer a test drives by hand. */
class FakeRecognizer implements SpeechRecognizer {
  lang = ''
  continuous = false
  interimResults = false
  onresult: SpeechRecognizer['onresult'] = null
  onerror: SpeechRecognizer['onerror'] = null
  onend: SpeechRecognizer['onend'] = null
  onaudiostart: SpeechRecognizer['onaudiostart'] = null
  onaudioend: SpeechRecognizer['onaudioend'] = null
  started = 0
  stopped = 0
  aborted = 0
  throwOnStart = false
  endOnStart = false

  start() {
    if (this.throwOnStart) throw new Error('already started')
    this.started += 1
    if (this.endOnStart) this.onend?.()
  }
  stop() {
    this.stopped += 1
  }
  abort() {
    this.aborted += 1
  }
  /** The browser reports the result list; `resultIndex` is the first changed one. */
  say(resultIndex: number, ...entries: Array<[string, boolean]>) {
    this.onresult?.({ resultIndex, results: results(...entries) })
  }
  fail(error: string) {
    this.onerror?.({ error })
  }
  end() {
    this.onend?.()
  }
}

function rig(
  initial = '',
  options: { createThrows?: boolean; startThrows?: boolean; startEnds?: boolean } = {},
) {
  let text = initial
  const recognizers: FakeRecognizer[] = []
  const statuses: string[] = []
  const failures: string[] = []
  const activities: string[] = []
  const writeText = vi.fn((next: string) => {
    text = next
  })
  const dictation = createDictation({
    create: () => {
      if (options.createThrows) throw new Error('no recognizer')
      const recognizer = new FakeRecognizer()
      recognizer.throwOnStart = options.startThrows === true
      recognizer.endOnStart = options.startEnds === true
      recognizers.push(recognizer)
      return recognizer
    },
    language: 'en-GB',
    readText: () => text,
    writeText,
    onStatus: status => statuses.push(status),
    onFailure: failure => failures.push(failure),
    onActivity: activity => activities.push(activity),
  })
  return {
    dictation,
    recognizers,
    statuses,
    failures,
    activities,
    writeText,
    text: () => text,
    /** The person (or a send) changes the box. */
    type: (next: string) => {
      text = next
    },
  }
}

describe('where dictation is offered', () => {
  class Standard {}
  class Prefixed {}

  const desktop = { isSecureContext: true, location: { hostname: '127.0.0.1' } }

  it('needs the desktop\'s own page, a secure context and a recognition constructor', () => {
    expect(speechRecognizerCtor({ ...desktop, webkitSpeechRecognition: Prefixed })).toBe(Prefixed)
    expect(speechRecognizerCtor({ ...desktop, SpeechRecognition: Standard, webkitSpeechRecognition: Prefixed })).toBe(Standard)
    // A plain-http LAN page: the browser would refuse the microphone.
    expect(speechRecognizerCtor({ ...desktop, isSecureContext: false, webkitSpeechRecognition: Prefixed })).toBeNull()
    expect(speechRecognizerCtor({ location: desktop.location, webkitSpeechRecognition: Prefixed })).toBeNull()
    expect(speechRecognizerCtor(desktop)).toBeNull()
    expect(speechRecognizerCtor({ ...desktop, webkitSpeechRecognition: 'yes' })).toBeNull()
    expect(speechRecognizerCtor(null)).toBeNull()
    expect(speechRecognizerCtor(undefined)).toBeNull()
  })

  it('is the loopback names only: another device\'s page gets none, secure or not', () => {
    const at = (hostname: unknown) =>
      speechRecognizerCtor({ isSecureContext: true, location: { hostname }, webkitSpeechRecognition: Prefixed })
    expect(at('localhost')).toBe(Prefixed)
    expect(at('LOCALHOST')).toBe(Prefixed)
    expect(at('127.0.0.1')).toBe(Prefixed)
    expect(at('[::1]')).toBe(Prefixed)
    expect(at('desk.example.com')).toBeNull()
    expect(at('192.168.1.20')).toBeNull()
    expect(at('localhost.example.com')).toBeNull()
    expect(at('')).toBeNull()
    expect(at(undefined)).toBeNull()
    expect(speechRecognizerCtor({ isSecureContext: true, webkitSpeechRecognition: Prefixed })).toBeNull()
  })
})

describe('recognition errors', () => {
  it('a refused microphone is denied, silence and a stop are nothing, the rest failed', () => {
    expect(dictationFailureOf('not-allowed')).toBe('denied')
    expect(dictationFailureOf('service-not-allowed')).toBe('denied')
    expect(dictationFailureOf('no-speech')).toBeNull()
    expect(dictationFailureOf('aborted')).toBeNull()
    expect(dictationFailureOf('network')).toBe('failed')
    expect(dictationFailureOf('audio-capture')).toBe('failed')
    expect(dictationFailureOf(undefined)).toBe('failed')
  })
})

describe('one dictation', () => {
  it('starts a continuous recognizer with interim results in the given language, once', () => {
    const { dictation, recognizers, statuses } = rig()
    expect(dictation.listening()).toBe(false)
    dictation.start()
    expect(recognizers).toHaveLength(1)
    const recognizer = recognizers[0]!
    expect(recognizer.lang).toBe('en-GB')
    expect(recognizer.continuous).toBe(true)
    expect(recognizer.interimResults).toBe(true)
    expect(recognizer.started).toBe(1)
    expect(statuses).toEqual(['listening'])
    expect(dictation.listening()).toBe(true)
    dictation.start()
    expect(recognizers).toHaveLength(1)
    expect(recognizer.started).toBe(1)
  })

  it('writes what is said after the text already in the box', () => {
    const { dictation, recognizers, text } = rig('Fix')
    dictation.start()
    recognizers[0]!.say(0, ['the bug', false])
    expect(text()).toBe('Fix the bug')
    recognizers[0]!.say(0, ['the bug', true], [' in the parser', false])
    expect(text()).toBe('Fix the bug in the parser')
  })

  it('replaces an interim result as it firms up, never stacking it', () => {
    const { dictation, recognizers, text } = rig()
    dictation.start()
    recognizers[0]!.say(0, ['hel', false])
    expect(text()).toBe('hel')
    recognizers[0]!.say(0, ['hello', false])
    expect(text()).toBe('hello')
    recognizers[0]!.say(0, ['hello world', true])
    expect(text()).toBe('hello world')
  })

  it('writes nothing when a result leaves the text as it is', () => {
    const { dictation, recognizers, writeText } = rig('Fix')
    dictation.start()
    recognizers[0]!.say(0, ['', false])
    expect(writeText).not.toHaveBeenCalled()
    recognizers[0]!.say(0, ['it', false])
    recognizers[0]!.say(0, ['it', false])
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith('Fix it')
  })

  it('keeps text typed before the first result', () => {
    const { dictation, recognizers, text, type } = rig()
    dictation.start()
    type('Hi')
    recognizers[0]!.say(0, ['there', false])
    expect(text()).toBe('Hi there')
  })

  it('keeps what the person typed while listening, and adds only later speech to it', () => {
    const { dictation, recognizers, text, type } = rig()
    dictation.start()
    recognizers[0]!.say(0, ['one', true])
    expect(text()).toBe('one')
    type('one!')
    recognizers[0]!.say(1, ['one', true], ['two', false])
    expect(text()).toBe('one! two')
    recognizers[0]!.say(1, ['one', true], ['two three', true])
    expect(text()).toBe('one! two three')
  })

  it('does not write a phrase twice when the box is edited while the phrase is still being revised', () => {
    const { dictation, recognizers, text, type } = rig('hi')
    dictation.start()
    recognizers[0]!.say(0, ['hello wor', false])
    expect(text()).toBe('hi hello wor')
    type('hi hello wor!')
    // The phrase on screen stays as the person left it.
    recognizers[0]!.say(0, ['hello world', false])
    expect(text()).toBe('hi hello wor!')
    recognizers[0]!.say(0, ['hello world', true])
    expect(text()).toBe('hi hello wor!')
    // A phrase begun after the edit is added.
    recognizers[0]!.say(1, ['hello world', true], ['next', false])
    expect(text()).toBe('hi hello wor! next')
  })

  it('ends when the box it wrote into is found empty: it was sent or cleared', () => {
    const { dictation, recognizers, statuses, text, type, writeText } = rig()
    dictation.start()
    recognizers[0]!.say(0, ['first message', true])
    type('')
    writeText.mockClear()
    recognizers[0]!.say(1, ['first message', true], [' second', false])
    expect(text()).toBe('')
    expect(writeText).not.toHaveBeenCalled()
    expect(recognizers[0]!.aborted).toBe(1)
    expect(statuses).toEqual(['listening', 'idle'])
    expect(dictation.listening()).toBe(false)
  })

  it('goes on in a box emptied before it wrote anything, and after a phrase it took back itself', () => {
    const typed = rig('draft')
    typed.dictation.start()
    typed.type('')
    typed.recognizers[0]!.say(0, ['hello', false])
    expect(typed.text()).toBe('hello')
    expect(typed.dictation.listening()).toBe(true)

    const tookBack = rig()
    tookBack.dictation.start()
    tookBack.recognizers[0]!.say(0, ['hm', false])
    tookBack.recognizers[0]!.say(0, ['', false])
    expect(tookBack.text()).toBe('')
    tookBack.recognizers[0]!.say(0, ['hello', false])
    expect(tookBack.text()).toBe('hello')
    expect(tookBack.dictation.listening()).toBe(true)
  })

  it('stop() lets the recognizer finish: late results still land, then it is idle', () => {
    const { dictation, recognizers, statuses, text } = rig()
    dictation.start()
    recognizers[0]!.say(0, ['almost', false])
    dictation.stop()
    expect(recognizers[0]!.stopped).toBe(1)
    expect(dictation.listening()).toBe(true)
    recognizers[0]!.say(0, ['almost done', true])
    expect(text()).toBe('almost done')
    recognizers[0]!.end()
    expect(statuses).toEqual(['listening', 'idle'])
    expect(dictation.listening()).toBe(false)
    // Nothing is listening: stop and dispose are no-ops.
    dictation.stop()
    dictation.dispose()
    expect(recognizers[0]!.stopped).toBe(1)
    expect(recognizers[0]!.aborted).toBe(0)
  })

  it('windDown() lets the recognizer finish, and goes on only once it has ended', () => {
    const { dictation, recognizers, statuses, text } = rig()
    const then = vi.fn(() => expect(dictation.listening()).toBe(false))
    dictation.start()
    recognizers[0]!.say(0, ['last phr', false])
    dictation.windDown(then)
    expect(recognizers[0]!.stopped).toBe(1)
    expect(recognizers[0]!.aborted).toBe(0)
    expect(then).not.toHaveBeenCalled()
    recognizers[0]!.say(0, ['last phrase', true])
    expect(text()).toBe('last phrase')
    recognizers[0]!.end()
    expect(then).toHaveBeenCalledTimes(1)
    expect(statuses).toEqual(['listening', 'idle'])
  })

  it('windDown() of one already asked to stop waits for that end without asking again', () => {
    const { dictation, recognizers } = rig()
    const then = vi.fn()
    dictation.start()
    dictation.stop()
    dictation.windDown(then)
    expect(recognizers[0]!.stopped).toBe(1)
    expect(then).not.toHaveBeenCalled()
    recognizers[0]!.end()
    expect(then).toHaveBeenCalledTimes(1)
  })

  it('windDown() ends a recognizer that never reports its end, after its bound', () => {
    vi.useFakeTimers()
    try {
      const { dictation, recognizers, text } = rig()
      const then = vi.fn()
      dictation.start()
      dictation.windDown(then)
      vi.advanceTimersByTime(DICTATION_WIND_DOWN_MS - 1)
      expect(then).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(recognizers[0]!.aborted).toBe(1)
      expect(then).toHaveBeenCalledTimes(1)
      expect(dictation.listening()).toBe(false)
      // Its late words no longer land, and its end calls nothing again.
      recognizers[0]!.say(0, ['late', true])
      recognizers[0]!.end()
      expect(text()).toBe('')
      expect(then).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('windDown() goes on at once where nothing listens, and dispose() during it goes on at once too', () => {
    const { dictation, recognizers } = rig()
    const idle = vi.fn()
    dictation.windDown(idle)
    expect(idle).toHaveBeenCalledTimes(1)
    const then = vi.fn()
    dictation.start()
    dictation.windDown(then)
    dictation.dispose()
    expect(recognizers[0]!.aborted).toBe(1)
    expect(then).toHaveBeenCalledTimes(1)
    recognizers[0]!.end()
    expect(then).toHaveBeenCalledTimes(1)
  })

  it('dispose() ends it at once: the recognizer is aborted and nothing more is written', () => {
    const { dictation, recognizers, statuses, text, writeText } = rig('keep')
    dictation.start()
    const recognizer = recognizers[0]!
    dictation.dispose()
    expect(recognizer.aborted).toBe(1)
    expect(statuses).toEqual(['listening', 'idle'])
    expect(dictation.listening()).toBe(false)
    recognizer.say(0, ['late words', true])
    recognizer.end()
    expect(text()).toBe('keep')
    expect(writeText).not.toHaveBeenCalled()
    expect(statuses).toEqual(['listening', 'idle'])
  })

  it('a new start after the end is a new recognizer that adds to the box as it is then', () => {
    const { dictation, recognizers, text } = rig()
    dictation.start()
    recognizers[0]!.say(0, ['one', true])
    recognizers[0]!.end()
    dictation.start()
    expect(recognizers).toHaveLength(2)
    // The first recognizer no longer writes.
    recognizers[0]!.say(0, ['stale', true])
    expect(text()).toBe('one')
    recognizers[1]!.say(0, ['two', true])
    expect(text()).toBe('one two')
  })

  it('reports a refused microphone and other errors, and stays quiet on silence', () => {
    const { dictation, recognizers, failures } = rig()
    dictation.start()
    recognizers[0]!.fail('no-speech')
    expect(failures).toEqual([])
    recognizers[0]!.fail('not-allowed')
    recognizers[0]!.fail('network')
    expect(failures).toEqual(['denied', 'failed'])
  })

  it('fails without listening when the browser gives no recognizer or refuses to start it', () => {
    const none = rig('', { createThrows: true })
    none.dictation.start()
    expect(none.failures).toEqual(['failed'])
    expect(none.statuses).toEqual([])
    expect(none.dictation.listening()).toBe(false)

    const refused = rig('', { startThrows: true })
    refused.dictation.start()
    expect(refused.failures).toEqual(['failed'])
    expect(refused.statuses).toEqual(['idle'])
    expect(refused.dictation.listening()).toBe(false)
    // The dead recognizer is released: a result it reports writes nothing.
    refused.recognizers[0]!.say(0, ['ghost', true])
    expect(refused.text()).toBe('')
  })

  it('never reports listening for a recognizer that ended while starting', () => {
    const ended = rig('', { startEnds: true })
    ended.dictation.start()
    expect(ended.statuses).toEqual(['idle'])
    expect(ended.dictation.listening()).toBe(false)
  })
})

describe('what a listening dictation is doing', () => {
  it('is opening until the microphone is open, then follows the phrases', () => {
    const { dictation, recognizers, activities } = rig()
    dictation.start()
    const recognizer = recognizers[0]!
    // The browser may be asking for the microphone: nothing is heard yet.
    expect(activities).toEqual(['opening'])
    recognizer.onaudiostart?.()
    expect(activities).toEqual(['opening', 'ready'])
    // A phrase in progress is speech; firmed up, the microphone is at rest.
    recognizer.say(0, ['fix', false])
    recognizer.say(0, ['fix the', false])
    expect(activities).toEqual(['opening', 'ready', 'speech'])
    recognizer.say(0, ['fix the parser', true])
    expect(activities).toEqual(['opening', 'ready', 'speech', 'ready'])
    recognizer.say(1, ['fix the parser', true], [' now', false])
    expect(activities).toEqual(['opening', 'ready', 'speech', 'ready', 'speech'])
    // The microphone opens once: a repeated audio event does not undo speech.
    recognizer.onaudiostart?.()
    expect(activities[activities.length - 1]).toBe('speech')
  })

  it('does not call a phrase the recognizer took back speech', () => {
    const { dictation, recognizers, activities, text } = rig()
    dictation.start()
    recognizers[0]!.onaudiostart?.()
    recognizers[0]!.say(0, ['hm', false])
    recognizers[0]!.say(0, ['', false])
    expect(text()).toBe('')
    expect(activities).toEqual(['opening', 'ready', 'speech', 'ready'])
    recognizers[0]!.say(0, ['  ', false])
    expect(activities).toEqual(['opening', 'ready', 'speech', 'ready'])
  })

  it('takes a result as the microphone being open where no audio event said so', () => {
    const { dictation, recognizers, activities } = rig()
    dictation.start()
    recognizers[0]!.say(0, ['fix', false])
    expect(activities).toEqual(['opening', 'speech'])
    recognizers[0]!.say(0, ['fix', true])
    expect(activities).toEqual(['opening', 'speech', 'ready'])
  })

  it('is closing once asked to stop, whatever still arrives, and says nothing after the end', () => {
    const { dictation, recognizers, activities, text } = rig()
    dictation.start()
    const recognizer = recognizers[0]!
    recognizer.onaudiostart?.()
    recognizer.say(0, ['almost', false])
    dictation.stop()
    expect(activities).toEqual(['opening', 'ready', 'speech', 'closing'])
    // Words in flight still land; the button does not light up again.
    recognizer.say(0, ['almost done', false])
    recognizer.onaudiostart?.()
    recognizer.say(0, ['almost done', true])
    expect(text()).toBe('almost done')
    expect(activities).toEqual(['opening', 'ready', 'speech', 'closing'])
    recognizer.end()
    // The ended recognizer's events reach nothing.
    expect(recognizer.onaudiostart).toBeNull()
    expect(recognizer.onaudioend).toBeNull()
    expect(activities).toEqual(['opening', 'ready', 'speech', 'closing'])
  })

  it('is closing when the browser closes the microphone itself, before the end', () => {
    const { dictation, recognizers, activities, statuses, text } = rig()
    dictation.start()
    const recognizer = recognizers[0]!
    recognizer.onaudiostart?.()
    recognizer.say(0, ['one more', false])
    recognizer.onaudioend?.()
    expect(activities).toEqual(['opening', 'ready', 'speech', 'closing'])
    // The result still owed lands without lighting the button.
    recognizer.say(0, ['one more thing', true])
    expect(text()).toBe('one more thing')
    expect(activities).toEqual(['opening', 'ready', 'speech', 'closing'])
    expect(statuses).toEqual(['listening'])
    recognizer.end()
    expect(statuses).toEqual(['listening', 'idle'])
  })

  it('starts each dictation at opening, also after one that was mid-phrase', () => {
    const { dictation, recognizers, activities } = rig()
    dictation.start()
    recognizers[0]!.onaudiostart?.()
    recognizers[0]!.say(0, ['half a', false])
    dictation.dispose()
    dictation.start()
    expect(activities).toEqual(['opening', 'ready', 'speech', 'opening'])
    recognizers[1]!.onaudiostart?.()
    expect(activities[activities.length - 1]).toBe('ready')
  })

  it('is continuing while it listens, until it is asked to stop or the browser closes the microphone', () => {
    const asked = rig()
    expect(asked.dictation.continuing()).toBe(false)
    asked.dictation.start()
    expect(asked.dictation.continuing()).toBe(true)
    asked.recognizers[0]!.onaudiostart?.()
    expect(asked.dictation.continuing()).toBe(true)
    asked.dictation.stop()
    expect(asked.dictation.listening()).toBe(true)
    expect(asked.dictation.continuing()).toBe(false)

    const closed = rig()
    closed.dictation.start()
    closed.recognizers[0]!.onaudioend?.()
    expect(closed.dictation.listening()).toBe(true)
    expect(closed.dictation.continuing()).toBe(false)
    closed.recognizers[0]!.onend?.()
    expect(closed.dictation.continuing()).toBe(false)
    // A new start is a new dictation to carry on.
    closed.dictation.start()
    expect(closed.dictation.continuing()).toBe(true)
  })

  it('needs no listener for the activity', () => {
    const recognizer = new FakeRecognizer()
    const dictation = createDictation({
      create: () => recognizer,
      language: 'en-US',
      readText: () => '',
      writeText: () => {},
      onStatus: () => {},
      onFailure: () => {},
    })
    dictation.start()
    recognizer.onaudiostart?.()
    recognizer.say(0, ['hello', false])
    recognizer.onaudioend?.()
    dictation.stop()
    expect(dictation.listening()).toBe(true)
  })
})

describe('the language the person chooses', () => {
  /** A page store over a plain map; `broken` makes every call throw. */
  function store(initial: Record<string, string> = {}, broken = false): DictationChoiceStore & { kept: Map<string, string> } {
    const kept = new Map(Object.entries(initial))
    const guard = () => {
      if (broken) throw new Error('storage refused')
    }
    return {
      kept,
      getItem: key => (guard(), kept.get(key) ?? null),
      setItem: (key, value) => (guard(), void kept.set(key, value)),
      removeItem: key => (guard(), void kept.delete(key)),
    }
  }

  it('offers well-formed, distinct tags, each with a name', () => {
    const tags = DICTATION_LANGUAGES.map(language => language.tag)
    expect(new Set(tags).size).toBe(tags.length)
    for (const { tag, name } of DICTATION_LANGUAGES) {
      expect(tag, tag).toMatch(/^[a-z]{2}-[A-Z]{2}$/)
      expect(name.trim(), tag).not.toBe('')
    }
    // The seven interface languages can each be chosen.
    for (const tag of ['en-US', 'zh-CN', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR']) {
      expect(tags, tag).toContain(tag)
    }
  })

  it('reads a kept choice, and automatic from nothing, an unknown value or a store that throws', () => {
    expect(readDictationChoice(store({ [DICTATION_LANGUAGE_STORAGE_KEY]: 'ja-JP' }))).toBe('ja-JP')
    expect(readDictationChoice(store())).toBeNull()
    expect(readDictationChoice(store({ [DICTATION_LANGUAGE_STORAGE_KEY]: 'xx-XX' }))).toBeNull()
    expect(readDictationChoice(store({ [DICTATION_LANGUAGE_STORAGE_KEY]: '' }))).toBeNull()
    expect(readDictationChoice(store({ [DICTATION_LANGUAGE_STORAGE_KEY]: 'ja-JP' }, true))).toBeNull()
    expect(readDictationChoice(null)).toBeNull()
  })

  it('keeps a choice on the list, and clears it for automatic or a tag that is not offered', () => {
    const page = store()
    writeDictationChoice(page, 'zh-CN')
    expect(page.kept.get(DICTATION_LANGUAGE_STORAGE_KEY)).toBe('zh-CN')
    writeDictationChoice(page, null)
    expect(page.kept.has(DICTATION_LANGUAGE_STORAGE_KEY)).toBe(false)
    writeDictationChoice(page, 'de-DE')
    writeDictationChoice(page, 'xx-XX')
    expect(page.kept.has(DICTATION_LANGUAGE_STORAGE_KEY)).toBe(false)
    // A store that refuses, or none at all, is not an error.
    expect(() => writeDictationChoice(store({}, true), 'zh-CN')).not.toThrow()
    expect(() => writeDictationChoice(null, 'zh-CN')).not.toThrow()
  })

  it('the interface language is recognised in the browser\'s regional form, else its default region', () => {
    expect(dictationLanguage('en', ['en-GB', 'en'])).toBe('en-GB')
    expect(dictationLanguage('en', ['fr-FR', 'en-au'])).toBe('en-AU')
    expect(dictationLanguage('zh', ['zh-Hant-TW'])).toBe('zh-TW')
    expect(dictationLanguage('es', ['es-419'])).toBe('es-419')
    // No region listed for it: the default one.
    expect(dictationLanguage('zh', ['zh', 'en-US'])).toBe('zh-CN')
    expect(dictationLanguage('ja', [])).toBe('ja-JP')
    expect(dictationLanguage('en', ['english', 'en_GB', ''])).toBe('en-US')
  })

  it('reads a Chinese script without a region as its region, and nothing past the region as one', () => {
    expect(dictationLanguage('zh', ['zh-Hant', 'zh-CN'])).toBe('zh-TW')
    expect(dictationLanguage('zh', ['zh-Hans'])).toBe('zh-CN')
    expect(dictationLanguage('zh', ['zh-Hant-HK'])).toBe('zh-HK')
    // A three-letter extension of the language stands before the script and the region.
    expect(dictationLanguage('zh', ['zh-cmn-Hans-CN'])).toBe('zh-CN')
    expect(dictationLanguage('zh', ['zh-yue-HK'])).toBe('zh-HK')
    expect(dictationLanguage('zh', ['zh-cmn-Hant'])).toBe('zh-TW')
    // The keys of an extension and private-use subtags are not countries.
    expect(dictationLanguage('ja', ['ja-u-ca-japanese'])).toBe('ja-JP')
    expect(dictationLanguage('en', ['en-u-hc-h23'])).toBe('en-US')
    expect(dictationLanguage('de', ['de-x-at'])).toBe('de-DE')
    expect(dictationLanguage('en', ['en-GB-u-hc-h23'])).toBe('en-GB')
    expect(automaticDictationLanguage('en', ['sl-rozaj-biske'])).toBe('sl')
  })

  it('automatic follows the interface language where the browser\'s first language is one the interface comes in', () => {
    // The interface was set to another language than the browser's: it wins.
    expect(automaticDictationLanguage('zh', ['en-US', 'zh-CN'])).toBe('zh-CN')
    expect(automaticDictationLanguage('en', ['zh-CN', 'en-GB'])).toBe('en-GB')
    expect(automaticDictationLanguage('en', ['zh-CN'])).toBe('en-US')
    expect(automaticDictationLanguage('fr', ['fr'])).toBe('fr-FR')
    expect(automaticDictationLanguage('zh', ['zh-Hant-TW'])).toBe('zh-TW')
    // An interface in another language than English was set, not fallen back to.
    expect(automaticDictationLanguage('zh', ['nl-NL'])).toBe('zh-CN')
    expect(automaticDictationLanguage('ja', ['pt-BR', 'ja'])).toBe('ja-JP')
  })

  it('automatic is the browser\'s first language where an English interface stands in for it', () => {
    expect(automaticDictationLanguage('en', ['pt-PT', 'en-US'])).toBe('pt-PT')
    expect(automaticDictationLanguage('en', ['nl-NL'])).toBe('nl-NL')
    expect(automaticDictationLanguage('en', ['sr-Latn-RS'])).toBe('sr-RS')
    // No region given: the offered language's, or the bare language where none is offered.
    expect(automaticDictationLanguage('en', ['pt', 'en'])).toBe('pt-BR')
    expect(automaticDictationLanguage('en', ['it'])).toBe('it-IT')
    expect(automaticDictationLanguage('en', ['nl'])).toBe('nl')
  })

  it('automatic is the interface language where the browser reports no usable language', () => {
    expect(automaticDictationLanguage('ja', [])).toBe('ja-JP')
    expect(automaticDictationLanguage('zh', [''])).toBe('zh-CN')
    expect(automaticDictationLanguage('en', ['not a tag', 'en-GB'])).toBe('en-GB')
    expect(automaticDictationLanguage('de', ['*'])).toBe('de-DE')
  })

  it('recognises the chosen language when it is on the list, else the automatic one', () => {
    expect(resolveDictationLanguage('ja-JP', 'en', ['en-US'])).toBe('ja-JP')
    expect(resolveDictationLanguage(null, 'en', ['pt-PT'])).toBe('pt-PT')
    expect(resolveDictationLanguage('xx-XX', 'zh', ['en-US'])).toBe('zh-CN')
    expect(resolveDictationLanguage(null, 'ko', [])).toBe('ko-KR')
  })

  it('names a language in its own words: the list\'s name, else the browser\'s, else the tag', () => {
    expect(dictationLanguageName('ja-JP')).toBe('日本語')
    expect(dictationLanguageName('JA-jp')).toBe('日本語')
    expect(dictationLanguageName('en-CA')).toMatch(/English/)
    expect(dictationLanguageName('en-CA')).toMatch(/Canad/)
    expect(dictationLanguageName('not a tag')).toBe('not a tag')
    expect(dictationLanguageShortName('zh-CN')).toBe('中文（简体）')
    expect(dictationLanguageShortName('ja-JP')).toBe('日本語')
    expect(dictationLanguageShortName('not a tag')).toBe('not a tag')
  })
})

describe('the choice of one page', () => {
  it('is automatic with nothing chosen, and the chosen language for everything that listens for it', () => {
    const first = vi.fn()
    const second = vi.fn()
    const offFirst = subscribeDictationChoice(first)
    const offSecond = subscribeDictationChoice(second)
    try {
      expect(dictationChoice()).toBeNull()
      chooseDictationLanguage('ko-KR')
      expect(dictationChoice()).toBe('ko-KR')
      expect(first).toHaveBeenCalledTimes(1)
      expect(second).toHaveBeenCalledTimes(1)
      // The same choice again is no change.
      chooseDictationLanguage('ko-KR')
      expect(first).toHaveBeenCalledTimes(1)
      // A tag that is not offered is automatic.
      chooseDictationLanguage('xx-XX')
      expect(dictationChoice()).toBeNull()
      expect(first).toHaveBeenCalledTimes(2)
      offSecond()
      chooseDictationLanguage('de-DE')
      expect(first).toHaveBeenCalledTimes(3)
      expect(second).toHaveBeenCalledTimes(2)
    } finally {
      chooseDictationLanguage(null)
      offFirst()
      offSecond()
    }
  })
})
