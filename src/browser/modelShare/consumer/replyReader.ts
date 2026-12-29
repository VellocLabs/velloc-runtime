/**
 * Contract: reads what a sharer answers to the `modelShare.stream*` actions
 * (F-47). Each reader answers null for anything outside the closed format in
 * `wire.ts`.
 *
 * Security: the sharer is another person's computer. Every chunk is built
 * again from named fields, so a verdict, a routing decision or any other field
 * the runtime acts on cannot arrive this way.
 */
import {
  SHARE_STREAM_FAILURES,
  isShareRefusal,
  type ModelShareChunk,
  type ModelShareReplyPart,
  type ModelShareStreamStartReply,
  type ModelShareUsage,
} from '../wire'

type Dict = Record<string, unknown>

/** More blocks than any reply has; bounds what an index can make the reader allocate. */
const INDEX_MAX = 4095
const NAME_MAX = 256
const RETRY_AFTER_MAX_SECONDS = 24 * 60 * 60
const STOP_REASONS: readonly unknown[] = ['end_turn', 'max_tokens', 'tool_use', 'content_filter', 'error']

const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= NAME_MAX

/** Far above what any model reads or writes; a higher figure would upset what the conversation's size is worked out from. */
const TOKENS_MAX = 1_000_000_000

/** Undefined when absent or out of range. */
const secondsOf = (value: unknown): number | undefined =>
  isCount(value) ? Math.min(value, RETRY_AFTER_MAX_SECONDS) : undefined

function readUsage(value: unknown): ModelShareUsage | null {
  if (!isDict(value)) return null
  const { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens } = value
  if (!isCount(input_tokens) || !isCount(output_tokens)) return null
  if (!isCount(cache_read_input_tokens) || !isCount(cache_creation_input_tokens)) return null
  return {
    input_tokens: Math.min(input_tokens, TOKENS_MAX),
    output_tokens: Math.min(output_tokens, TOKENS_MAX),
    cache_read_input_tokens: Math.min(cache_read_input_tokens, TOKENS_MAX),
    cache_creation_input_tokens: Math.min(cache_creation_input_tokens, TOKENS_MAX),
  }
}

type BlockStart = Extract<ModelShareChunk, { type: 'content_block_start' }>['content_block']
type BlockDelta = Extract<ModelShareChunk, { type: 'content_block_delta' }>['delta']

function readBlock(value: unknown): BlockStart | null {
  if (!isDict(value)) return null
  if (value.type === 'text') return typeof value.text === 'string' ? { type: 'text', text: value.text } : null
  if (value.type === 'thinking') {
    return typeof value.thinking === 'string' ? { type: 'thinking', thinking: value.thinking } : null
  }
  if (value.type !== 'tool-call' || !isName(value.toolCallId) || !isName(value.toolName)) return null
  return { type: 'tool-call', toolCallId: value.toolCallId, toolName: value.toolName, args: value.args ?? {} }
}

function readDelta(value: unknown): BlockDelta | null {
  if (!isDict(value)) return null
  if (value.type === 'text_delta') return typeof value.text === 'string' ? { type: value.type, text: value.text } : null
  if (value.type === 'thinking_delta') {
    return typeof value.thinking === 'string' ? { type: value.type, thinking: value.thinking } : null
  }
  if (value.type !== 'signature_delta' || typeof value.signature !== 'string') return null
  return { type: value.type, signature: value.signature }
}

/** `row` stands for the model, whatever the sharer calls it. */
export function readShareChunk(value: unknown, row: string): ModelShareChunk | null {
  if (!isDict(value)) return null
  switch (value.type) {
    case 'message_start': {
      const { message } = value
      if (!isDict(message)) return null
      if (message.usage === undefined) return { type: value.type, message: { model: row } }
      const usage = readUsage(message.usage)
      return usage && { type: value.type, message: { model: row, usage } }
    }
    case 'message_delta': {
      const usage = readUsage(value.usage)
      if (!usage || !isDict(value.delta)) return null
      const reason = value.delta.stop_reason
      if (reason === undefined) return { type: value.type, delta: {}, usage }
      return STOP_REASONS.includes(reason) ? { type: value.type, delta: { stop_reason: reason as string }, usage } : null
    }
    case 'message_stop':
      return { type: value.type }
    case 'error': {
      const error = value.error
      const code = isDict(error) ? SHARE_STREAM_FAILURES.find(known => known === error.code) : undefined
      if (!isDict(error) || !code) return null
      const retryAfterSeconds = secondsOf(error.retryAfterSeconds)
      return {
        type: value.type,
        error: {
          code,
          ...(error.statusClass === 4 || error.statusClass === 5 ? { statusClass: error.statusClass } : {}),
          ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        },
      }
    }
  }
  const { index } = value
  if (!isCount(index) || index > INDEX_MAX) return null
  switch (value.type) {
    case 'content_block_start': {
      const block = readBlock(value.content_block)
      return block && { type: value.type, index, content_block: block }
    }
    case 'content_block_delta': {
      const delta = readDelta(value.delta)
      return delta && { type: value.type, index, delta }
    }
    case 'content_block_stop':
      return { type: value.type, index }
    default:
      return null
  }
}

/** The bill is left to `billIn`. */
export function readReplyPart(value: unknown, row: string): Pick<ModelShareReplyPart, 'seq' | 'chunks' | 'done'> | null {
  if (!isDict(value) || typeof value.done !== 'boolean' || !Number.isSafeInteger(value.seq) || !Array.isArray(value.chunks)) return null
  const chunks: ModelShareChunk[] = []
  for (const raw of value.chunks as unknown[]) {
    const chunk = readShareChunk(raw, row)
    if (!chunk) return null
    chunks.push(chunk)
  }
  return { seq: value.seq as number, chunks, done: value.done }
}

/** The bill an answer or a part carries, unread; undefined when there is none. */
export const billIn = (value: unknown): unknown => (isDict(value) ? (value.bill ?? undefined) : undefined)
export const isSignFirst = (value: unknown): boolean => isDict(value) && value.ok === false && value.signFirst === true

export const isNeedFull = (value: unknown): boolean => isDict(value) && value.ok === false && value.needFull === true

/** How long to wait before the next piece when the answer asks for one; null for any other answer. */
export function readMore(value: unknown): { waitSeconds: number } | null {
  if (!isDict(value) || value.ok !== true || value.more !== true) return null
  return { waitSeconds: secondsOf(value.waitSeconds) ?? 0 }
}
export const isNeedPieces = (value: unknown): boolean => isDict(value) && value.ok === false && value.needPieces === true

export function readStartReply(value: unknown): ModelShareStreamStartReply | null {
  if (!isDict(value)) return null
  const kept = value.kept === true ? { kept: true as const } : {}
  if (value.ok === true) return { ok: true, ...kept }
  if (value.ok !== false || !isShareRefusal(value.refusal)) return null
  const retryAfterSeconds = secondsOf(value.retryAfterSeconds)
  return { ok: false, refusal: value.refusal, ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}), ...kept }
}
