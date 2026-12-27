/**
 * Contract: a model request of this runtime as the payload of a
 * `modelShare.streamStart` (F-47). Only what the closed format has a place for
 * goes out: the messages, the system text, the tools, the output cap and the
 * thinking tier. A part the format cannot carry is sent as text instead, since
 * one unknown key or part would have the sharer refuse the whole request.
 *
 * Security: no provider, model id, address, session or request context of this
 * machine is copied; `row` is the sharer's own name for the model.
 */
import type { BridgeModelRequestPayload } from '../../bridge/protocol/nexus_llm'
import {
  REASONING_REPLAY_PREFIX,
  buildSystemInstruction,
  decodeReasoningReplaySignatureFor,
} from '../../../models/drivers/hostCallOptions'
import type { MODEL_SHARE_STREAM_START_KEYS } from '../wire'

export type ShareRequestPayload = Partial<Record<(typeof MODEL_SHARE_STREAM_START_KEYS)[number], unknown>>

/** The provider a shared model's own replay signatures name. */
const SHARED_ORIGIN = 'shared'

type Dict = Record<string, unknown>

const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: string): Dict => ({ type: 'text', text: value })
const firstText = (...values: unknown[]): string | undefined =>
  values.find((value): value is string => typeof value === 'string' && value !== '')

const DATA_URL = /^data:([a-z0-9.+/-]+);base64,/
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
const DOCUMENT_TYPE = /^[a-z]+\/[a-z0-9.+-]{1,100}$/
const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const IMAGE_LEFT_OUT = '[An image was left out here: it cannot be sent to this model.]'
const DOCUMENT_LEFT_OUT = '[A document was left out here: it cannot be sent to this model.]'

/** The base64 and type of inline media; null for an address or anything else that is not plain base64. */
function inlineMedia(part: Dict, source: string | undefined, fallbackType: string): { data: string; mimeType: string } | null {
  const url = DATA_URL.exec(source ?? '')
  // Encoders may break the text into lines.
  const data = (url ? source!.slice(url[0].length) : (source ?? '')).replace(/\s+/g, '')
  if (!BASE64.test(data)) return null
  return { data, mimeType: url?.[1] ?? firstText(part.mimeType, part.mime_type) ?? fallbackType }
}

function imagePart(part: Dict): Dict {
  const media = inlineMedia(part, firstText(part.image, part.data, part.url), 'image/png')
  return media && IMAGE_TYPES.includes(media.mimeType) ? { type: 'image', ...media } : text(IMAGE_LEFT_OUT)
}

function documentPart(part: Dict): Dict {
  const media = inlineMedia(part, firstText(part.data, part.document), 'application/pdf')
  return media && DOCUMENT_TYPE.test(media.mimeType) ? { type: 'document', ...media } : text(DOCUMENT_LEFT_OUT)
}

const MEDIA: readonly unknown[] = ['text', 'image', 'document']

/** A list of parts stays one; any other list is told as text, because its items could pass for parts. */
function resultOf(result: unknown): unknown {
  if (result === undefined) return ''
  if (!Array.isArray(result)) return result
  const items = result as unknown[]
  if (!items.some(item => isDict(item) && 'type' in item)) return items
  if (!items.every(item => isDict(item) && MEDIA.includes(item.type))) return JSON.stringify(items)
  return items.map(item => partOf(item, '')).filter(part => part !== null)
}

/** A replay signature is of use only to the model that made it. */
function signatureFor(signature: unknown, row: string): Dict {
  if (typeof signature !== 'string' || signature === '') return {}
  const foreign =
    signature.startsWith(REASONING_REPLAY_PREFIX) && !decodeReasoningReplaySignatureFor(signature, SHARED_ORIGIN, row)
  return foreign ? {} : { signature }
}

function partOf(part: unknown, row: string): Dict | null {
  if (typeof part === 'string') return text(part)
  if (!isDict(part)) return null
  switch (part.type) {
    case 'text':
      return text(typeof part.text === 'string' ? part.text : JSON.stringify(part.text ?? ''))
    case 'image':
      return imagePart(part)
    case 'document':
      return documentPart(part)
    case 'thinking':
      return { type: 'thinking', thinking: firstText(part.thinking) ?? '', ...signatureFor(part.signature, row) }
    case 'redacted_thinking':
      return { type: 'redacted_thinking', ...(typeof part.data === 'string' ? { data: part.data } : {}) }
    case 'tool-call':
      return { type: 'tool-call', toolCallId: part.toolCallId, toolName: part.toolName, args: part.args ?? {} }
    case 'tool-result':
      return {
        type: 'tool-result',
        toolCallId: part.toolCallId,
        ...(firstText(part.toolName) !== undefined ? { toolName: part.toolName } : {}),
        result: resultOf(part.result),
        ...(typeof part.isError === 'boolean' ? { isError: part.isError } : {}),
      }
    default:
      return null
  }
}

function toolOf(tool: NonNullable<BridgeModelRequestPayload['tools']>[number]): Dict {
  return {
    name: tool.name,
    ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
    parameters: tool.parameters,
    ...(typeof tool.strict === 'boolean' ? { strict: tool.strict } : {}),
  }
}

export function writeShareRequest(
  payload: BridgeModelRequestPayload & { thinkingTier?: unknown },
  row: string,
): ShareRequestPayload {
  const { systemPrompt, userContext, systemContext, toolUseContext, maxOutputTokens, thinkingTier } = payload
  const system = buildSystemInstruction({
    messages: [],
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    ...(userContext ? { userContext } : {}),
    ...(systemContext ? { systemContext } : {}),
    ...(toolUseContext ? { toolUseContext } : {}),
  })
  const messages = payload.messages.map(({ role, content }) => ({
    role,
    content: Array.isArray(content)
      ? (content as unknown[]).map(part => partOf(part, row)).filter(part => part !== null)
      : (content ?? ''),
  }))
  return {
    row,
    messages,
    ...(system !== '' ? { system } : {}),
    ...(payload.tools?.length ? { tools: payload.tools.map(toolOf) } : {}),
    ...(maxOutputTokens !== undefined && maxOutputTokens > 0 ? { maxOutputTokens: Math.floor(maxOutputTokens) } : {}),
    ...(typeof thinkingTier === 'string' && thinkingTier !== '' ? { thinkingTier } : {}),
  }
}
