/**
 * Contract: a shared model's reply in the events every provider's reply is
 * read as (F-47). The chunks were already validated (`replyReader.ts`). One
 * reader per reply.
 */
import type { DriverFinishReason, DriverStreamEvent, DriverUsage } from '../../../models/drivers/driverTypes'
import type { ModelShareChunk, ModelShareUsage } from '../wire'
import type { SharedFailure } from './failures'

const FINISH_REASONS: Record<string, DriverFinishReason> = {
  end_turn: 'stop',
  max_tokens: 'length',
  tool_use: 'tool_calls',
  content_filter: 'content_filter',
  error: 'error',
}

/** All zero is how a sharer passes on that the provider reported nothing. */
const usageOf = (usage: ModelShareUsage): { usage?: DriverUsage } =>
  Object.values(usage).every(count => count === 0)
    ? {}
    : {
        usage: {
          promptTokens: usage.input_tokens,
          completionTokens: usage.output_tokens,
          promptCacheHits: usage.cache_read_input_tokens,
          promptCacheWrites: usage.cache_creation_input_tokens,
        },
      }

export type ReplyStep =
  | { events: DriverStreamEvent[] }
  | { failure: SharedFailure; retryAfterSeconds?: number }

export function createReplyReader(row: string): (chunk: ModelShareChunk) => ReplyStep {
  const some = (...events: DriverStreamEvent[]): ReplyStep => ({ events })
  return chunk => {
    switch (chunk.type) {
      case 'message_start':
        return chunk.message.usage ? some({ type: 'message_start', model: row, ...usageOf(chunk.message.usage) }) : some()
      case 'content_block_start': {
        const block = chunk.content_block
        if (block.type === 'text') return block.text ? some({ type: 'text_delta', text: block.text }) : some()
        if (block.type === 'thinking') return block.thinking ? some({ type: 'reasoning_delta', text: block.thinking }) : some()
        return some({ type: 'tool_call', id: block.toolCallId, name: block.toolName, input: block.args })
      }
      case 'content_block_delta': {
        const { delta } = chunk
        if (delta.type === 'text_delta') return some({ type: 'text_delta', text: delta.text })
        if (delta.type === 'thinking_delta') return some({ type: 'reasoning_delta', text: delta.thinking })
        return some({ type: 'reasoning_signature', signature: delta.signature })
      }
      case 'message_delta': {
        const finishReason = chunk.delta.stop_reason === undefined ? undefined : FINISH_REASONS[chunk.delta.stop_reason]
        return some({ type: 'finish', ...(finishReason ? { finishReason } : {}), ...usageOf(chunk.usage) })
      }
      case 'error': {
        const { code, retryAfterSeconds } = chunk.error
        return { failure: code, ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) }
      }
      case 'content_block_stop':
      case 'message_stop':
        return some()
    }
  }
}
