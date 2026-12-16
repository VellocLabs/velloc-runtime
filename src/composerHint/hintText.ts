/**
 * The words of the composer hint (F-46): the message that asks the model for
 * the person's likely next message, and the check its answer must pass before
 * it is shown. Both are pure.
 */

/** How the request opens; nothing else the runtime sends starts this way. */
export const HINT_REQUEST_OPENING = 'The conversation pauses here for a moment.'

/** The answer that means "no likely next message". */
const NO_HINT = 'none'

export const HINT_REQUEST_TEXT = [
  HINT_REQUEST_OPENING,
  'This message is not from the person. It is from the app they are using, which would like to offer them a ready-made next message in the input box.',
  '',
  'Write the one message the person is most likely to send you next, worded the way they would type it:',
  '- from their side and addressed to you: a request, a decision or an answer they would plausibly give',
  '- in the language they have been writing in',
  '- one short line, at most twelve words',
  '- following from what just happened: the obvious next step, the answer to a question you left open, or something they said they would want later',
  '',
  `Reply with that line and nothing else: no quotes, no label, no explanation, no formatting, and no tool call. If no next message is clearly likely, reply with exactly: ${NO_HINT}`,
].join('\n')

export const HINT_MAX_WORDS = 12
export const HINT_MAX_CHARS = 100
/** The cap for a line in a script written without spaces. */
export const HINT_MAX_UNSPACED_CHARS = 40

const WRAPPERS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
]

/** The text without one pair of quotes around the whole of it. */
function unwrap(text: string): string {
  for (const [open, close] of WRAPPERS) {
    if (text.length > open.length + close.length && text.startsWith(open) && text.endsWith(close)) {
      const inner = text.slice(open.length, text.length - close.length)
      if (!inner.includes(open) && !inner.includes(close)) return inner.trim()
    }
  }
  return text
}

/** Scripts written without spaces between words. */
const UNSPACED_SCRIPT = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/

/** A sentence end with more text after it. */
const SECOND_SENTENCE = /[.!?](?:\s+\S)|[。！？]\s*\S/

/** Marks of formatted text rather than a typed line. */
const FORMATTING = /\*\*|__|```|^#{1,6}\s|^>\s|^[-*+]\s|^\d+[.)]\s/

/** A line that opens like a label for what follows. */
const LABEL = /^[\p{L}][\p{L} ]{0,24}[:：]\s*\S/u

/** Openings of a reply written from the model's side. */
const MODEL_VOICE = [
  /^(?:i['’]ll|i will|i can|i could|i would|i['’]d|i['’]ve|i have|i am|i['’]m)\b/i,
  /^(?:let me|here['’]s|here is|here are|sure|certainly|of course|happy to|glad to)\b/i,
  /^(?:would you like|do you want|shall i|should i|want me to)\b/i,
  /^(?:我来|我可以|我会|我将|我已|让我|好的[，,]|以下是|需要我|要我)/,
]

/** A whole line that only praises or thanks. */
const PRAISE_ONLY = [
  /^(?:thanks|thank you|thx|great|perfect|nice|awesome|cool|good job|well done|looks good|lgtm)(?:\b[\s\p{L}]{0,8})?[.!]*$/iu,
  /^(?:谢谢|感谢|太好了|很好|不错|完美|辛苦了)[\p{L}]{0,6}[。！!.]*$/u,
]

/** Text of a failed call, not of a model. */
const FAILURE_TEXT = /^(?:api error|error:|request failed)|rate limit|overloaded|prompt is too long/i

function wordCount(text: string): number {
  return text.split(/\s+/).filter(word => word.length > 0).length
}

/**
 * The line to show for the model's answer, or null when the answer is not a
 * usable hint: empty or the "none" answer, more than one line or sentence,
 * too long, formatted or labelled, written from the model's side, bare
 * praise or thanks, or the text of a failure.
 */
export function acceptHintText(raw: string): string | null {
  const text = unwrap(raw.trim())
  if (text.length < 2) return null
  if (text.replace(/[.。!]+$/, '').toLowerCase() === NO_HINT) return null
  if (/[\r\n]/.test(text)) return null
  if (text.length > HINT_MAX_CHARS) return null
  if (UNSPACED_SCRIPT.test(text) && text.length > HINT_MAX_UNSPACED_CHARS) return null
  if (wordCount(text) > HINT_MAX_WORDS) return null
  if (SECOND_SENTENCE.test(text)) return null
  if (FORMATTING.test(text)) return null
  if (LABEL.test(text)) return null
  if (FAILURE_TEXT.test(text)) return null
  if (MODEL_VOICE.some(pattern => pattern.test(text))) return null
  if (PRAISE_ONLY.some(pattern => pattern.test(text))) return null
  return text
}
