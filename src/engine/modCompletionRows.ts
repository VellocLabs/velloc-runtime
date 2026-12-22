/**
 * What `$.model.complete` puts on the wire and reads back (F-25): a request's
 * messages as transcript rows, its tools as the transport lists them, the
 * conversation it goes on from, and the reply's blocks.
 */
import type { ContentBlockParam, Message } from '../runtime/RuntimeTypes'
import { createGeneratedTimestamp, createGeneratedUserMessage, createGeneratedUuid } from '../messages/messageFactories'
import { storedMedia, type ModelApiBlock, type ModelApiMessage, type ModelRequestTool } from '../mods/modModelMessages'
import { blocksOf } from '../mods/sessionAppendEvent'
import {
  MSG_TYPE_ASSISTANT,
  PART_DOCUMENT,
  PART_IMAGE,
  PART_TEXT,
  PART_TOOL_CALL,
  PART_TOOL_RESULT_CANONICAL,
  ROLE_ASSISTANT,
  isAssistantMessage,
  isToolResultPart,
  isToolUsePart,
} from '../runtime/VercelModelConstants'
import { declareTool, type ToolArgsJsonShape, type ToolContract } from '../toolkit/toolContract'

type Part = Record<string, unknown> & { type: string }

/** A request's tool as the transport lists it. Nothing ever calls it. */
export function offeredTool(spec: ModelRequestTool): ToolContract {
  return declareTool({
    name: spec.name,
    argsSchema: { ...spec.inputSchema, type: 'object' } as ToolArgsJsonShape,
    description: async () => spec.description,
    strict: false,
    async call() {
      return { data: { error: 'a tool offered to one completion does not run', isError: true }, isError: true }
    },
  }) as unknown as ToolContract
}

/** One block of a request as the parts a transcript row holds. A document of
 *  text or of blocks is said as those. */
function partsOf(block: ModelApiBlock): Part[] {
  const stored = storedMedia(block)
  const source = (stored ? { type: 'base64', ...stored } : (block.source ?? {})) as Record<string, unknown>
  switch (block.type) {
    case 'image':
      return [{ type: PART_IMAGE, image: source.data, mimeType: source.media_type }]
    case 'document': {
      if (source.type === 'base64') return [{ type: PART_DOCUMENT, data: source.data, mimeType: source.media_type }]
      const named = [block.title, block.context].filter((word): word is string => typeof word === 'string' && word !== '')
      const head = named.map(text => ({ type: PART_TEXT, text }))
      if (Array.isArray(source.content)) return [...head, ...(source.content as ModelApiBlock[]).flatMap(partsOf)]
      return [...head, { type: PART_TEXT, text: String(source.data ?? source.content ?? '') }]
    }
    case 'tool_use':
      return [{ type: PART_TOOL_CALL, toolCallId: block.id, toolName: block.name, args: block.input ?? {} }]
    case 'tool_result': {
      const { content } = block
      return [{
        type: PART_TOOL_RESULT_CANONICAL,
        toolCallId: block.tool_use_id,
        result: Array.isArray(content) ? (content as ModelApiBlock[]).flatMap(partsOf) : (content ?? ''),
        ...(block.is_error === true ? { isError: true } : {}),
      }]
    }
    default:
      return [block]
  }
}

/** A message of a mod's request as a transcript row. */
export function rowOfMessage(message: ModelApiMessage): Message {
  const content = message.content.flatMap(partsOf)
  if (message.role === 'user') return createGeneratedUserMessage(content as unknown as Array<ContentBlockParam>, { isMeta: false })
  return {
    type: MSG_TYPE_ASSISTANT,
    uuid: createGeneratedUuid(),
    timestamp: createGeneratedTimestamp(),
    message: { role: ROLE_ASSISTANT, content },
  } as unknown as Message
}

/** A reply row's content as plain Messages API blocks. */
export function replyBlocks(content: unknown): ModelApiBlock[] {
  return JSON.parse(JSON.stringify(blocksOf(content))) as ModelApiBlock[]
}

const isPart = (value: unknown): value is Part => typeof (value as { type?: unknown } | null)?.type === 'string'
const callIdOf = (part: Part): unknown => part.toolCallId ?? part.id
const resultIdOf = (part: Part): unknown => part.toolCallId ?? part.tool_use_id

/**
 * The rows a prompt goes on from: all of them, or those up to `upTo`. A tool
 * call with no result among them is left out, as is a reply that held only such.
 */
export function rowsToContinue(rows: readonly Message[], upTo?: string): Message[] {
  const end = upTo === undefined ? rows.length - 1 : rows.findIndex(row => row.uuid === upTo)
  if (upTo !== undefined && end === -1) throw new TypeError(`$.model.complete: request.from.upTo names no row of this conversation`)
  const kept = rows.slice(0, end + 1)
  const partsIn = (row: Message): unknown[] => {
    const content = (row as { message?: { content?: unknown } }).message?.content
    return Array.isArray(content) ? content : []
  }
  const answered = new Set<unknown>()
  for (const row of kept) {
    if (isAssistantMessage(row)) continue
    for (const part of partsIn(row)) if (isPart(part) && isToolResultPart(part)) answered.add(resultIdOf(part))
  }
  return kept.flatMap(row => {
    const parts = isAssistantMessage(row) ? partsIn(row) : []
    const left = parts.filter(part => !isPart(part) || !isToolUsePart(part) || answered.has(callIdOf(part)))
    if (left.length === parts.length) return [row]
    if (left.length === 0) return []
    return [{ ...row, message: { ...(row as unknown as { message: object }).message, content: left } } as unknown as Message]
  })
}
