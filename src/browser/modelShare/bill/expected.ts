/**
 * Contract: how many tokens the consumer takes a request and a reply for
 * (F-47), to check what a sharer states. A count by the kind of characters is
 * rough, so `atMost` leaves room; what is above it was not used.
 */
const DIGIT_OR_SIGN_TOKENS = 1 / 2
const LETTER_TOKENS = 1 / 4
/** Characters outside ASCII, by UTF-16 unit. */
const OTHER_TOKENS = 1.2
/** The most any provider is known to count for a picture. */
const IMAGE_TOKENS = 8_000
const ROOM = 1.5
/** What a provider adds to every request: its own instructions and the frame of the messages. */
const ROOM_TOKENS = 1_000

const isLetterOrSpace = (code: number): boolean =>
  code === 32 || (code >= 97 && code <= 122) || (code >= 65 && code <= 90)

export function estimateTokens(text: string): number {
  let letters = 0
  let others = 0
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at)
    if (code > 127) others += 1
    else if (isLetterOrSpace(code)) letters += 1
  }
  return letters * LETTER_TOKENS + others * OTHER_TOKENS + (text.length - letters - others) * DIGIT_OR_SIGN_TOKENS
}

export const atMost = (estimated: number): number => Math.ceil(estimated * ROOM) + ROOM_TOKENS

/** What `request` is taken for, and the most it can have been. Pictures and documents only count for the second: their bytes say little. */
export function expectedInput(request: unknown): { estimated: number; most: number } {
  let media = 0
  const text = JSON.stringify(request, (_key, value: unknown) => {
    if (typeof value !== 'object' || value === null) return value
    const { type, image, data } = value as { type?: unknown; image?: unknown; data?: unknown }
    if (type === 'image' && typeof (image ?? data) === 'string') {
      media += IMAGE_TOKENS
      return { type }
    }
    if (type === 'document' && typeof data === 'string') {
      media += data.length
      return { type }
    }
    return value
  })
  const estimated = Math.ceil(estimateTokens(text))
  return { estimated, most: atMost(estimated) + media }
}
