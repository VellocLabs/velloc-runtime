/**
 * Contract: turns the payload of a `modelShare.streamStart` into the few
 * things a shared request may say (F-47). `readShareRequest` answers null for
 * a payload outside the format. `bytes` is the size of the payload as JSON; the
 * input tokens are estimated from it.
 *
 * Security: a closed format at every level. A key it does not list refuses the
 * whole request, and the messages are built again from what was read, so a
 * consumer cannot name a provider, a model, an address or a body field. Images
 * and documents are inline data only: an address would have the sharer's
 * account fetch it.
 */
import type {
  BridgeModelInputMessage,
  BridgeModelToolDefinition,
} from '../../bridge/protocol/nexus_llm'
import { utf8 } from '../bytes'
import { MODEL_SHARE_STREAM_START_KEYS } from '../wire'

export type ShareRequest = {
  row: string
  messages: BridgeModelInputMessage[]
  system: string[]
  tools: BridgeModelToolDefinition[]
  maxOutputTokens?: number
  thinkingTier?: string
  /** UTF-8 bytes of the payload as JSON. */
  bytes: number
  estimatedInputTokens: number
}

/** Stand-ins for what a provider counts for media, whose bytes say little. */
const IMAGE_TOKENS = 2_000
const DOCUMENT_TOKENS_MIN = 2_000
const DOCUMENT_BYTES_PER_TOKEN = 16
/** Low enough for text in any language: more is charged for sure once the provider has counted. */
const TEXT_BYTES_PER_TOKEN = 3
const NAME_MAX = 256

type Dict = Record<string, unknown>
class Unreadable extends Error {}

const refuse = (): never => {
  throw new Unreadable()
}

function dict(value: unknown, keys: readonly string[]): Dict {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return refuse()
  if (!Object.keys(value).every(key => keys.includes(key))) return refuse()
  return value as Dict
}

const str = (value: unknown): string => (typeof value === 'string' ? value : refuse())
const name = (value: unknown): string =>
  typeof value === 'string' && value.length > 0 && value.length <= NAME_MAX ? value : refuse()
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : refuse())
const optional = <T>(value: unknown, read: (value: unknown) => T): T | undefined =>
  value === undefined ? undefined : read(value)
const flag = (value: unknown): boolean => (typeof value === 'boolean' ? value : refuse())

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
const DATA_URL = /^data:([a-z0-9.+/-]+);base64,/
const IMAGE_TYPE = /^image\/(?:png|jpeg|gif|webp)$/
const DOCUMENT_TYPE = /^[a-z]+\/[a-z0-9.+-]{1,100}$/

type Media = { characters: number; tokens: number }

function inlineData(value: unknown, mimeType: unknown, fallback: string, allowed: RegExp): { data: string; mimeType: string } {
  const text = str(value)
  const url = DATA_URL.exec(text)
  const data = url ? text.slice(url[0].length) : text
  const type = url ? url[1]! : (optional(mimeType, str) ?? fallback)
  return BASE64.test(data) && allowed.test(type) ? { data, mimeType: type } : refuse()
}

