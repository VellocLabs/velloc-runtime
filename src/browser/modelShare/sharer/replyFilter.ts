/**
 * Contract: what a consumer is told of a provider's reply (F-47).
 * `shareChunk` maps one chunk of the sharer's stream to the closed set in
 * `wire.ts`, or to null when it has no place there.
 *
 * Security: every chunk is built again from named fields. The provider's error
 * text, its stop details and the model's real id never pass.
 */
import type { BridgeModelInputMessage, BridgeModelStreamChunk } from '../../bridge/protocol/nexus_llm'
import {
  REASONING_REPLAY_PREFIX,
  decodeReasoningReplaySignatureFor,
  encodeReasoningReplaySignature,
} from '../../../models/drivers/hostCallOptions'
import { classifyProviderConnectivityIssue, ProviderApiError, type ProviderConnectivityIssue } from '../../../utils/providerConnectivity'
import { isPromptTooLongError } from '../../../utils/promptTooLong'
import type { ModelShareChunk, ModelShareUsage, ShareStreamFailure } from '../wire'

type Dict = Record<string, unknown>
type StreamError = NonNullable<BridgeModelStreamChunk['error']>

const dictOf = (value: unknown): Dict => (typeof value === 'object' && value !== null ? (value as Dict) : {})
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
const countOf = (value: unknown): number => (typeof value === 'number' && value > 0 ? Math.floor(value) : 0)

export function readUsage(value: unknown): ModelShareUsage {
  const usage = dictOf(value)
  return {
    input_tokens: countOf(usage.input_tokens),
    output_tokens: countOf(usage.output_tokens),
    cache_read_input_tokens: countOf(usage.cache_read_input_tokens),
    cache_creation_input_tokens: countOf(usage.cache_creation_input_tokens),
  }
}

const STOP_REASONS: readonly string[] = ['end_turn', 'max_tokens', 'tool_use', 'content_filter', 'error']

export type StreamFailure = {
  verdict: ProviderConnectivityIssue | null
  httpStatus?: number
  chunk: Extract<ModelShareChunk, { type: 'error' }>
}

function failureCode(error: StreamError, verdict: ProviderConnectivityIssue | null, status: number | undefined): ShareStreamFailure {
  if (isPromptTooLongError(error.message)) return 'context_too_long'
  switch (verdict?.kind) {
    case 'credentials':
    case 'billing':
    case 'quota':
    case 'model_unavailable':
      return 'provider_refused'
    case 'provider_policy':
      // About the conversation, which is the consumer's.
      return 'request_rejected'
    case 'configuration':
      if (verdict.error === 'local_stream_limit') return 'provider_busy'
      // The classifier's word for every other 4xx as well.
      return status !== undefined && status >= 400 && status < 500 ? 'request_rejected' : 'provider_refused'
    case 'rate_limit':
      // Not worth another try: the account's quota is used up.
      return verdict.retryable ? 'provider_busy' : 'provider_refused'
    case 'network':
    case 'service':
      return 'provider_failed'
    default:
      return status !== undefined && status >= 400 && status < 500 ? 'request_rejected' : 'provider_failed'
  }
}

export function readFailure(error: StreamError): StreamFailure {
  const verdict = classifyProviderConnectivityIssue(
    new ProviderApiError(`${error.type}: ${error.message}`, {
      ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
      ...(error.retryAfterSeconds !== undefined ? { retryAfterMs: error.retryAfterSeconds * 1000 } : {}),
      ...(error.verdict ? { declared: error.verdict } : {}),
    }),
  )
  const httpStatus = error.httpStatus ?? verdict?.status
  const failed = failureCode(error, verdict, httpStatus)
  // A router that ended the request has nobody left to send it to: another try now is of no use.
  const code = error.route && 'stop' in error.route && (failed === 'provider_failed' || failed === 'provider_busy') ? 'provider_refused' : failed
  const statusClass = httpStatus === undefined ? 0 : Math.floor(httpStatus / 100)
  const retryAfterMs = verdict?.retryAfterMs
  return {
    verdict,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    chunk: {
      type: 'error',
      error: {
        code,
        ...(statusClass === 4 || statusClass === 5 ? { statusClass } : {}),
        ...(retryAfterMs !== undefined && retryAfterMs > 0 ? { retryAfterSeconds: Math.ceil(retryAfterMs / 1000) } : {}),
      },
    },
  }
}

/** What a replay signature names in place of the provider; the row stands for the model. */
const SHARED_ORIGIN = 'shared'
export type SignatureOrigin = { providerId: string; modelId: string }

