import { describe, expect, it } from 'vitest'
import {
  collectToolLineRanges,
  convertTranscriptToThreadMessages,
  TOOL_LINE_RANGES_KEY,
  toolLineRange,
} from '../browser/webview/assistantUiAdapter'

describe('transcript conversion over long histories', () => {
  it('maps each tool call to its own range entry and stamps a row with only its calls', () => {
    const transcript = [
      { type: 'user', uuid: 'u-1', transcriptLine: 1, message: { content: 'go' } },
      {
        type: 'assistant',
        uuid: 'a-1',
        transcriptLine: 2,
        message: { content: [{ type: 'tool-call', toolCallId: 'call-1', toolName: 'Bash', args: {} }] },
      },
      {
        type: 'user',
        uuid: 'r-1',
        transcriptLine: 4,
        message: { content: [{ type: 'tool-result', toolUseId: 'call-1', result: 'ok' }] },
      },
      { type: 'user', uuid: 'u-2', transcriptLine: 5, message: { content: 'again' } },
      {
        type: 'assistant',
        uuid: 'a-2',
        transcriptLine: 6,
        message: { content: [{ type: 'tool-call', toolCallId: 'call-2', toolName: 'Bash', args: {} }] },
      },
    ]
    const ranges = collectToolLineRanges(transcript as never)
    expect([...ranges]).toEqual([
      ['call-1', 'call-1=2:4'],
      ['call-2', 'call-2=6:6'],
    ])
    const stamped = convertTranscriptToThreadMessages(transcript as never).messages
      .filter(message => message.role === 'assistant')
      .map(message => (message.metadata?.custom as Record<string, unknown>)?.[TOOL_LINE_RANGES_KEY])
    expect(stamped).toEqual(['call-1=2:4', 'call-2=6:6'])
    expect(toolLineRange(stamped[0] as string, 'call-1')).toEqual({ from: 2, to: 4 })
  })

  it('finds the prompt before each row in one pass over the transcript', () => {
    // A long agent turn: one prompt, then many tool rounds whose results
    // arrive as (non-visible) user rows.
    const rounds = 1500
    const transcript: unknown[] = [
      { type: 'user', uuid: 'u-1', message: { role: 'user', content: 'first prompt' } },
      { type: 'user', uuid: 'u-2', message: { role: 'user', content: 'do the thing' } },
    ]
    for (let i = 0; i < rounds; i++) {
      transcript.push({
        type: 'assistant',
        uuid: `a-${i}`,
        message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `c-${i}`, toolName: 'Bash', args: {} }] },
      })
      transcript.push({
        type: 'user',
        uuid: `r-${i}`,
        message: { role: 'user', content: [{ type: 'tool-result', toolUseId: `c-${i}`, result: 'ok' }] },
      })
    }
    transcript.push({
      type: 'assistant',
      uuid: 'a-error',
      isApiErrorMessage: true,
      error: 'refusal',
      errorDetails: 'Declined by a safety classifier.',
      errorRetryCount: 0,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'API Error: declined' }],
        stop_reason: 'content_filter',
        stop_details: { type: 'refusal' },
      },
    })
    let indexedReads = 0
    const counted = new Proxy(transcript, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) indexedReads++
        return Reflect.get(target, key, receiver)
      },
    })

    const converted = convertTranscriptToThreadMessages(counted as never).messages

    // The nearest earlier visible prompt, past every tool-result row.
    expect(converted.at(-1)).toMatchObject({ metadata: { custom: { retryPrompt: 'do the thing' } } })
    // Linear in the transcript: a backward scan per row reads ~N²/2 entries.
    expect(indexedReads).toBeLessThan(transcript.length * 20)
  })
})