function readPart(raw: unknown, media: Media, inResult: boolean): Dict {
  const type = typeof raw === 'object' && raw !== null ? (raw as Dict).type : undefined
  if (type === 'text') return { type, text: str(dict(raw, ['type', 'text']).text) }
  if (type === 'image') {
    const part = dict(raw, ['type', 'image', 'data', 'mimeType'])
    if ((part.image === undefined) === (part.data === undefined)) return refuse()
    const { data, mimeType } = inlineData(part.image ?? part.data, part.mimeType, 'image/png', IMAGE_TYPE)
    media.characters += data.length
    media.tokens += IMAGE_TOKENS
    return { type, image: data, mimeType }
  }
  if (type === 'document') {
    const part = dict(raw, ['type', 'data', 'mimeType'])
    const { data, mimeType } = inlineData(part.data, part.mimeType, 'application/pdf', DOCUMENT_TYPE)
    media.characters += data.length
    media.tokens += Math.max(DOCUMENT_TOKENS_MIN, Math.ceil(data.length / DOCUMENT_BYTES_PER_TOKEN))
    return { type, data, mimeType }
  }
  if (inResult) return refuse()
  if (type === 'thinking') {
    const part = dict(raw, ['type', 'thinking', 'signature'])
    const signature = optional(part.signature, str)
    return { type, thinking: str(part.thinking), ...(signature !== undefined ? { signature } : {}) }
  }
  if (type === 'redacted_thinking') {
    const data = optional(dict(raw, ['type', 'data']).data, str)
    return { type, ...(data !== undefined ? { data } : {}) }
  }
  if (type === 'tool-call') {
    const part = dict(raw, ['type', 'toolCallId', 'toolName', 'args'])
    return { type, toolCallId: name(part.toolCallId), toolName: name(part.toolName), args: part.args ?? {} }
  }
  if (type === 'tool-result') {
    const part = dict(raw, ['type', 'toolCallId', 'toolName', 'result', 'isError'])
    const toolName = optional(part.toolName, name)
    const isError = optional(part.isError, flag)
    return {
      type,
      toolCallId: name(part.toolCallId),
      ...(toolName !== undefined ? { toolName } : {}),
      result: readResult(part.result, media),
      ...(isError !== undefined ? { isError } : {}),
    }
  }
  return refuse()
}

const asText = (text: string): unknown => (text === '' ? '' : [{ type: 'text', text }])

/**
 * A list of parts is read like a message's; any other list, and any string, is one text part.
 *
 * Security: the model path parses a string that holds JSON, so a bare one could
 * come out as parts nobody checked.
 */
function readResult(result: unknown, media: Media): unknown {
  if (result === undefined) return refuse()
  if (typeof result === 'string') return asText(result)
  if (!Array.isArray(result)) return result
  const looksLikeParts = result.some(item => typeof item === 'object' && item !== null && 'type' in item)
  return looksLikeParts ? result.map(item => readPart(item, media, true)) : asText(JSON.stringify(result))
}

const ROLES: readonly unknown[] = ['system', 'user', 'assistant', 'tool']

function readMessage(raw: unknown, media: Media): BridgeModelInputMessage {
  const message = dict(raw, ['role', 'content'])
  if (!ROLES.includes(message.role)) return refuse()
  const content = typeof message.content === 'string'
    ? message.content
    : list(message.content).map(part => (typeof part === 'string' ? { type: 'text', text: part } : readPart(part, media, false)))
  return { role: message.role as string, content } as BridgeModelInputMessage
}

function readTool(raw: unknown): BridgeModelToolDefinition {
  const tool = dict(raw, ['name', 'description', 'parameters', 'strict'])
  const { parameters } = tool
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) return refuse()
  const description = optional(tool.description, str)
  const strict = optional(tool.strict, flag)
  return {
    type: 'function',
    name: name(tool.name),
    ...(description !== undefined ? { description } : {}),
    parameters: parameters as Record<string, unknown>,
    ...(strict !== undefined ? { strict } : {}),
  }
}

export function readShareRequest(payload: unknown, bytes = utf8(JSON.stringify(payload)).byteLength): ShareRequest | null {
  try {
    const raw = dict(payload, MODEL_SHARE_STREAM_START_KEYS)
    const media: Media = { characters: 0, tokens: 0 }
    const messages = list(raw.messages).map(message => readMessage(message, media))
    if (messages.length === 0) return null
    const system = raw.system === undefined ? [] : typeof raw.system === 'string' ? [raw.system] : list(raw.system).map(str)
    const cap = raw.maxOutputTokens
    if (cap !== undefined && !(Number.isSafeInteger(cap) && (cap as number) > 0)) return null
    const thinkingTier = optional(raw.thinkingTier, name)
    return {
      row: name(raw.row),
      messages,
      system,
      tools: raw.tools === undefined ? [] : list(raw.tools).map(readTool),
      ...(cap !== undefined ? { maxOutputTokens: cap as number } : {}),
      ...(thinkingTier !== undefined ? { thinkingTier } : {}),
      bytes,
      estimatedInputTokens: Math.ceil(Math.max(0, bytes - media.characters) / TEXT_BYTES_PER_TOKEN) + media.tokens,
    }
  } catch (error) {
    if (error instanceof Unreadable) return null
    throw error
  }
}