/**
 * Security: a replay signature names the provider and model it came from. The
 * consumer gets one that names the row instead; any other signature is opaque
 * and stays as it is.
 */
function translateSignature(signature: string, from: SignatureOrigin, to: SignatureOrigin): string | undefined {
  if (!signature.startsWith(REASONING_REPLAY_PREFIX)) return signature
  const part = decodeReasoningReplaySignatureFor(signature, from.providerId, from.modelId)
  return part && encodeReasoningReplaySignature(to.providerId, to.modelId, part)
}

export const sharedSignature = (signature: string, origin: SignatureOrigin, row: string): string | undefined =>
  translateSignature(signature, origin, { providerId: SHARED_ORIGIN, modelId: row })

/** The messages with this row's signatures as the provider made them; one of any other model is dropped. */
export function restoreSignatures(messages: BridgeModelInputMessage[], origin: SignatureOrigin, row: string): BridgeModelInputMessage[] {
  const restorePart = (part: unknown): unknown => {
    const { type, signature, ...rest } = dictOf(part)
    if (type !== 'thinking' || typeof signature !== 'string') return part
    const restored = translateSignature(signature, { providerId: SHARED_ORIGIN, modelId: row }, origin)
    return { type, ...rest, ...(restored !== undefined ? { signature: restored } : {}) }
  }
  return messages.map(message =>
    Array.isArray(message.content)
      ? ({ ...message, content: (message.content as unknown[]).map(restorePart) } as BridgeModelInputMessage)
      : message)
}

export function shareChunk(chunk: BridgeModelStreamChunk, row: string, origin: SignatureOrigin): ModelShareChunk | null {
  const index = countOf(chunk.index)
  switch (chunk.type) {
    case 'message_start': {
      const { usage } = dictOf(chunk.message)
      return { type: 'message_start', message: { model: row, ...(usage ? { usage: readUsage(usage) } : {}) } }
    }
    case 'content_block_start': {
      const block = dictOf(chunk.content_block)
      if (block.type === 'text') return { type: chunk.type, index, content_block: { type: 'text', text: textOf(block.text) } }
      if (block.type === 'thinking') {
        return { type: chunk.type, index, content_block: { type: 'thinking', thinking: textOf(block.thinking) } }
      }
      if (block.type !== 'tool-call') return null
      return {
        type: chunk.type,
        index,
        content_block: {
          type: 'tool-call',
          toolCallId: textOf(block.toolCallId),
          toolName: textOf(block.toolName),
          args: block.args ?? {},
        },
      }
    }
    case 'content_block_delta': {
      const delta = dictOf(chunk.delta)
      if (delta.type === 'text_delta') return { type: chunk.type, index, delta: { type: 'text_delta', text: textOf(delta.text) } }
      if (delta.type === 'thinking_delta') {
        return { type: chunk.type, index, delta: { type: 'thinking_delta', thinking: textOf(delta.thinking) } }
      }
      if (delta.type !== 'signature_delta') return null
      const signature = sharedSignature(textOf(delta.signature), origin, row)
      return signature === undefined ? null : { type: chunk.type, index, delta: { type: 'signature_delta', signature } }
    }
    case 'content_block_stop':
      return { type: chunk.type, index }
    case 'message_delta': {
      const reason = textOf(dictOf(chunk.delta).stop_reason)
      return {
        type: chunk.type,
        // None given is told as none: the reply may have been cut off.
        delta: reason === '' ? {} : { stop_reason: STOP_REASONS.includes(reason) ? reason : 'end_turn' },
        usage: readUsage(chunk.usage),
      }
    }
    case 'message_stop':
      return { type: chunk.type }
    case 'error':
      return readFailure(chunk.error ?? { type: 'provider_error', message: '' }).chunk
    default:
      return null
  }
}

const utf8 = new TextEncoder()
const bytesOf = (text: string): number => utf8.encode(text).byteLength

/** UTF-8 bytes of the reply in `chunk`: what a reply without a usage report is judged by. */
export function replyBytes(chunk: ModelShareChunk): number {
  if (chunk.type === 'content_block_start') {
    const block = chunk.content_block
    if (block.type === 'text') return bytesOf(block.text)
    if (block.type === 'thinking') return bytesOf(block.thinking)
    return bytesOf(block.toolName + (JSON.stringify(block.args) ?? ''))
  }
  if (chunk.type !== 'content_block_delta') return 0
  const { delta } = chunk
  if (delta.type === 'text_delta') return bytesOf(delta.text)
  return delta.type === 'thinking_delta' ? bytesOf(delta.thinking) : 0
}
