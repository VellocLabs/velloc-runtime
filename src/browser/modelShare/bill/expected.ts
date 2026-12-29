/**
 * Contract: the most input tokens a request can have been (F-47), to check what
 * a sharer states. How many it really was depends on the model's own way of
 * counting, which is not known here, so this is a limit and no estimate: a token
 * of text takes at least one byte of what was sent. Pictures and documents have
 * limits of their own.
 */
/** What a provider adds to a request: its own instructions and the frame of the messages. */
const ADDED_TOKENS = 10_000
/** The most any provider is known to count for a picture, however few bytes it has. */
const IMAGE_TOKENS = 8_000
/** More than any model takes: the pages of a document are read as pictures too, whatever its size. */
const DOCUMENT_TOKENS = 10_000_000

export function mostInput(request: unknown): number {
  let media = 0
  const text = JSON.stringify(request, (_key, value: unknown) => {
    const type = typeof value === 'object' && value !== null ? (value as { type?: unknown }).type : undefined
    if (type === 'image') media += IMAGE_TOKENS
    if (type === 'document') media += DOCUMENT_TOKENS
    return value
  })
  return new TextEncoder().encode(text).length + media + ADDED_TOKENS
}
