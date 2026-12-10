import { describe, expect, it } from 'vitest'
import {
  projectSubAgentTranscript,
  TRANSCRIPT_CALL_TEXT_CAP,
} from '../browser/worker/taskProjection'

const WITH_CALLS = { withCalls: true }

describe('projectSubAgentTranscript tool calls', () => {
  it('pairs persisted tool_use blocks with their tool_result by id', () => {
    const entries = projectSubAgentTranscript([
      { type: 'user', message: { content: [{ type: 'text', text: 'go' }] } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'looking' },
            { type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'x' } },
            { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'a' } },
          ],
        },
      },
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'a.ts:1' },
            {
              type: 'tool_result',
              tool_use_id: 't2',
              content: [{ type: 'text', text: 'missing' }],
              is_error: true,
            },
          ],
        },
      },
    ], WITH_CALLS)
    // The tool-result-only user turn is folded into the calls, not shown.
    expect(entries).toHaveLength(2)
    expect(entries[1].tools).toEqual(['Grep', 'Read'])
    expect(entries[1].calls).toEqual([
      { name: 'Grep', input: '{\n  "pattern": "x"\n}', result: 'a.ts:1' },
      {
        name: 'Read',
        input: '{\n  "file_path": "a"\n}',
        result: 'missing',
        isError: true,
      },
    ])
  })

  it('reads the live tool-call / tool-result shape', () => {
    const entries = projectSubAgentTranscript([
      {
        type: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: 'c1', toolName: 'Bash', args: { command: 'ls' } },
        ],
      },
      {
        type: 'user',
        content: [
          { type: 'tool-result', toolCallId: 'c1', output: { type: 'text', value: 'out' } },
        ],
      },
    ], WITH_CALLS)
    expect(entries).toEqual([
      {
        role: 'assistant',
        text: '',
        tools: ['Bash'],
        calls: [{ name: 'Bash', input: '{\n  "command": "ls"\n}', result: 'out' }],
      },
    ])
  })

  it('caps long inputs and results, and leaves text-only steps without calls', () => {
    const big = 'y'.repeat(TRANSCRIPT_CALL_TEXT_CAP + 50)
    const entries = projectSubAgentTranscript([
      { type: 'assistant', content: [{ type: 'text', text: 'hi' }] },
      {
        type: 'assistant',
        content: [{ type: 'tool_use', id: 'b', name: 'Write', input: big }],
      },
      { type: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', content: big }] },
    ], WITH_CALLS)
    expect(entries[0]).toEqual({ role: 'assistant', text: 'hi', tools: [] })
    const call = entries[1].calls![0]
    expect(call.input).toHaveLength(TRANSCRIPT_CALL_TEXT_CAP + 1)
    expect(call.result).toHaveLength(TRANSCRIPT_CALL_TEXT_CAP + 1)
  })

  it('never splits a surrogate pair at the cap', () => {
    const astral = 'a'.repeat(TRANSCRIPT_CALL_TEXT_CAP - 1) + '\u{1F600}' + 'tail'
    const entries = projectSubAgentTranscript([
      {
        type: 'assistant',
        content: [{ type: 'tool_use', id: 's', name: 'Write', input: astral }],
      },
      { type: 'user', content: [{ type: 'tool_result', tool_use_id: 's', content: 'ok' }] },
    ], WITH_CALLS)
    const call = entries[0].calls![0]
    expect(call.input.endsWith('…')).toBe(true)
    expect(call.input).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(call.input).toHaveLength(TRANSCRIPT_CALL_TEXT_CAP)
  })

  it('marks a live error output as failed', () => {
    const entries = projectSubAgentTranscript([
      { type: 'assistant', content: [{ type: 'tool-call', toolCallId: 'e', toolName: 'Bash', args: {} }] },
      {
        type: 'user',
        content: [{ type: 'tool-result', toolCallId: 'e', output: { type: 'error-text', value: 'boom' } }],
      },
    ], WITH_CALLS)
    expect(entries[0].calls![0]).toMatchObject({ result: 'boom', isError: true })
  })

  it('keeps names only without withCalls (finished-record transcripts)', () => {
    const entries = projectSubAgentTranscript([
      { type: 'assistant', content: [{ type: 'tool_use', id: 'n', name: 'Grep', input: { pattern: 'x' } }] },
      { type: 'user', content: [{ type: 'tool_result', tool_use_id: 'n', content: 'hit' }] },
    ])
    expect(entries).toEqual([{ role: 'assistant', text: '', tools: ['Grep'] }])
  })
})
