/**
 * The hands-free voice conversation on a remote client page (F-24): a pause
 * or a send command sends what was said, the reply is read sentence by
 * sentence while the microphone stays open, talking over the reading lowers
 * it and is sent in its place, the reading's own echo is dropped, edit
 * commands change what waits to be sent; interrupting, muting, ending and the
 * browser's own ends of a recognition.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MicrophoneRefused, type CallMicrophone } from '../browser/webview/remote/callMicrophone'
import { isReadingEcho, longerThanAnswer, wordsOverReading } from '../browser/webview/remote/readingEcho'
import type { SpeechRecognizer, SpeechResultList } from '../browser/webview/remote/speechDictation'
import {
  BARGE_RESTORE_MS,
  ECHO_SETTLE_MS,
  VOICE_CALL_PAUSE_MS,
  VOICE_CALL_THINKING_TIMEOUT_MS,
  createBrowserSpeaker,
  createVoiceCall,
  lastUserMessageId,
  readableReply,
  replyText,
  speakable,
  takeSentences,
  type Speaker,
  type VoiceCallConfig,
  type VoiceCallMode,
  type VoiceSendHow,
} from '../browser/webview/remote/voiceCall'
import { defaultPhrases } from '../browser/webview/remote/voiceSettings'

function results(...entries: Array<[string, boolean]>): SpeechResultList {
  return entries.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))
}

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
  aborted = 0
  start() {
    this.started += 1
  }
  stop() {}
  abort() {
    this.aborted += 1
  }
  /** Every result of this recognition so far, as the browser reports them. */
  hear(...entries: Array<[string, boolean]>) {
    this.onresult?.({ resultIndex: 0, results: results(...entries) })
  }
}

