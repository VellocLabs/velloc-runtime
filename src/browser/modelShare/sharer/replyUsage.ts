/**
 * Contract: what a reply of a shared model is charged for (F-47). The
 * provider's own figures count. A reply that ended without the last of them
 * counts for what was passed on, and one the consumer cut short on a model
 * that thinks for the time it ran as well: thinking is paid for whether it is
 * shown or not, and nothing tells how much there was.
 */
import type { ModelShareUsage } from '../wire'
import type { TokenCounts } from './spending'

/** What text without a usage report is charged by. */
const BYTES_PER_TOKEN = 3
/** What a model that thinks is taken to write while nothing of it is seen. */
const THINKING_TOKENS_PER_SECOND = 100

export const NO_USAGE: ModelShareUsage = {
  input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
}

/** A later report replaces a figure only when it carries one. */
export const mergeUsage = (before: ModelShareUsage | null, reported: ModelShareUsage): ModelShareUsage => {
  const known = before ?? NO_USAGE
  return {
    input_tokens: reported.input_tokens || known.input_tokens,
    output_tokens: reported.output_tokens || known.output_tokens,
    cache_read_input_tokens: reported.cache_read_input_tokens || known.cache_read_input_tokens,
    cache_creation_input_tokens: reported.cache_creation_input_tokens || known.cache_creation_input_tokens,
  }
}

export type EndedReply = {
  usage: ModelShareUsage | null
  /** UTF-8 bytes of what was passed on. */
  replyBytes: number
  /** The provider ended it by itself. */
  complete: boolean
  /** Input tokens to charge when the provider told none. */
  estimatedInputTokens: number
  /** Of a reply that was cut short before its last figures, on a model that thinks: how long it ran and the most it could write. */
  thinking: { ranMs: number; maxOutputTokens: number } | null
}

export function tokensOf({ usage: reported, replyBytes, complete, estimatedInputTokens, thinking }: EndedReply): TokenCounts {
  const usage = reported ?? NO_USAGE
  const input = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
  const seen = Math.ceil(replyBytes / BYTES_PER_TOKEN)
  const thought = thinking ? Math.min(thinking.maxOutputTokens, Math.ceil((thinking.ranMs / 1000) * THINKING_TOKENS_PER_SECOND)) : 0
  return {
    input: input > 0 ? usage.input_tokens : estimatedInputTokens,
    cacheRead: usage.cache_read_input_tokens,
    cacheWrite: usage.cache_creation_input_tokens,
    output: complete && usage.output_tokens > 0 ? usage.output_tokens : Math.max(usage.output_tokens, seen, thought),
  }
}
