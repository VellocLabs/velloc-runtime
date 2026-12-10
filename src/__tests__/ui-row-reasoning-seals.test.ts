import { describe, expect, it } from 'vitest'
import type { Message } from '../runtime/RuntimeTypes'
import {
  sanitizeMessageForPersistence,
  sanitizeMessageForUi,
} from '../utils/toolCallDetails'

function assistantRow(): Message {
  return {
    type: 'assistant',
    uuid: 'a-1',
    parentUuid: null,
    sessionId: 's-1',
    timestamp: '2026-12-10T00:00:00.000Z',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'plan the edit', signature: 'SIG'.repeat(200) },
        { type: 'redacted_thinking', data: 'OPAQUE'.repeat(100) },
        { type: 'text', text: 'done' },
      ],
    },
  } as unknown as Message
}

function contentOf(row: Message): Array<Record<string, unknown>> {
  return (row as unknown as { message: { content: Array<Record<string, unknown>> } })
    .message.content
}

describe('display rows omit model-only reasoning payloads', () => {
  it('drops thinking signatures and redacted-thinking data, keeps visible text', () => {
    const ui = contentOf(sanitizeMessageForUi(assistantRow()))
    expect(ui[0]).toEqual({ type: 'thinking', thinking: 'plan the edit' })
    expect(ui[1]).toEqual({ type: 'redacted_thinking' })
    expect(ui[2]).toEqual({ type: 'text', text: 'done' })
  })

  it('leaves the source row and the persisted copy intact', () => {
    const row = assistantRow()
    sanitizeMessageForUi(row)
    expect(contentOf(row)[0].signature).toBe('SIG'.repeat(200))
    const persisted = contentOf(sanitizeMessageForPersistence(row))
    expect(persisted[0].signature).toBe('SIG'.repeat(200))
    expect(persisted[1].data).toBe('OPAQUE'.repeat(100))
  })
})
