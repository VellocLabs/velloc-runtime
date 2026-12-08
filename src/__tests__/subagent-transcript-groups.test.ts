import { describe, expect, it } from 'vitest'
import { groupTranscript } from '../browser/webview/SubAgentTranscriptView'

describe('groupTranscript', () => {
  it('joins tool calls across text-less steps and splits on text or a user turn', () => {
    const items = groupTranscript([
      { role: 'user', text: 'go', tools: [] },
      { role: 'assistant', text: 'checking', tools: ['Bash'], calls: [{ name: 'Bash', input: '{}' }] },
      { role: 'assistant', text: '', tools: ['Read'], calls: [{ name: 'Read', input: '{}' }] },
      { role: 'assistant', text: '', tools: ['Grep'] },
      { role: 'assistant', text: 'found it', tools: [] },
      { role: 'assistant', text: '', tools: ['Bash'] },
    ])
    expect(items.map((i) => i.kind)).toEqual(['user', 'text', 'tools', 'text', 'tools'])
    const first = items[2] as { calls: { name: string }[] }
    expect(first.calls.map((c) => c.name)).toEqual(['Bash', 'Read', 'Grep'])
  })
})
