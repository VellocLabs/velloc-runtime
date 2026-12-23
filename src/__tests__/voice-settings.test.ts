/**
 * Voice settings and voice commands on a remote client page (F-24): the
 * phrases each command answers to per recognition language and the person's
 * own, how a command is found at the end of what was said, what an edit
 * command does to the text, how stored settings are read back, which voices
 * are offered, and dictation acting on commands and counting down a send.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createDictation,
  type SpeechRecognizer,
  type SpeechResultList,
} from '../browser/webview/remote/speechDictation'
import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_SETTINGS_STORAGE_KEY,
  applyVoiceEdit,
  defaultPhrases,
  hasDefaultPhrases,
  matchVoiceCommand,
  normalizeVoiceSettings,
  phrasesFor,
  readVoiceSettings,
  defaultVoiceFor,
  shortVoiceName,
  voicesFor,
  writeVoiceSettings,
} from '../browser/webview/remote/voiceSettings'

describe('voice commands', () => {
  const zh = defaultPhrases('zh-CN')
  const en = defaultPhrases('en-US')

  it('has phrases for every interface language and none for others', () => {
    for (const tag of ['zh-CN', 'en-GB', 'ja-JP', 'ko-KR', 'de-DE', 'es-MX', 'fr-FR']) {
      expect(hasDefaultPhrases(tag)).toBe(true)
      expect(defaultPhrases(tag).send.length).toBeGreaterThan(0)
    }
    expect(hasDefaultPhrases('it-IT')).toBe(false)
    expect(defaultPhrases('it-IT').send).toEqual([])
  })

  it('finds a command at the end, with the text before it', () => {
    expect(matchVoiceCommand('帮我看下这个文件 发送', zh)).toEqual({ action: 'send', before: '帮我看下这个文件' })
    expect(matchVoiceCommand('帮我看下这个文件，发送。', zh)).toEqual({ action: 'send', before: '帮我看下这个文件' })
    expect(matchVoiceCommand('Check the build. Send it!', en)).toEqual({ action: 'send', before: 'Check the build' })
    expect(matchVoiceCommand('发送', zh)).toEqual({ action: 'send', before: '' })
  })

  it('takes the longest phrase that ends what was said', () => {
    expect(matchVoiceCommand('换个方向立刻发送', zh)?.action).toBe('sendNow')
    expect(matchVoiceCommand('那个算了取消发送', zh)?.action).toBe('cancel')
    expect(matchVoiceCommand('try again send now', en)?.action).toBe('sendNow')
  })

  it('needs a word start in a spaced language and nothing in the middle', () => {
    expect(matchVoiceCommand('please resend', en)).toBeNull()
    expect(matchVoiceCommand('发送一下这个', zh)).toBeNull()
    expect(matchVoiceCommand('SEND', en)?.action).toBe('send')
  })

  it('applies an edit command to the text', () => {
    expect(applyVoiceEdit('你好', 'comma', 'zh-CN')).toBe('你好，')
    expect(applyVoiceEdit('Hello', 'question', 'en-US')).toBe('Hello?')
    expect(applyVoiceEdit('Hello ', 'newLine', 'en-US')).toBe('Hello\n')
    expect(applyVoiceEdit('a', 'newParagraph', 'en-US')).toBe('a\n\n')
    expect(applyVoiceEdit('anything', 'clear', 'en-US')).toBe('')
    expect(applyVoiceEdit('第一句。第二句', 'deleteLast', 'zh-CN')).toBe('第一句。')
    expect(applyVoiceEdit('第一句。第二句。', 'deleteLast', 'zh-CN')).toBe('第一句。')
    expect(applyVoiceEdit('only one', 'deleteLast', 'en-US')).toBe('')
  })

  it("uses the person's phrases where set, and none where an action is turned off", () => {
    const settings = normalizeVoiceSettings({ phrases: { zh: { send: ['发吧'], comma: [] } } })
    const phrases = phrasesFor(settings, 'zh-CN')
    expect(phrases.send).toEqual(['发吧'])
    expect(phrases.comma).toEqual([])
    expect(phrases.period).toEqual(zh.period)
    expect(matchVoiceCommand('好了发吧', phrases)?.action).toBe('send')
    expect(matchVoiceCommand('好了发送', phrases)).toBeNull()
    expect(matchVoiceCommand('你好逗号', phrases)).toBeNull()
  })
})

describe('stored voice settings', () => {
  it('reads every field back, putting the default where one is missing or wrong', () => {
    expect(normalizeVoiceSettings(null)).toEqual(DEFAULT_VOICE_SETTINGS)
    // A pause sends after three seconds unless the person sets another time.
    expect(DEFAULT_VOICE_SETTINGS.pauseMs).toBe(3_000)
    const read = normalizeVoiceSettings({
      sendMode: 'command',
      pauseMs: 99_000,
      whileRunning: 'inject',
      dictationSends: true,
      bargeIn: 'nope',
      voice: 'Microsoft Xiaoxiao',
      rate: 1.23,
      phrases: { zh: { send: [' 发吧 ', '发吧', 3] }, 'not a tag': { send: ['x'] } },
    })
    expect(read).toEqual({
      sendMode: 'command',
      pauseMs: 5_000,
      whileRunning: 'inject',
      dictationSends: true,
      bargeIn: 'lower',
      voice: 'Microsoft Xiaoxiao',
      rate: 1.2,
      phrases: { zh: { send: ['发吧'] } },
    })
  })

  it('keeps at most eight phrases per action', () => {
    const phrases = Array.from({ length: 10 }, (_, index) => `phrase ${index + 1}`)
    const read = normalizeVoiceSettings({ phrases: { en: { send: phrases } } })
    expect(read.phrases.en?.send).toEqual(phrases.slice(0, 8))
  })

  it('survives a store that holds garbage or refuses', () => {
    const items = new Map<string, string>()
    const store = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    }
    items.set(VOICE_SETTINGS_STORAGE_KEY, '{not json')
    expect(readVoiceSettings(store)).toEqual(DEFAULT_VOICE_SETTINGS)
    writeVoiceSettings(store, { ...DEFAULT_VOICE_SETTINGS, pauseMs: 4_000 })
    expect(readVoiceSettings(store).pauseMs).toBe(4_000)
    const refusing = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    }
    expect(readVoiceSettings(refusing)).toEqual(DEFAULT_VOICE_SETTINGS)
    expect(() => writeVoiceSettings(refusing, DEFAULT_VOICE_SETTINGS)).not.toThrow()
  })
})

describe('reading voices', () => {
  it("offers the language's voices, online ones first", () => {
    const voices = [
      { voiceURI: 'k', name: 'Kangkang', lang: 'zh-CN', localService: true },
      { voiceURI: 'x', name: 'Xiaoxiao Online (Natural)', lang: 'zh-CN', localService: false },
      { voiceURI: 'd', name: 'David', lang: 'en-US', localService: true },
      { voiceURI: 'h', name: 'Huihui', lang: 'zh_CN', localService: true },
    ]
    expect(voicesFor(voices, 'zh-TW')).toEqual([
      { uri: 'x', name: 'Xiaoxiao Online (Natural)', online: true },
      { uri: 'h', name: 'Huihui', online: false },
      { uri: 'k', name: 'Kangkang', online: false },
    ])
  })

  const voice = (voiceURI: string, lang: string, localService: boolean) => ({ voiceURI, name: voiceURI, lang, localService })
  const huihui = voice('huihui', 'zh_CN', true)
  const liaoning = voice('xiaobei', 'zh-CN-liaoning', false)
  const xiaoxiao = voice('xiaoxiao', 'zh-CN', false)
  const hanhan = voice('hanhan', 'zh-TW', true)
  const yunjhe = voice('yunjhe', 'zh-TW', false)
  const hiugaai = voice('hiugaai', 'zh-HK', false)

  it('reads by default in an online voice of the region, then a system one, then another region', () => {
    const all = [hiugaai, huihui, liaoning, hanhan, yunjhe, xiaoxiao]
    expect(defaultVoiceFor(all, 'zh-CN')).toBe(xiaoxiao)
    expect(defaultVoiceFor(all, 'zh-TW')).toBe(yunjhe)
    expect(defaultVoiceFor(all, 'zh-HK')).toBe(hiugaai)
    expect(defaultVoiceFor([yunjhe, huihui], 'zh-CN')).toBe(huihui)
    expect(defaultVoiceFor([hanhan, yunjhe], 'zh-CN')).toBe(yunjhe)
    expect(defaultVoiceFor(all, 'en-US')).toBeNull()
  })

  it('offers Cantonese after Mandarin and never reads in it by default, and the reverse', () => {
    const yue = voice('yue', 'yue-CN', false)
    const all = [hiugaai, yue, yunjhe, xiaoxiao, huihui]
    expect(voicesFor(all, 'zh-CN').map(v => v.uri)).toEqual(['xiaoxiao', 'yunjhe', 'huihui', 'hiugaai', 'yue'])
    expect(voicesFor(all, 'zh-HK').map(v => v.uri)).toEqual(['hiugaai', 'yue', 'xiaoxiao', 'yunjhe', 'huihui'])
    expect(defaultVoiceFor([hiugaai, yue], 'zh-CN')).toBeNull()
    expect(defaultVoiceFor([xiaoxiao], 'zh-HK')).toBeNull()
  })

  it('shortens the names Edge and Windows give voices, and leaves others', () => {
    expect(shortVoiceName('Microsoft 晓晓 Online (Natural) - Chinese (Mandarin, Simplified)')).toBe('晓晓')
    expect(shortVoiceName('Microsoft Ava Multilingual Online (Natural) - English (United States)')).toBe('Ava Multilingual')
    expect(shortVoiceName('Microsoft Huihui - Chinese (Simplified, PRC)')).toBe('Huihui')
    expect(shortVoiceName('Google 普通话（中国大陆）')).toBe('Google 普通话（中国大陆）')
    expect(shortVoiceName('Microsoft - x')).toBe('Microsoft - x')
  })
})

describe('dictation with commands', () => {
  function results(...entries: Array<[string, boolean]>): SpeechResultList {
    return entries.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))
  }

  function rig(autoSendMs: number | null = null) {
    let text = ''
    let recognizer: SpeechRecognizer | null = null
    const sends: string[] = []
    const countdowns: Array<number | null> = []
    const dictation = createDictation({
      create: () => {
        recognizer = {
          lang: '',
          continuous: false,
          interimResults: false,
          onresult: null,
          onerror: null,
          onend: null,
          start() {},
          stop() {},
          abort() {},
        }
        return recognizer
      },
      language: 'zh-CN',
      readText: () => text,
      writeText: next => {
        text = next
      },
      onStatus: () => {},
      onFailure: () => {},
      phrases: () => defaultPhrases('zh-CN'),
      autoSendMs: () => autoSendMs,
      onSend: how => sends.push(how),
      onCountdown: endsAt => countdowns.push(endsAt),
    })
    dictation.start()
    const say = (...entries: Array<[string, boolean]>) =>
      recognizer!.onresult?.({ resultIndex: 0, results: results(...entries) })
    return { dictation, say, sends, countdowns, text: () => text }
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('writes a mark said as a command instead of its words', () => {
    const { say, text } = rig()
    say(['你好逗号', false])
    expect(text()).toBe('你好逗号')
    say(['你好逗号', true])
    expect(text()).toBe('你好，')
    say(['你好逗号', true], ['再见句号', true])
    expect(text()).toBe('你好，再见。')
  })

  it('asks for a send on a send command, without its words', () => {
    const { say, sends, text } = rig()
    say(['看下测试立刻发送', true])
    expect(text()).toBe('看下测试')
    expect(sends).toEqual(['now'])
  })

  it('counts down and sends after a pause only where the settings say so', () => {
    const off = rig()
    off.say(['写一点', true])
    vi.advanceTimersByTime(10_000)
    expect(off.sends).toEqual([])
    expect(off.countdowns).toEqual([])

    const on = rig(2_000)
    on.say(['写一点', true])
    expect(on.countdowns.at(-1)).toBe(Date.now() + 2_000)
    vi.advanceTimersByTime(1_999)
    on.say(['写一点', true], ['再写', false])
    expect(on.countdowns.at(-1)).toBeNull()
    vi.advanceTimersByTime(5_000)
    expect(on.sends).toEqual([])
    on.say(['写一点', true], ['再写', true])
    vi.advanceTimersByTime(2_000)
    expect(on.sends).toEqual(['normal'])
  })

  it('counts down after a mark said as a command', () => {
    const { say, sends, text } = rig(2_000)
    say(['看下测试问号', true])
    expect(text()).toBe('看下测试？')
    vi.advanceTimersByTime(2_000)
    expect(sends).toEqual(['normal'])
  })

  it('writes the call-only commands as ordinary words', () => {
    const { say, text, sends } = rig()
    say(['停止朗读', true])
    expect(text()).toBe('停止朗读')
    say(['停止朗读', true], ['结束通话', true])
    expect(text()).toBe('停止朗读结束通话')
    expect(sends).toEqual([])
  })

  it('stops a countdown when asked', () => {
    const { dictation, say, sends } = rig(2_000)
    say(['写一点', true])
    dictation.cancelSend()
    vi.advanceTimersByTime(5_000)
    expect(sends).toEqual([])
  })
})
