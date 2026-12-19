/**
 * The hands-free voice conversation on a remote client page (F-24): a pause
 * in speech sends what was said, the reply is read sentence by sentence with
 * the microphone closed, and listening starts again when the reading ends;
 * interrupting, muting, ending and the browser's own ends of a recognition.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SpeechRecognizer, SpeechResultList } from '../browser/webview/remote/speechDictation'
import {
  VOICE_CALL_PAUSE_MS,
  createBrowserSpeaker,
  createVoiceCall,
  lastUserMessageId,
  readableReply,
  replyText,
  speakable,
  takeSentences,
  type Speaker,
  type VoiceCallMode,
} from '../browser/webview/remote/voiceCall'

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
  hear(...entries: Array<[string, boolean]>) {
    this.onresult?.({ resultIndex: 0, results: results(...entries) })
  }
}

/** A speaker whose sentences a test finishes by hand. */
class FakeSpeaker implements Speaker {
  said: string[] = []
  cancelled = 0
  private pending: Array<() => void> = []
  speak(text: string) {
    this.said.push(text)
    return new Promise<void>(resolve => this.pending.push(resolve))
  }
  cancel() {
    this.cancelled += 1
    for (const finish of this.pending.splice(0)) finish()
  }
  async finishOne() {
    this.pending.shift()?.()
    await flush()
  }
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

function setup() {
  const recognizers: FakeRecognizer[] = []
  const speaker = new FakeSpeaker()
  const sent: string[] = []
  const modes: VoiceCallMode[] = []
  const failures: string[] = []
  const onEnd = vi.fn()
  const call = createVoiceCall({
    create: () => {
      const next = new FakeRecognizer()
      recognizers.push(next)
      return next
    },
    language: 'zh-CN',
    speaker,
    send: text => sent.push(text),
    onMode: mode => modes.push(mode),
    onFailure: failure => failures.push(failure),
    onEnd,
  })
  const current = () => recognizers[recognizers.length - 1]!
  return { call, recognizers, speaker, sent, modes, failures, onEnd, current }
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

describe('a voice call', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends what was said after a pause and closes the microphone', () => {
    const { call, current, sent, modes } = setup()
    call.start()
    const mic = current()
    expect(mic.lang).toBe('zh-CN')
    expect(mic.continuous).toBe(true)
    mic.onaudiostart?.()
    mic.hear(['帮我看一下', false])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 1)
    mic.hear(['帮我看一下测试', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS - 1)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent).toEqual(['帮我看一下测试'])
    expect(mic.aborted).toBe(1)
    expect(modes).toEqual(['connecting', 'listening', 'thinking'])
  })

  it('reads the reply sentence by sentence, then listens again', async () => {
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
    expect(recognizers).toHaveLength(1)
    await speaker.finishOne()
    expect(recognizers).toHaveLength(2)
    expect(call.mode()).toBe('listening')
    expect(modes).toContain('speaking')
  })

  it('ignores the reply while nothing waits for one', () => {
    const { call, speaker } = setup()
    call.start()
    call.reply('不该读。', true)
    expect(speaker.said).toEqual([])
  })

  it('stops reading and listens when interrupted', async () => {
    const { call, current, recognizers, speaker } = setup()
    call.start()
    current().hear(['讲个长的', true])
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    call.reply('第一句。第二句。', false)
    call.interrupt()
    expect(speaker.cancelled).toBe(1)
    expect(recognizers).toHaveLength(2)
    expect(call.mode()).toBe('listening')
    call.reply('第一句。第二句。第三句。', true)
    await flush()
    expect(speaker.said).toEqual(['第一句。'])
  })

  it('starts listening over when the browser ends a silent recognition', () => {
    const { call, current, recognizers, sent } = setup()
    call.start()
    current().onaudiostart?.()
    current().onend?.()
    expect(recognizers).toHaveLength(2)
    current().hear(['还在', false])
    current().onend?.()
    expect(sent).toEqual(['还在'])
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

  it('stops everything on end', () => {
    const { call, current, speaker, sent, onEnd } = setup()
    call.start()
    current().hear(['说到一半', false])
    call.end()
    vi.advanceTimersByTime(VOICE_CALL_PAUSE_MS)
    expect(sent).toEqual([])
    expect(current().aborted).toBe(1)
    expect(speaker.cancelled).toBe(1)
    expect(onEnd).toHaveBeenCalledTimes(1)
  })
})

describe('the browser speaker', () => {
  it('speaks in the language voice and finishes a cancelled sentence', async () => {
    const spoken: Array<{ text: string; lang: string; voice: unknown; onend: (() => void) | null }> = []
    const voices = [{ lang: 'en-US' }, { lang: 'zh_CN' }]
    const synth = {
      getVoices: () => voices,
      speak: (utterance: (typeof spoken)[number]) => spoken.push(utterance),
      cancel: vi.fn(),
    } as unknown as SpeechSynthesis
    class Utterance {
      lang = ''
      voice: unknown = null
      onend: (() => void) | null = null
      onerror: (() => void) | null = null
      text: string
      constructor(text: string) {
        this.text = text
      }
    }
    const speaker = createBrowserSpeaker(synth, Utterance as unknown as typeof SpeechSynthesisUtterance, 'zh-CN')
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
})
