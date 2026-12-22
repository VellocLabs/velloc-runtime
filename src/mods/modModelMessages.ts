/**
 * The conversation half of `$.model.complete` (F-25): a prompt given as
 * messages, the tools offered with it, and the conversation it goes on from.
 * Checks each, and spells them as the one text a hook reads. Pure.
 */

/** The most JSON, in UTF-8 bytes, a request's messages or its tools hold. */
export const MODEL_MESSAGES_MAX_BYTES = 3.5 * 1_048_576
const BLOCK_TYPES: ReadonlySet<string> = new Set(['text', 'image', 'document', 'tool_use', 'tool_result', 'thinking', 'redacted_thinking'])
const IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
const TOOL_NAME = /^[A-Za-z0-9_-]{1,128}$/

export type ModelApiBlock = { type: string; [field: string]: unknown }
export type ModelApiMessage = { role: 'user' | 'assistant'; content: ModelApiBlock[] }
export type ModelRequestTool = { name: string; description: string; inputSchema: Record<string, unknown> }
/** The conversation a request goes on from: the session's own, up to a row. */
export type ModelFrom = { upTo?: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function refuse(what: string): never {
  throw new TypeError(`$.model.complete: ${what}`)
}

function checkSize(value: unknown, field: string): void {
  if (new TextEncoder().encode(JSON.stringify(value)).length > MODEL_MESSAGES_MAX_BYTES) {
    refuse(`request.${field} is over ${MODEL_MESSAGES_MAX_BYTES} bytes`)
  }
}

/** Whether a prompt list holds messages, not blocks of text. */
export function isMessageList(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0 && value.every(each => isRecord(each) && 'role' in each)
}

/** Media as a transcript row holds it, which `$.session.messages` hands over:
 *  the bytes and their type on the block itself. */
export function storedMedia(block: Record<string, unknown>): { data: unknown; media_type: unknown } | null {
  return block.source === undefined && block.mimeType !== undefined
    ? { data: block.image ?? block.data, media_type: block.mimeType }
    : null
}

function checkMedia(type: 'image' | 'document', block: Record<string, unknown>, where: string): void {
  const stored = storedMedia(block)
  const { source } = block
  const kind = isRecord(source) ? source.type : undefined
  if (kind === 'base64' || stored) {
    const { data, media_type } = stored ?? (source as Record<string, unknown>)
    // Checked, so no address passes for bytes: a provider would fetch it.
    if (typeof data !== 'string' || !BASE64.test(data)) refuse(`${where} holds no base64 data`)
    if (typeof media_type !== 'string' || (type === 'image' && !IMAGE_TYPES.has(media_type))) {
      refuse(`${where} needs a media_type${type === 'image' ? `, one of ${[...IMAGE_TYPES].join(', ')}` : ''}`)
    }
    return
  }
  if (type === 'image') refuse(`${where}.source must be { type: "base64", media_type, data }`)
  const { data, content } = (source ?? {}) as Record<string, unknown>
  if (kind === 'text' && typeof data === 'string') return
  if (kind === 'content' && typeof content === 'string') return
  if (kind === 'content' && Array.isArray(content)) return content.forEach((part, i) => void checkBlock(part, `${where}.source.content[${i}]`))
  refuse(`${where}.source must hold base64, text or content`)
}

function checkBlock(block: unknown, where: string): ModelApiBlock {
  if (!isRecord(block) || typeof block.type !== 'string') refuse(`${where} must be a block with a type`)
  const { type, source, content } = block
  if (!BLOCK_TYPES.has(type)) refuse(`${where} is a ${JSON.stringify(type)} block; a message holds ${[...BLOCK_TYPES].join(', ')}`)
  if ((type === 'image' || type === 'document') && isRecord(source) && (source.type === 'url' || source.type === 'file')) {
    refuse(`${where} names its media by ${source.type === 'url' ? 'URL' : 'file id'}; send the bytes`)
  }
  if (type === 'image' || type === 'document') checkMedia(type, block, where)
  if (type === 'text' && typeof block.text !== 'string') refuse(`${where}.text must be a string`)
  if (type === 'tool_use' && !(typeof block.id === 'string' && typeof block.name === 'string')) refuse(`${where} needs an id and a name`)
  if (type === 'tool_result') {
    if (typeof block.tool_use_id !== 'string') refuse(`${where} needs a tool_use_id`)
    if (Array.isArray(content)) content.forEach((part, i) => checkBlock(part, `${where}.content[${i}]`))
  }
  return block as ModelApiBlock
}

/** The checked messages: the first and the last are the user's. */
export function checkMessages(value: unknown, field: string): ModelApiMessage[] {
  if (!isMessageList(value)) refuse(`request.${field} must be a non-empty list of messages`)
  const messages = value.map((each, i): ModelApiMessage => {
    const { role, content } = each as Record<string, unknown>
    if (role !== 'user' && role !== 'assistant') refuse(`request.${field}[${i}].role must be "user" or "assistant"`)
    if (typeof content === 'string') return { role, content: [{ type: 'text', text: content }] }
    if (!Array.isArray(content) || content.length === 0) refuse(`request.${field}[${i}].content must be a string or a non-empty list of blocks`)
    return { role, content: content.map((block, j) => checkBlock(block, `request.${field}[${i}].content[${j}]`)) }
  })
  if (messages[0]!.role !== 'user' || messages.at(-1)!.role !== 'user') refuse(`request.${field} must open and close with a user message`)
  checkSize(messages, field)
  return messages
}

/** The checked tools of a request. */
export function checkRequestTools(value: unknown): ModelRequestTool[] {
  if (!Array.isArray(value)) refuse('request.tools must be a list of { name, description, inputSchema }')
  const tools = value.map((tool, i): ModelRequestTool => {
    if (!isRecord(tool)) refuse(`request.tools[${i}] must be { name, description, inputSchema }`)
    const { name, description, inputSchema } = tool
    if (typeof name !== 'string' || !TOOL_NAME.test(name)) refuse(`request.tools[${i}].name must be letters, digits, "_" or "-"`)
    if (typeof description !== 'string') refuse(`request.tools[${i}].description must be a string`)
    if (!isRecord(inputSchema)) refuse(`request.tools[${i}].inputSchema must be a JSON schema object`)
    return { name, description, inputSchema }
  })
  if (new Set(tools.map(tool => tool.name)).size !== tools.length) refuse('request.tools names a tool twice')
  checkSize(tools, 'tools')
  return tools
}

/** The checked `from`. Only the session's own conversation is read. */
export function checkFrom(value: unknown): ModelFrom {
  if (!isRecord(value)) refuse('request.from must be { upTo? }')
  if (value.agentId !== undefined) {
    const error = new Error("$.model.complete: request.from.agentId is not supported; only the session's own conversation can be continued")
    error.name = 'NotSupportedError'
    throw error
  }
  if (value.upTo !== undefined && (typeof value.upTo !== 'string' || value.upTo === '')) refuse("request.from.upTo must be a row's uuid")
  return typeof value.upTo === 'string' ? { upTo: value.upTo } : {}
}

function blockText(block: ModelApiBlock): string {
  if (typeof block.text === 'string') return block.text
  if (typeof block.thinking === 'string') return block.thinking
  if (block.type === 'tool_use') return `${String(block.name)} ${JSON.stringify(block.input ?? {})}`
  if (block.type === 'tool_result') {
    if (typeof block.content === 'string') return block.content
    return Array.isArray(block.content) ? block.content.map(part => blockText(part as ModelApiBlock)).filter(Boolean).join('\n') : ''
  }
  if (block.type === 'image') return ''
  if (block.type === 'document') {
    const source = isRecord(block.source) ? block.source : {}
    const words = [block.title, block.context, source.type === 'text' ? source.data : undefined]
    if (Array.isArray(source.content)) words.push(...source.content.map(part => blockText(part as ModelApiBlock)))
    else words.push(source.content)
    return words.filter((word): word is string => typeof word === 'string' && word !== '').join('\n')
  }
  return JSON.stringify(block)
}

/** The tools' text: what opens `prompt` for a request that offers some. */
export function toolsText(tools: readonly ModelRequestTool[]): string {
  return tools.map(tool => `${tool.name}: ${tool.description}\n${JSON.stringify(tool.inputSchema)}\n`).join('')
}

/** Every word of the messages, in order. */
export function messagesText(messages: readonly ModelApiMessage[]): string {
  return messages.flatMap(message => message.content.map(blockText)).filter(text => text !== '').join('\n')
}

/**
 * What to send for `prompt` as it reached core. A prompt that still says what
 * the tools and messages do sends them as they stand. One a hook rewrote is
 * sent as it reads, as one user message, with the tools while it still opens
 * with their text: no word the hook took out goes on.
 */
export function sendableConversation(
  prompt: string,
  messages: readonly ModelApiMessage[],
  tools: readonly ModelRequestTool[],
): { messages: ModelApiMessage[]; tools: ModelRequestTool[] } {
  const offered = toolsText(tools)
  const opens = prompt.startsWith(offered)
  const said = opens ? prompt.slice(offered.length) : prompt
  if (opens && said === messagesText(messages)) return { messages: [...messages], tools: [...tools] }
  return { messages: [{ role: 'user', content: [{ type: 'text', text: said }] }], tools: opens ? [...tools] : [] }
}

/** The text blocks of a reply joined: what `text` says beside `content`. */
export function contentText(content: readonly ModelApiBlock[]): string {
  return content.map(block => (block.type === 'text' && typeof block.text === 'string' ? block.text : '')).join('')
}

/** A result whose `text` a hook changed apart from its `content`: the blocks
 *  give way to that text. */
export function settledCompletion(value: unknown): unknown {
  if (!isRecord(value) || value.isAnswered !== true || !Array.isArray(value.content)) return value
  if (typeof value.text === 'string' && contentText(value.content as ModelApiBlock[]) === value.text) return value
  return { ...value, content: [{ type: 'text', text: String(value.text ?? '') }] }
}
