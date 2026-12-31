/**
 * Contract: how long a reply is (F-47), counted the same way by the sharer who
 * passes it on and the consumer who gets it.
 */
import type { ModelShareChunk } from '../wire'

const utf8 = new TextEncoder()
const bytesOf = (text: string): number => utf8.encode(text).byteLength

/** UTF-8 bytes of the reply in `chunk`: what a reply without a usage report is judged by, and what its line on the bill says. */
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
