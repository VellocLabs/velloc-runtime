/**
 * Transcript rows as the page gets them. One row per stored row, always: the page knows a
 * transcript is complete by its length, and reads on from a position in it.
 */

import { isAssistantMessage, isUserMessage } from '../../runtime/VercelModelConstants'
import type { Message } from '../../runtime/RuntimeTypes'
import { sanitizeMessageForUi } from '../../utils/toolCallDetails'

/** `message`, or a row that draws nothing in its place when its content has no shape the page can draw. */
export function displayableRow(message: Message): Message {
  return hasDrawableShape(message) ? message : blankRow(message)
}

/** The display copy of a row (`sanitizeMessageForUi`); a row that cannot be copied draws nothing. */
export function displayRow(message: Message): Message {
  if (!hasDrawableShape(message)) return blankRow(message)
  try {
    return sanitizeMessageForUi(message)
  } catch {
    return blankRow(message)
  }
}

function hasDrawableShape(message: Message): boolean {
  if (typeof message !== 'object' || message === null) return false
  const isAssistant = isAssistantMessage(message)
  if (!isAssistant && !isUserMessage(message)) return true
  const content = (message as { message?: { content?: unknown } | null }).message?.content
  if (typeof content === 'string') return !isAssistant
  return Array.isArray(content) &&
    content.every(part => typeof part === 'string' || (typeof part === 'object' && part !== null))
}

/** An empty internal user row at `message`'s place: it keeps the uuid, time and line, and is never drawn. */
function blankRow(message: Message): Message {
  const { uuid, timestamp, transcriptLine } = (message ?? {}) as unknown as Record<string, unknown>
  return {
    type: 'user',
    isMeta: true,
    message: { role: 'user', content: '' },
    ...(typeof uuid === 'string' ? { uuid } : {}),
    ...(typeof timestamp === 'string' ? { timestamp } : {}),
    ...(typeof transcriptLine === 'number' ? { transcriptLine } : {}),
  } as unknown as Message
}