/** A speaker whose sentences a test finishes by hand. */
class FakeSpeaker implements Speaker {
  said: string[] = []
  cancelled = 0
  ducked = false
  paused = false
  byBrowser = false
  private pending: Array<() => void> = []
  speak(text: string) {
    this.said.push(text)
    return new Promise<void>(resolve => this.pending.push(resolve))
  }
  cancel() {
    this.cancelled += 1
    this.ducked = false
    this.paused = false
    for (const finish of this.pending.splice(0)) finish()
  }
  setDucked(ducked: boolean) {
    this.ducked = ducked
  }
  pause() {
    this.paused = true
  }
  resume() {
    this.paused = false
  }
  playedByBrowser() {
    return this.byBrowser
  }
  async finishOne() {
    this.pending.shift()?.()
    await flush()
  }
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

/** A microphone that takes the reading out of what it hears, or not. */
class FakeMicrophone implements CallMicrophone {
  opened = 0
  closed = 0
  refuse = false
  private isUp = false
  removes: boolean | 'browser'
  constructor(removes: boolean | 'browser') {
    this.removes = removes
  }
  async open() {
    this.opened += 1
    if (this.refuse) throw new MicrophoneRefused()
    this.isUp = true
  }
  isOpen() {
    return this.isUp
  }
  start(recognizer: SpeechRecognizer) {
    recognizer.start()
  }
  removesReading(playedByBrowser: boolean) {
    return this.removes === 'browser' ? playedByBrowser : this.removes
  }
  close() {
    this.closed += 1
    this.isUp = false
  }
  lose() {
    this.isUp = false
  }
}

function setup(change: Partial<VoiceCallConfig> = {}, microphone?: CallMicrophone | null) {
  const recognizers: FakeRecognizer[] = []
  const speaker = new FakeSpeaker()
  const sent: Array<[string, VoiceSendHow]> = []
  const modes: VoiceCallMode[] = []
  const failures: string[] = []
  const heard: string[] = []
  const held: boolean[] = []
  const countdowns: Array<number | null> = []
  const onEnd = vi.fn()
  const config: VoiceCallConfig = {
    sendMode: 'pause',
    pauseMs: VOICE_CALL_PAUSE_MS,
    bargeIn: 'lower',
    phrases: defaultPhrases('zh-CN'),
    ...change,
  }
  const call = createVoiceCall({
    create: () => {
      const next = new FakeRecognizer()
      recognizers.push(next)
      return next
    },
    microphone,
    language: 'zh-CN',
    speaker,
    config: () => config,
    send: (text, how) => sent.push([text, how]),
    onMode: mode => modes.push(mode),
    onHeard: text => heard.push(text),
    onHeld: next => held.push(next),
    onCountdown: endsAt => countdowns.push(endsAt),
    onFailure: failure => failures.push(failure),
    onEnd,
  })
  const current = () => recognizers[recognizers.length - 1]!
  return { call, recognizers, speaker, sent, modes, failures, heard, held, countdowns, onEnd, current }
}

describe('reply text to read', () => {
  it('cuts whole sentences and keeps the unfinished one', () => {
    expect(takeSentences('好的。我来看看！还在写', false)).toEqual({
      sentences: ['好的。', '我来看看！'],
      used: 8,
    })
    expect(takeSentences('Done. Next step', false).sentences).toEqual(['Done.'])
    expect(takeSentences('version 3.5 is out', false).sentences).toEqual([])
  })

  it('reads what is left once the reply is complete', () => {
    expect(takeSentences('第一句。最后一句', true)).toEqual({
      sentences: ['第一句。', '最后一句'],
      used: 8,
    })
  })

  it('keeps a list number and an abbreviation with their sentence', () => {
    expect(takeSentences('1. Run tests', true).sentences).toEqual(['1. Run tests'])
    expect(speakable('1. Run tests')).toBe('Run tests')
    expect(takeSentences('Try it, e.g. with npm. Then stop', false).sentences).toEqual([
      'Try it, e.g. with npm.',
    ])
  })

  it('cuts a long run with no sentence end at its last comma', () => {
    const long = `${'字'.repeat(70)}，${'字'.repeat(70)}`
    const taken = takeSentences(long, false)
    expect(taken.sentences).toEqual([`${'字'.repeat(70)}，`])
    expect(taken.used).toBe(71)
  })

  it('leaves code blocks out, and stops at one still open', () => {
    expect(readableReply('看这里：\n```ts\nconst a = 1\n```\n完成。')).toBe('看这里：\n\n完成。')
    expect(readableReply('看这里：\n```ts\nconst a')).toBe('看这里：\n')
  })

  it('says markdown as plain words', () => {
    expect(speakable('## 标题')).toBe('标题')
    expect(speakable('- 改了 **两个** 文件 `a.ts`')).toBe('改了 两个 文件 a.ts')
    expect(speakable('见 [文档](https://x.dev/a) 和 https://x.dev/b')).toBe('见 文档 和')
  })
})

describe('the reply in the thread', () => {
  const user = (id: string) => ({ id, role: 'user', content: [{ type: 'text', text: 'q' }] })
  const reply = (id: string, text: string) => ({
    id,
    role: 'assistant',
    content: [{ type: 'tool-call' }, { type: 'text', text }],
  })

  it('is nothing until the sent message is in the thread', () => {
    const before = [user('u1'), reply('a1', 'old.')]
    expect(lastUserMessageId(before)).toBe('u1')
    expect(replyText(before, 'u1')).toBeNull()
  })

  it('joins the text of every assistant message after the sent one', () => {
    const now = [user('u1'), reply('a1', 'old.'), user('u2'), reply('a2', '先看看。'), reply('a3', '改好了。')]
    expect(replyText(now, 'u1')).toBe('先看看。\n\n改好了。')
    expect(replyText([user('u1'), user('u2')], 'u1')).toBe('')
  })
})

describe('the echo of a reading', () => {
  it('is what was being read, heard back in part', () => {
    expect(isReadingEcho('我来看看测试', '好的，我来看看测试。')).toBe(true)
    expect(isReadingEcho('all tests pass', 'All tests pass. Nothing else.')).toBe(true)
  })

  it('is not something else said over it', () => {
    expect(isReadingEcho('等一下换个问题', '好的，我来看看测试。')).toBe(false)
    expect(isReadingEcho('wait, stop', 'All tests pass.')).toBe(false)
  })
})

describe('words said over a reading', () => {
  it('are found inside its echo', () => {
    expect(wordsOverReading('好的我来看看测试等一下', '好的，我来看看测试。')).toBe(3)
    expect(wordsOverReading('all tests pass hold on', 'All tests pass. Nothing else.')).toBe(2)
  })

  it('are none in the echo alone, a misheard word included', () => {
    expect(wordsOverReading('好的我来看看测试', '好的，我来看看测试。')).toBe(0)
    expect(wordsOverReading('好的我来砍看测试', '好的，我来看看测试。')).toBe(0)
    expect(wordsOverReading('all test pass', 'All tests pass.')).toBe(0)
    expect(wordsOverReading('我改了 voice call 的测试', '我改了 voiceCall 的测试')).toBe(0)
  })
})

describe('an answer in the words of a question', () => {
  it('is short', () => {
    expect(longerThanAnswer('the blue button')).toBe(false)
    expect(longerThanAnswer('I looked at the file')).toBe(true)
    expect(longerThanAnswer('用红色的按钮')).toBe(false)
    expect(longerThanAnswer('我已经检查了配置文件')).toBe(true)
  })
})

describe('a voice call', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends what was said after a pause and keeps listening', () => {
    const { call, current, recognizers, sent, modes, countdowns } = setup()
    call.start()
    const mic = current()
    expect(mic.lang).toBe('zh-CN')
    expect(mic.continuous).toBe(true)
    mic.onaudiostart?.()
    mic.hear(['帮我看一下', false])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 1)
    expect(sent).toEqual([])
    mic.hear(['帮我看一下测试', true])
    expect(countdowns.at(-1)).toBe(Date.now() + VOICE_CALL_PAUSE_MS)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 1)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent).toEqual([['帮我看一下测试', 'normal']])
    expect(countdowns.at(-1)).toBeNull()
    expect(mic.aborted).toBe(0)
    expect(recognizers).toHaveLength(1)
    expect(modes).toEqual(['connecting', 'listening', 'thinking'])
  })

  it('stops the countdown while the person goes on talking', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['第一段', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 1)
    current().hear(['第一段', true], ['还有', false])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 1)
    expect(sent).toEqual([])
    current().hear(['第一段', true], ['还有第二段', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toEqual([['第一段还有第二段', 'normal']])
  })

  it('sends a phrase the recognizer does not finish, and hears the next one', () => {
    const { call, current, recognizers, sent } = setup()
    call.start()
    current().hear(['帮我看一下', false])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 1)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent).toEqual([['帮我看一下', 'normal']])
    expect(recognizers).toHaveLength(2)
    current().hear(['再跑一遍测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['再跑一遍测试', 'normal'])
  })

  it('goes on counting down when the phrase is finished late, and obeys a command in it', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['帮我看一下', false])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 500)
    current().hear(['帮我看一下', true])
    vi.advanceTimersByTime(500)
    expect(sent).toEqual([['帮我看一下', 'normal']])
    current().hear(['帮我看一下', true], ['再看日志发送', false])
    vi.advanceTimersByTime(BARGE_RESTORE_MS + 100)
    current().hear(['帮我看一下', true], ['再看日志发送', true])
    expect(sent.at(-1)).toEqual(['再看日志', 'normal'])
  })

  it('does not read on over a phrase the recognizer has not finished', () => {
    const { call, current, speaker, sent } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句很长很长。', false)
    current().hear(['跑测试', true], ['先换个问题', false])
    expect(speaker.ducked).toBe(true)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 1)
    expect(speaker.ducked).toBe(true)
    vi.advanceTimersByTime(1)
    expect(sent.at(-1)).toEqual(['先换个问题', 'normal'])
  })

  it('does not send what it dropped during a reading when that is finished after it', async () => {
    for (const words of ['嗯嗯', '我来看看测试']) {
      const { call, current, speaker, sent, heard } = setup()
      call.start()
      current().hear(['跑测试', true])
      vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
      call.reply('好的，我来看看测试结果。', true)
      current().hear(['跑测试', true], [words, false])
      vi.advanceTimersByTime(BARGE_RESTORE_MS)
      await speaker.finishOne()
      vi.advanceTimersByTime(BARGE_RESTORE_MS * 2)
      current().hear(['跑测试', true], [`${words}。`, true])
      vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
      expect(sent).toHaveLength(1)
      expect(heard.at(-1)).toBe('')
      // Said anew, the same words are the person's.
      current().hear(['跑测试', true], [`${words}。`, true], [words, true])
      vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
      expect(sent.at(-1)).toEqual([words, 'normal'])
    }
  })

  it('hears a word after the reading that it dropped, finished, during it', async () => {
    const { call, current, speaker, sent } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句很长很长。', true)
    current().hear(['跑测试', true], ['好的', true])
    vi.advanceTimersByTime(BARGE_RESTORE_MS)
    await speaker.finishOne()
    vi.advanceTimersByTime(BARGE_RESTORE_MS)
    current().hear(['跑测试', true], ['好的', true], ['好的', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['好的', 'normal'])
  })

  it('hears what is said in the place of a result with no words', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['帮我看一下', true], ['', false])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toEqual([['帮我看一下', 'normal']])
    current().hear(['帮我看一下', true], ['再跑一遍测试', false])
    current().hear(['帮我看一下', true], ['再跑一遍测试', true], ['', false])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['再跑一遍测试', 'normal'])
  })

  it('goes on counting down when the recognizer reports a result with no words', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['帮我看一下', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 100)
    current().hear(['帮我看一下', true], ['', false])
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([['帮我看一下', 'normal']])
  })

  it('sends at once on a send command, without the command', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['帮我看下测试，发送。', true])
    expect(sent).toEqual([['帮我看下测试', 'normal']])
  })

  it('sends now on its command', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['换个方向立刻发送', true])
    expect(sent).toEqual([['换个方向', 'now']])
  })

  it('waits for a send command where a pause does not send', () => {
    const { call, current, sent, countdowns } = setup({ sendMode: 'command' })
    call.start()
    current().hear(['先说一半', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS * 5)
    expect(sent).toEqual([])
    expect(countdowns).toEqual([])
    current().onend?.()
    current().hear(['再说一半发送', true])
    expect(sent).toEqual([['先说一半再说一半', 'normal']])
  })

  it('writes marks and edits said as commands', () => {
    const { call, current, sent, heard } = setup()
    call.start()
    current().hear(['第一句句号', true])
    expect(heard.at(-1)).toBe('第一句。')
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 1)
    current().hear(['第一句句号', true], ['第二句', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toEqual([['第一句。第二句', 'normal']])
  })

  it('sends after a pause that follows a mark said as a command', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['帮我看下测试问号', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toEqual([['帮我看下测试？', 'normal']])
  })

  it('drops what was waiting on cancel', () => {
    const { call, current, sent, heard } = setup()
    call.start()
    current().hear(['不要这个了取消', true])
    expect(heard.at(-1)).toBe('')
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS * 2)
    expect(sent).toEqual([])
  })

  it('drops what was waiting when the countdown is cancelled', () => {
    const { call, current, sent, countdowns } = setup()
    call.start()
    current().hear(['算了', true])
    call.cancelSend()
    expect(countdowns.at(-1)).toBeNull()
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS * 2)
    expect(sent).toEqual([])
  })

  it('ends on its command', () => {
    const { call, current, onEnd } = setup()
    call.start()
    current().hear(['好了结束通话', true])
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(call.active()).toBe(false)
  })

  it('reads the reply sentence by sentence with the microphone open', async () => {
    const { call, current, recognizers, speaker, modes } = setup()
    call.start()
    current().hear(['你好', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('好的。我来', false)
    expect(speaker.said).toEqual(['好的。'])
    expect(call.mode()).toBe('speaking')
    call.reply('好的。我来看看。', false)
    await speaker.finishOne()
    expect(speaker.said).toEqual(['好的。', '我来看看。'])
    call.reply('好的。我来看看。完成', true)
    await speaker.finishOne()
    expect(speaker.said.at(-1)).toBe('完成')
    await speaker.finishOne()
    expect(recognizers).toHaveLength(1)
    expect(current().aborted).toBe(0)
    expect(call.mode()).toBe('listening')
    expect(modes).toContain('speaking')
  })

  it('listens again when a send starts no run and yields no text within ten seconds', () => {
    const { call, current, recognizers, speaker, modes } = setup()
    call.start()
    current().hear(['大家好', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(call.mode()).toBe('thinking')
    vi.advanceTimersByTime(VOICE_CALL_THINKING_TIMEOUT_MS - 1)
    expect(call.mode()).toBe('thinking')
    vi.advanceTimersByTime(1)
    expect(call.mode()).toBe('listening')
    expect(modes.at(-1)).toBe('listening')
    expect(recognizers).toHaveLength(1)
    expect(current().aborted).toBe(0)
    call.reply('迟到的回复。', true)
    expect(speaker.said).toEqual([])
  })

  it('keeps waiting in Thinking once a run starts or reply text arrives', () => {
    const { call, current, modes } = setup()
    call.start()
    current().hear(['讲一讲', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    const afterSend = modes.length
    call.runStarted()
    vi.advanceTimersByTime(VOICE_CALL_THINKING_TIMEOUT_MS * 2)
    expect(call.mode()).toBe('thinking')
    expect(modes).toHaveLength(afterSend)

    call.reply('好的。', false)
    vi.advanceTimersByTime(VOICE_CALL_THINKING_TIMEOUT_MS * 2)
    expect(call.mode()).toBe('speaking')
  })

  it('ignores the reply while nothing waits for one', () => {
    const { call, speaker } = setup()
    call.start()
    call.reply('不该读。', true)
    expect(speaker.said).toEqual([])
  })

  it('lowers a reading the person talks over and sends what they said in its place', () => {
    const { call, current, speaker, sent } = setup()
    call.start()
    current().hear(['讲个长的', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句很长很长。第二句。', false)
    expect(call.mode()).toBe('speaking')
    current().hear(['讲个长的', true], ['等一下换个问题', true])
    expect(speaker.ducked).toBe(true)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toEqual([
      ['讲个长的', 'normal'],
      ['等一下换个问题', 'normal'],
    ])
    expect(speaker.cancelled).toBeGreaterThan(0)
    expect(call.mode()).toBe('thinking')
  })

  it('keeps what was said over a reading until a send command where a pause does not send', () => {
    const { call, current, speaker, sent } = setup({ sendMode: 'command' })
    call.start()
    current().hear(['讲个长的发送', true])
    call.reply('第一句很长很长。第二句很长很长。', false)
    current().hear(['讲个长的发送', true], ['换个问题帮我看文档', true])
    vi.advanceTimersByTime(BARGE_RESTORE_MS)
    expect(speaker.ducked).toBe(false)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS * 2)
    current().hear(['讲个长的发送', true], ['换个问题帮我看文档', true], ['发送', true])
    expect(sent).toEqual([
      ['讲个长的', 'normal'],
      ['换个问题帮我看文档', 'normal'],
    ])
  })

  it('pauses a reading the person talks over where the settings say so', () => {
    const { call, current, speaker } = setup({ bargeIn: 'pause' })
    call.start()
    current().hear(['讲吧', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句。', false)
    current().hear(['讲吧', true], ['等一下', false])
    expect(speaker.paused).toBe(true)
    expect(speaker.ducked).toBe(false)
  })

  it('drops a short sound over a reading and leaves the reading alone', () => {
    const { call, current, speaker, sent, heard } = setup()
    call.start()
    current().hear(['讲吧', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句很长很长。', false)
    current().hear(['讲吧', true], ['嗯', true])
    expect(speaker.ducked).toBe(false)
    expect(heard.at(-1)).toBe('嗯')
    vi.advanceTimersByTime(BARGE_RESTORE_MS)
    expect(heard.at(-1)).toBe('')
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS * 2)
    expect(sent).toHaveLength(1)
  })

  it('drops the reading heard back through the microphone', () => {
    const { call, current, speaker, sent, heard } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('好的，我来看看测试。', false)
    const before = heard.length
    current().hear(['跑测试', true], ['我来看看测试', true])
    expect(heard).toHaveLength(before)
    expect(speaker.ducked).toBe(false)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS * 2)
    expect(sent).toHaveLength(1)
  })

  it('sends what the person said in the same phrase as the echo, and shows none of the echo alone', () => {
    const { call, current, speaker, sent, heard } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('好的，我来看看测试结果。', false)
    const before = heard.length
    current().hear(['跑测试', true], ['好的我来看看测试', false])
    expect(speaker.ducked).toBe(false)
    expect(heard).toHaveLength(before)
    current().hear(['跑测试', true], ['好的我来看看测试等一下先停', true])
    expect(speaker.ducked).toBe(true)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['好的我来看看测试等一下先停', 'normal'])
  })

  it('takes back the start of a phrase that turns out to be the echo', () => {
    const { call, current, sent, heard } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('好的，我来看看测试结果。', false)
    current().hear(['跑测试', true], ['嗯好', false])
    expect(heard.at(-1)).toBe('嗯好')
    current().hear(['跑测试', true], ['好的我来看看测试结果', true])
    expect(heard.at(-1)).toBe('')
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS * 2)
    expect(sent).toHaveLength(1)
  })

  it('still sends what was kept from before a phrase that turns out to be the echo', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('好的，我来看看测试结果。', false)
    current().hear(['跑测试', true], ['先换个问题', false])
    current().onend?.()
    current().hear(['嗯好', false])
    current().hear(['好的我来看看测试结果', false])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['先换个问题', 'normal'])
  })

  it('drops the echo that arrives in the gap before the reply’s next sentence', async () => {
    const { call, current, speaker, sent } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('好的，我来看看测试结果。', false)
    await speaker.finishOne()
    expect(call.mode()).toBe('thinking')
    current().hear(['跑测试', true], ['好的我来看看测试结果', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS * 2)
    expect(sent).toHaveLength(1)
  })

  it('takes a short answer in the words of the question just read', async () => {
    const { call, current, speaker, sent } = setup()
    call.start()
    current().hear(['换按钮', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('要蓝色按钮还是红色按钮？', true)
    await speaker.finishOne()
    current().hear(['换按钮', true], ['红色按钮', false])
    current().hear(['换按钮', true], ['红色按钮', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['红色按钮', 'normal'])
  })

  it('keeps such an answer when a result with no words follows it', async () => {
    const { call, current, speaker, sent } = setup()
    call.start()
    current().hear(['换按钮', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('要蓝色按钮还是红色按钮？', true)
    await speaker.finishOne()
    current().hear(['换按钮', true], ['红色按钮', true])
    current().hear(['换按钮', true], ['红色按钮', true], ['', false])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['红色按钮', 'normal'])
  })

  it('obeys a command whose words are being read', () => {
    const { call, current } = setup()
    call.start()
    current().hear(['讲吧', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('想停的时候说停止朗读就行。', false)
    current().hear(['讲吧', true], ['停止朗读', true])
    expect(call.mode()).toBe('listening')
  })

  it('keeps the whole of a phrase that began with a short sound', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['讲吧', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句很长很长。', false)
    current().hear(['讲吧', true], ['嗯', false])
    vi.advanceTimersByTime(BARGE_RESTORE_MS)
    current().hear(['讲吧', true], ['嗯换个问题', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['嗯换个问题', 'normal'])
  })

  it('keeps a reading up over one long phrase of its echo, and lowers it once the person talks', async () => {
    const { call, current, speaker } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('先看配置。再装依赖包。接着编译整个项目。最后运行全部单元测试用例。', false)
    for (let i = 0; i < 3; i += 1) await speaker.finishOne()
    const echo = '先看配置再装依赖包接着编译整个项目最后运行全部单元测试用例'
    current().hear(['跑测试', true], [echo, false])
    expect(speaker.ducked).toBe(false)
    // An echo misheard and then put right does not hide the person after it.
    current().hear(['跑测试', true], [`${echo}甲乙丙丁`, false])
    vi.advanceTimersByTime(BARGE_RESTORE_MS)
    current().hear(['跑测试', true], [echo, false])
    expect(speaker.ducked).toBe(false)
    current().hear(['跑测试', true], [`${echo}等一下先停`, false])
    expect(speaker.ducked).toBe(true)
  })

  it('makes way less readily after making way for nothing, and as at first for the next reply', () => {
    const { call, current, speaker, sent } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句很长很长。', false)
    const noise = (words: string) => {
      current().hear(['跑测试', true], [words, false])
      const lowered = speaker.ducked
      vi.advanceTimersByTime(BARGE_RESTORE_MS)
      return lowered
    }
    expect(noise('甲乙丙')).toBe(true)
    expect(speaker.ducked).toBe(false)
    expect(noise('甲乙丙')).toBe(false)
    current().hear(['跑测试', true], ['等一下先别跑换个问题', true])
    expect(speaker.ducked).toBe(true)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toHaveLength(2)
    call.reply('第二句很长很长。', false)
    current().hear(['跑测试', true], ['等一下先别跑换个问题', true], ['甲乙丙', false])
    expect(speaker.ducked).toBe(true)
  })

  it('obeys a command, and keeps a phrase, made of words read some sentences ago', async () => {
    const { call, current, speaker, sent } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('这个地方不对。第二句很长。第三句很长。第四句很长。可以停止吗。朗读一下。', false)
    for (let i = 0; i < 5; i += 1) await speaker.finishOne()
    current().hear(['跑测试', true], ['这个不对吧', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['这个不对吧', 'normal'])
    call.reply('可以停止吗。朗读一下。第二句很长。第三句很长。第四句很长。', false)
    for (let i = 0; i < 4; i += 1) await speaker.finishOne()
    current().hear(['跑测试', true], ['这个不对吧', true], ['停止朗读', true])
    expect(call.mode()).toBe('listening')
  })

  it('takes a longer phrase with no run of other words for the reading misheard', () => {
    const { call, current, speaker, sent, heard } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('我们来看配置文件。', false)
    const before = heard.length
    current().hear(['跑测试', true], ['甲来看乙丙文件丁戊', true])
    expect(speaker.ducked).toBe(false)
    expect(heard).toHaveLength(before)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS * 2)
    expect(sent).toHaveLength(1)
  })

  it('still sends a phrase that began with the echo once most of it is the person’s, after a pause in it', () => {
    const { call, current, speaker, sent } = setup()
    call.start()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('好的，我来看看测试结果。', false)
    current().hear(['跑测试', true], ['我来看看测试等一下', false])
    vi.advanceTimersByTime(BARGE_RESTORE_MS)
    expect(speaker.ducked).toBe(true)
    const said = '我来看看测试等一下先别跑换个问题帮我读文档'
    current().hear(['跑测试', true], [said, true])
    expect(speaker.ducked).toBe(true)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual([said, 'normal'])
  })

  it('stops reading and listens when interrupted', async () => {
    const { call, current, recognizers, speaker } = setup()
    call.start()
    current().hear(['讲个长的', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句。第二句。', false)
    call.interrupt()
    expect(speaker.cancelled).toBe(1)
    expect(recognizers).toHaveLength(1)
    expect(call.mode()).toBe('listening')
    call.reply('第一句。第二句。第三句。', true)
    await flush()
    expect(speaker.said).toEqual(['第一句。'])
  })

  it('stops reading on its command and keeps listening', () => {
    const { call, current, speaker } = setup()
    call.start()
    current().hear(['讲吧', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句很长很长。第二句。', false)
    current().hear(['讲吧', true], ['停止朗读', true])
    expect(speaker.cancelled).toBeGreaterThan(0)
    expect(call.mode()).toBe('listening')
    call.reply('第一句很长很长。第二句。第三句。', true)
    expect(speaker.said).toEqual(['第一句很长很长。'])
  })

  it('keeps what a recognition the browser ended had heard, and sends it after the pause', () => {
    const { call, current, recognizers, sent } = setup()
    call.start()
    current().onaudiostart?.()
    current().onend?.()
    expect(recognizers).toHaveLength(2)
    current().hear(['还在', false])
    current().onend?.()
    expect(recognizers).toHaveLength(3)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toEqual([['还在', 'normal']])
  })

  it('ends when the microphone never opens', () => {
    const { call, current, failures, onEnd } = setup()
    call.start()
    for (let i = 0; i < 3; i += 1) current().onend?.()
    expect(failures).toEqual(['failed'])
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(call.active()).toBe(false)
  })

  it('ends when every recognition fails after the microphone opens', () => {
    const { call, current, failures, recognizers } = setup()
    call.start()
    for (let i = 0; i < 3; i += 1) {
      current().onaudiostart?.()
      current().onerror?.({ error: 'network' })
      current().onend?.()
    }
    expect(recognizers).toHaveLength(3)
    expect(failures).toEqual(['failed'])
    expect(call.active()).toBe(false)
  })

  it('keeps listening through silent recognitions that opened the microphone', () => {
    const { call, current, failures, recognizers } = setup()
    call.start()
    for (let i = 0; i < 4; i += 1) {
      current().onaudiostart?.()
      current().onerror?.({ error: 'no-speech' })
      current().onend?.()
    }
    expect(recognizers).toHaveLength(5)
    expect(failures).toEqual([])
  })

  it('ends when the microphone is refused', () => {
    const { call, current, failures, onEnd, speaker } = setup()
    call.start()
    current().onerror?.({ error: 'not-allowed' })
    expect(failures).toEqual(['denied'])
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(current().aborted).toBe(1)
    expect(speaker.cancelled).toBe(1)
  })

  it('closes and reopens the microphone on mute', () => {
    const { call, current, recognizers } = setup()
    call.start()
    call.setMuted(true)
    expect(current().aborted).toBe(1)
    call.setMuted(false)
    expect(recognizers).toHaveLength(2)
  })

  it('keeps what was being heard when the microphone is muted', () => {
    const { call, current, sent } = setup()
    call.start()
    current().hear(['帮我看下', false])
    call.setMuted(true)
    call.setMuted(false)
    current().hear(['测试发送', true])
    expect(sent).toEqual([['帮我看下测试', 'normal']])
  })

  it('clears the thinking wait on interrupt and the stop-reading command', () => {
    for (const stop of ['interrupt', 'command'] as const) {
      const { call, current } = setup()
      call.start()
      current().hear(['讲一讲', true])
      vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
      if (stop === 'interrupt') call.interrupt()
      else current().hear(['讲一讲', true], ['停止朗读', true])
      expect(call.mode()).toBe('listening')
      vi.advanceTimersByTime(VOICE_CALL_THINKING_TIMEOUT_MS * 2)
      expect(call.mode()).toBe('listening')
    }
  })

  it('clears the thinking wait when the call ends', () => {
    const { call, current } = setup()
    call.start()
    current().hear(['讲一讲', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(call.mode()).toBe('thinking')
    call.end()
    expect(call.active()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops everything on end', () => {
    const { call, current, speaker, sent, onEnd } = setup()
    call.start()
    current().hear(['说到一半', true])
    call.end()
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toEqual([])
    expect(current().aborted).toBe(1)
    expect(speaker.cancelled).toBe(1)
    expect(onEnd).toHaveBeenCalledTimes(1)
  })
})

describe('a voice call with the page’s microphone', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function reading(microphone: FakeMicrophone | null, byBrowser = false) {
    const parts = setup({}, microphone)
    parts.speaker.byBrowser = byBrowser
    parts.call.start()
    await flush()
    parts.current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    parts.call.reply('好的，我来看看测试结果。', false)
    vi.advanceTimersByTime(ECHO_SETTLE_MS)
    await flush()
    return parts
  }

  it('listens while it reads where the reading is taken out, once that has settled in the first one', async () => {
    const microphone = new FakeMicrophone(true)
    const { recognizers, held, call, speaker, current, sent } = await reading(microphone)
    expect(microphone.opened).toBe(1)
    expect(held).toEqual([true, false])
    expect(call.mode()).toBe('speaking')
    expect(recognizers).toHaveLength(2)
    call.reply('好的，我来看看测试结果。再看日志。', true)
    await speaker.finishOne()
    current().hear(['等一下换个问题', true])
    expect(speaker.ducked).toBe(true)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['等一下换个问题', 'normal'])
    call.reply('第二次回答。', false)
    expect(held).toEqual([true, false])
    expect(recognizers).toHaveLength(2)
    call.end()
    expect(microphone.closed).toBe(1)
  })

  it('does not listen while it reads where it is not, and listens again shortly after', async () => {
    for (const microphone of [new FakeMicrophone(false), null]) {
      const { call, recognizers, speaker, held, current, sent } = await reading(microphone)
      expect(recognizers[0]!.aborted).toBe(1)
      expect(held).toEqual([true])
      call.reply('好的，我来看看测试结果。再看日志。', true)
      await speaker.finishOne()
      vi.advanceTimersByTime(5_000)
      expect(recognizers).toHaveLength(1)
      await speaker.finishOne()
      expect(recognizers).toHaveLength(1)
      vi.advanceTimersByTime(500)
      expect(recognizers).toHaveLength(2)
      expect(held).toEqual([true, false])
      current().hear(['换个问题', true])
      vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
      expect(sent.at(-1)).toEqual(['换个问题', 'normal'])
    }
  })

  it('listens at once when a reading it did not listen over is interrupted', async () => {
    const { call, recognizers, held } = await reading(new FakeMicrophone(false))
    call.interrupt()
    expect(recognizers).toHaveLength(2)
    expect(held).toEqual([true, false])
  })

  it('listens over a voice the browser plays where only that is taken out', async () => {
    expect((await reading(new FakeMicrophone('browser'), true)).held).toEqual([true, false])
    expect((await reading(new FakeMicrophone('browser'), false)).held).toEqual([true])
  })

  it('sends what was being said when a reading it cannot listen over began', async () => {
    const parts = setup({}, new FakeMicrophone(false))
    parts.call.start()
    await flush()
    parts.current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    parts.current().hear(['跑测试', true], ['再看一下日志', false])
    parts.call.reply('好的，我来看看测试结果。', false)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(parts.sent.at(-1)).toEqual(['再看一下日志', 'normal'])
    expect(parts.recognizers).toHaveLength(2)
  })

  it('sends a short word being said when such a reading began', async () => {
    const { call, current, sent } = setup({}, new FakeMicrophone(false))
    call.start()
    await flush()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    current().hear(['跑测试', true], ['好的', false])
    call.reply('第一句很长很长。', false)
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent.at(-1)).toEqual(['好的', 'normal'])
  })

  it('lets a microphone that changed during the first reading settle before it listens', async () => {
    const microphone = new FakeMicrophone(true)
    const { call, current, recognizers } = setup({}, microphone)
    call.start()
    await flush()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('好的，我来看看测试结果。', false)
    vi.advanceTimersByTime(ECHO_SETTLE_MS - 1_000)
    microphone.lose()
    call.microphoneChanged()
    await flush()
    expect(microphone.opened).toBe(2)
    vi.advanceTimersByTime(ECHO_SETTLE_MS - 1)
    expect(recognizers).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(recognizers).toHaveLength(2)
  })

  it('adds up the settling over short sentences, and starts it anew after an unmute', async () => {
    const { call, current, recognizers, speaker, held } = setup({}, new FakeMicrophone(true))
    call.start()
    await flush()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句话。第二句话。第三句话。第四句话。', false)
    vi.advanceTimersByTime(ECHO_SETTLE_MS - 1_000)
    await speaker.finishOne()
    expect(held).toEqual([true])
    vi.advanceTimersByTime(1_000)
    expect(held).toEqual([true, false])
    expect(recognizers).toHaveLength(2)
    call.setMuted(true)
    await speaker.finishOne()
    call.setMuted(false)
    await flush()
    expect(held).toEqual([true, false, true])
    vi.advanceTimersByTime(ECHO_SETTLE_MS)
    expect(held).toEqual([true, false, true, false])
  })

  it('stops listening when a voice that is not taken out reads on', async () => {
    const { call, speaker, held } = await reading(new FakeMicrophone('browser'), true)
    call.readerChanged()
    expect(held).toEqual([true, false])
    speaker.byBrowser = false
    call.readerChanged()
    expect(held).toEqual([true, false, true])
  })

  it('counts no settling while the microphone is off', async () => {
    const microphone = new FakeMicrophone(true)
    const { call, current, recognizers } = setup({}, microphone)
    call.start()
    await flush()
    current().hear(['跑测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('好的，我来看看测试结果。', false)
    call.setMuted(true)
    vi.advanceTimersByTime(ECHO_SETTLE_MS * 2)
    call.setMuted(false)
    await flush()
    expect(recognizers).toHaveLength(1)
    vi.advanceTimersByTime(ECHO_SETTLE_MS)
    expect(recognizers).toHaveLength(2)
  })

  it('stops listening over readings once the echo keeps coming through', async () => {
    const { current, held, recognizers } = await reading(new FakeMicrophone(true))
    const echo: [string, boolean] = ['好的我来看看测试结果', true]
    current().hear(echo)
    current().hear(echo, echo)
    expect(held).toEqual([true, false])
    current().hear(echo, echo, echo)
    expect(held).toEqual([true, false, true])
    expect(recognizers[1]!.aborted).toBe(1)
  })

  it('closes the microphone on mute and opens it again', async () => {
    const microphone = new FakeMicrophone(true)
    const { call, recognizers } = setup({}, microphone)
    call.start()
    call.setMuted(true)
    await flush()
    expect(recognizers).toHaveLength(0)
    expect(microphone.closed).toBe(1)
    call.setMuted(false)
    await flush()
    expect(recognizers).toHaveLength(1)
  })

  it('ends when the microphone is refused', async () => {
    const microphone = new FakeMicrophone(true)
    microphone.refuse = true
    const { call, failures, onEnd } = setup({}, microphone)
    call.start()
    await flush()
    expect(failures).toEqual(['denied'])
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('goes on with what was heard when the microphone changes', async () => {
    const microphone = new FakeMicrophone(true)
    const { call, current, recognizers, sent } = setup({}, microphone)
    call.start()
    await flush()
    current().hear(['帮我看下', false])
    microphone.lose()
    call.microphoneChanged()
    await flush()
    expect(microphone.opened).toBe(2)
    expect(recognizers).toHaveLength(2)
    current().hear(['测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toEqual([['帮我看下测试', 'normal']])
  })
})

describe('the browser speaker', () => {
  type FakeUtterance = {
    text: string
    lang: string
    voice: unknown
    rate: number
    volume: number
    onstart: (() => void) | null
    onend: (() => void) | null
    onerror: ((event?: { error?: string }) => void) | null
    onboundary: ((event: { charIndex: number; charLength?: number }) => void) | null
  }
  function browser(voices: unknown[]) {
    const spoken: FakeUtterance[] = []
    const synth = {
      getVoices: () => voices,
      speak: (utterance: FakeUtterance) => spoken.push(utterance),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    }
    class Utterance {
      lang = ''
      voice: unknown = null
      rate = 1
      volume = 1
      onstart: (() => void) | null = null
      onend: (() => void) | null = null
      onerror: ((event?: { error?: string }) => void) | null = null
      onboundary: ((event: { charIndex: number; charLength?: number }) => void) | null = null
      text: string
      constructor(text: string) {
        this.text = text
      }
    }
    return {
      spoken,
      synth,
      Utterance: Utterance as unknown as typeof SpeechSynthesisUtterance,
      asSynth: synth as unknown as SpeechSynthesis,
    }
  }

  it('speaks in the language voice and finishes a cancelled sentence', async () => {
    const voices = [{ lang: 'en-US' }, { lang: 'zh_CN' }]
    const { spoken, synth, asSynth, Utterance } = browser(voices)
    const speaker = createBrowserSpeaker(asSynth, Utterance, 'zh-CN')
    const first = speaker.speak('你好')
    expect(spoken[0]!.lang).toBe('zh-CN')
    expect(spoken[0]!.voice).toBe(voices[1])
    spoken[0]!.onend?.()
    await first
    const second = speaker.speak('再见')
    speaker.cancel()
    await second
    expect(synth.cancel).toHaveBeenCalledTimes(1)
  })

  it('reads in the online voice of the language when none is chosen', () => {
    const voices = [
      { lang: 'zh-HK', voiceURI: 'hiugaai', localService: false },
      { lang: 'zh-CN', voiceURI: 'huihui', localService: true },
      { lang: 'zh-CN', voiceURI: 'xiaoxiao', localService: false },
    ]
    const { spoken, asSynth, Utterance } = browser(voices)
    void createBrowserSpeaker(asSynth, Utterance, 'zh-CN').speak('你好')
    expect(spoken[0]!.voice).toBe(voices[2])
  })

  it('keeps the online voice after a reading the browser refused before the first press', async () => {
    const voices = [
      { lang: 'zh-CN', voiceURI: 'huihui', localService: true },
      { lang: 'zh-CN', voiceURI: 'xiaoxiao', localService: false },
    ]
    const { spoken, asSynth, Utterance } = browser(voices)
    const speaker = createBrowserSpeaker(asSynth, Utterance, 'zh-CN')
    const refused = speaker.speak('你好')
    spoken[0]!.onerror?.({ error: 'not-allowed' })
    await refused
    void speaker.speak('再见')
    expect(spoken.map(utterance => utterance.voice)).toEqual([voices[1], voices[1]])
  })

  it('reads what an online voice fails to read in a system voice, and tries online again later', async () => {
    vi.useFakeTimers()
    try {
      const voices = [
        { lang: 'zh-CN', voiceURI: 'huihui', localService: true },
        { lang: 'zh-CN', voiceURI: 'xiaoxiao', localService: false },
      ]
      const { spoken, asSynth, Utterance } = browser(voices)
      const readIn: Array<string | null> = []
      const speaker = createBrowserSpeaker(asSynth, Utterance, 'zh-CN', undefined, uri => readIn.push(uri))
      const first = speaker.speak('你好')
      // Once is a hiccup: the same voice goes on.
      spoken[0]!.onerror?.()
      expect(spoken[1]!.voice).toBe(voices[1])
      spoken[1]!.onerror?.()
      expect(spoken[2]!.voice).toBe(voices[0])
      expect(spoken[2]!.text).toBe('你好')
      spoken[2]!.onstart?.()
      expect(readIn).toEqual(['huihui'])
      spoken[2]!.onend?.()
      await first
      void speaker.speak('再见')
      expect(spoken[3]!.voice).toBe(voices[0])
      vi.advanceTimersByTime(16_000)
      void speaker.speak('又来了')
      expect(spoken[4]!.voice).toBe(voices[1])
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends a sentence that fails when no system voice speaks the language', async () => {
    const { spoken, asSynth, Utterance } = browser([
      { lang: 'zh-CN', voiceURI: 'xiaoxiao', localService: false },
      { lang: 'en-US', voiceURI: 'david', localService: true },
    ])
    const read = createBrowserSpeaker(asSynth, Utterance, 'zh-CN').speak('你好')
    spoken[0]!.onerror?.()
    spoken[1]!.onerror?.()
    await read
    expect(spoken).toHaveLength(2)
  })

  it('goes on from about where it was when lowered in a voice that reports no words', () => {
    vi.useFakeTimers()
    try {
      const { spoken, asSynth, Utterance } = browser([{ lang: 'xx', localService: true }])
      const chinese = createBrowserSpeaker(asSynth, Utterance, 'zh-CN')
      void chinese.speak('一二三四五六七八九十一二三四五六七八九十')
      chinese.setDucked?.(true)
      expect(spoken[1]!.text).toBe('一二三四五六七八九十一二三四五六七八九十')
      spoken[1]!.onstart?.()
      vi.advanceTimersByTime(2_000)
      chinese.setDucked?.(false)
      expect(spoken[2]!.text).toBe('九十一二三四五六七八九十')
      spoken[2]!.onstart?.()
      vi.advanceTimersByTime(500)
      chinese.pause?.()
      vi.advanceTimersByTime(10_000)
      chinese.resume?.()
      vi.advanceTimersByTime(500)
      chinese.setDucked?.(true)
      expect(spoken[3]!.text).toBe('三四五六七八九十')
      const english = createBrowserSpeaker(asSynth, Utterance, 'en-US')
      void english.speak('The quick brown fox jumps over the lazy dog')
      spoken[4]!.onstart?.()
      vi.advanceTimersByTime(1_000)
      english.setDucked?.(true)
      expect(spoken[5]!.text).toBe('brown fox jumps over the lazy dog')
      spoken[5]!.onstart?.()
      vi.advanceTimersByTime(60_000)
      english.setDucked?.(false)
      expect(spoken[6]!.text).toBe('dog')
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads in a Cantonese voice only when it was chosen', () => {
    const voices = [
      { lang: 'zh-HK', voiceURI: 'hiugaai', localService: false },
      { lang: 'zh-CN', voiceURI: 'xiaoxiao', localService: false },
    ]
    const { spoken, asSynth, Utterance } = browser(voices)
    void createBrowserSpeaker(asSynth, Utterance, 'zh-CN').speak('你好')
    expect(spoken[0]!.voice).toBe(voices[1])
    void createBrowserSpeaker(asSynth, Utterance, 'zh-CN', () => ({ voice: 'hiugaai', rate: 1 })).speak('你好')
    expect(spoken[1]!.voice).toBe(voices[0])
  })

  it('uses the chosen voice and speed', () => {
    const voices = [
      { lang: 'zh-CN', voiceURI: 'a' },
      { lang: 'zh-CN', voiceURI: 'b' },
    ]
    const { spoken, asSynth, Utterance } = browser(voices)
    const speaker = createBrowserSpeaker(asSynth, Utterance, 'zh-CN', () => ({ voice: 'b', rate: 1.3 }))
    void speaker.speak('你好')
    expect(spoken[0]!.voice).toBe(voices[1])
    expect(spoken[0]!.rate).toBe(1.3)
  })

  it('reads in a voice of the language when the chosen one is of another', () => {
    const voices = [
      { lang: 'zh-CN', voiceURI: 'zh' },
      { lang: 'en-US', voiceURI: 'en' },
    ]
    const { spoken, asSynth, Utterance } = browser(voices)
    const speaker = createBrowserSpeaker(asSynth, Utterance, 'en-US', () => ({ voice: 'zh', rate: 1 }))
    void speaker.speak('hello')
    expect(spoken[0]!.voice).toBe(voices[1])
  })

  it('reads the rest of a sentence again at a lower volume when ducked', async () => {
    const { spoken, synth, asSynth, Utterance } = browser([{ lang: 'xx', localService: true }])
    const speaker = createBrowserSpeaker(asSynth, Utterance, 'en-US')
    let done = false
    void speaker.speak('one two three').then(() => {
      done = true
    })
    spoken[0]!.onboundary?.({ charIndex: 4 })
    speaker.setDucked!(true)
    expect(synth.cancel).toHaveBeenCalledTimes(1)
    expect(spoken[1]!.text).toBe('two three')
    expect(spoken[1]!.volume).toBe(0.1)
    spoken[0]!.onend?.()
    await flush()
    expect(done).toBe(false)
    spoken[1]!.onend?.()
    await flush()
    expect(done).toBe(true)
  })

  it('does not repeat a word already read when lowered, nor speak once nothing is left', async () => {
    vi.useFakeTimers()
    try {
      const { spoken, asSynth, Utterance } = browser([{ lang: 'zh-CN', voiceURI: 'a', localService: false }])
      const speaker = createBrowserSpeaker(asSynth, Utterance, 'zh-CN')
      const read = speaker.speak('今天我们看朗读。')
      spoken[0]!.onstart?.()
      spoken[0]!.onboundary?.({ charIndex: 2, charLength: 2 })
      vi.advanceTimersByTime(50)
      speaker.setDucked!(true)
      expect(spoken[1]!.text).toBe('我们看朗读。')
      spoken[1]!.onstart?.()
      spoken[1]!.onboundary?.({ charIndex: 0, charLength: 2 })
      vi.advanceTimersByTime(300)
      speaker.setDucked!(false)
      expect(spoken[2]!.text).toBe('看朗读。')
      spoken[2]!.onboundary?.({ charIndex: 1, charLength: 2 })
      vi.advanceTimersByTime(300)
      speaker.setDucked!(true)
      await read
      expect(spoken).toHaveLength(3)
      // Time paused is not time read.
      void speaker.speak('今天看书')
      spoken[3]!.onboundary?.({ charIndex: 2, charLength: 1 })
      speaker.pause!()
      vi.advanceTimersByTime(5_000)
      speaker.resume!()
      speaker.setDucked!(false)
      expect(spoken[4]!.text).toBe('看书')
    } finally {
      vi.useRealTimers()
    }
  })

  it('goes on at once in another voice, an online one that had failed included', () => {
    const voices = [
      { lang: 'zh-CN', voiceURI: 'huihui', localService: true },
      { lang: 'zh-CN', voiceURI: 'xiaoxiao', localService: false },
      { lang: 'zh-CN', voiceURI: 'yunxi', localService: false },
    ]
    const { spoken, synth, asSynth, Utterance } = browser(voices)
    let voice: string | null = null
    let rate = 1
    const speaker = createBrowserSpeaker(asSynth, Utterance, 'zh-CN', () => ({ voice, rate }))
    speaker.refresh!()
    expect(spoken).toHaveLength(0)
    void speaker.speak('你好世界')
    spoken[0]!.onerror?.()
    spoken[1]!.onerror?.()
    expect(spoken[2]!.voice).toBe(voices[0])
    spoken[2]!.onboundary?.({ charIndex: 2 })
    // What else the page reads is not cut off by a failure, only by a change.
    expect(synth.cancel).not.toHaveBeenCalled()
    voice = 'yunxi'
    speaker.refresh!()
    expect(synth.cancel).toHaveBeenCalledTimes(1)
    expect(spoken[3]!.voice).toBe(voices[2])
    expect(spoken[3]!.text).toBe('世界')
    // The new voice has its own second try.
    spoken[3]!.onerror?.()
    expect(spoken[4]!.voice).toBe(voices[2])
    rate = 1.3
    speaker.refresh!()
    expect(spoken[5]!.rate).toBe(1.3)
    expect(spoken[5]!.text).toBe('世界')
  })

  it('goes on in the same voice each time another reading in the page cuts it off', () => {
    const voices = [
      { lang: 'zh-CN', voiceURI: 'huihui', localService: true },
      { lang: 'zh-CN', voiceURI: 'xiaoxiao', localService: false },
    ]
    const { spoken, asSynth, Utterance } = browser(voices)
    void createBrowserSpeaker(asSynth, Utterance, 'zh-CN').speak('你好世界')
    spoken[0]!.onboundary?.({ charIndex: 2 })
    for (const error of ['interrupted', 'canceled', 'canceled']) spoken.at(-1)!.onerror?.({ error })
    expect(spoken.map(utterance => utterance.text)).toEqual(['你好世界', '世界', '世界', '世界'])
    expect(spoken.every(utterance => utterance.voice === voices[1])).toBe(true)
  })

  it('says whether the browser itself plays the voice it reads in', () => {
    const voices = [{ lang: 'zh-CN', voiceURI: 'Huihui', localService: true }]
    const { asSynth, Utterance } = browser(voices)
    const speaker = createBrowserSpeaker(asSynth, Utterance, 'zh-CN')
    expect(speaker.playedByBrowser?.()).toBe(false)
    voices.push({ lang: 'zh-CN', voiceURI: 'Google', localService: false })
    expect(speaker.playedByBrowser?.()).toBe(true)
  })

  it('waits for the browser to list its voices before the first reading', () => {
    vi.useFakeTimers()
    try {
      const voices: unknown[] = []
      const { spoken, asSynth, synth, Utterance } = browser(voices)
      let listed = () => {}
      Object.assign(synth, {
        addEventListener: (_type: string, listener: () => void) => (listed = listener),
        removeEventListener: () => {},
      })
      void createBrowserSpeaker(asSynth, Utterance, 'zh-CN').speak('你好')
      expect(spoken).toHaveLength(0)
      voices.push({ lang: 'zh-CN', voiceURI: 'xiaoxiao', localService: false })
      listed()
      expect(spoken.map(utterance => utterance.voice)).toEqual([voices[0]])
      vi.advanceTimersByTime(5_000)
      expect(spoken).toHaveLength(1)
      // A browser that never lists any reads all the same.
      const none = browser([])
      void createBrowserSpeaker(none.asSynth, none.Utterance, 'zh-CN').speak('你好')
      vi.advanceTimersByTime(1_000)
      expect(none.spoken).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resumes a paused reading before cancelling it', () => {
    const { synth, asSynth, Utterance } = browser([{ lang: 'xx', localService: true }])
    const speaker = createBrowserSpeaker(asSynth, Utterance, 'en-US')
    void speaker.speak('one')
    speaker.pause!()
    speaker.cancel()
    expect(synth.pause).toHaveBeenCalledTimes(1)
    expect(synth.resume).toHaveBeenCalledTimes(1)
  })
})
