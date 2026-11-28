/**
 * Contract: Outbound half of model egress masking (F-39): a copy of a model
 * request payload with every rule's `match` replaced by its alias in the text
 * the provider will read. The input payload is never mutated; parts of it that
 * hold no hit are shared with the copy. Masked: message content (text, tool
 * calls and their arguments, tool results, thinking text), the system prompt,
 * the user / system context values, tool definitions (name, description and
 * every string and object key in the schema and examples), the body extension
 * and the tool-use context. Object keys are masked like values, except inside
 * a host replay envelope's `value`. A part is
 * judged by its `type` wherever it sits (a tool result's content too): an
 * image and redacted thinking are left whole, a thinking part's `signature`
 * is left as is (a host replay envelope's `value` text excepted, its signed
 * and encrypted members still whole), and a document is masked after decoding when its media type
 * is `text/*` (other documents, PDF included, are sent whole). Never masked:
 * `requestContext`, `model`, `providerId`. The egress guard catches what is
 * left; the base64 runs left whole are recorded in `opaqueBlobs`, so the guard
 * does not read binary data as text.
 *
 * Security: refused rather than sent (nothing is masked or sent): two object
 * keys that would mask to the same key (`MaskingResidualError`), and a
 * `text/*` document whose `data` / `document` field is not a base64 string of
 * UTF-8 text without NUL characters (`MaskingUndecodableError`); the guard
 * cannot see inside base64.
 */
import type {
  BridgeModelContentPart,
  BridgeModelInputMessage,
  BridgeModelRequestPayload,
  BridgeModelToolDefinition,
} from '../../browser/bridge/browserBridgeProtocol'
import type { CompiledMasking, MaskingHit } from './maskingRules'
import { MaskingResidualError, MaskingUndecodableError, opaqueBlobOf } from './egressGuard'
import { traceEntries, type ReplacementEntry } from './replacementTrace'
import { REASONING_REPLAY_PREFIX } from '../drivers/hostCallOptions'
import {
  findString,
  hostValueFromJs,
  hostValueToJs,
  isHostDict,
  parseHostJson,
  writeHostJson,
  type HostValue,
} from '../drivers/hostValue'

export type MaskingWhere = 'messages' | 'system' | 'tools' | 'extension'

/** Part types whose payload is opaque as a whole. */
const OPAQUE_PARTS: ReadonlySet<string> = new Set(['image', 'redacted_thinking'])
/** Fields of a part, by part type, that hold provider-signed or binary data. */
const OPAQUE_PART_FIELDS: Readonly<Record<string, ReadonlySet<string>>> = {
  thinking: new Set(['signature']),
  reasoning: new Set(['signature', 'encrypted_content', 'encryptedContent']),
}

/** Replay-envelope value fields a provider signed or encrypted: the reasoning
 *  text beside them is masked, these stay byte-exact. (F-39) */
const REPLAY_SIGNED_FIELDS: ReadonlySet<string> = new Set([
  'signature',
  'data',
  'encrypted_content',
  'encryptedContent',
])
/** Fields under an opaque part that carry its binary or signed data; only
 *  their base64 runs are exempt from the egress guard. Every other string of
 *  the part (a name, a title) stays scanned. */
const OPAQUE_DATA_FIELDS: ReadonlySet<string> = new Set([
  'data',
  'image',
  'document',
  'url',
  'signature',
  'encrypted_content',
  'encryptedContent',
])

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })
const UTF8_ENCODER = new TextEncoder()

function decodeBase64Text(data: string): string | undefined {
  try {
    const binary = atob(data)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const text = UTF8_DECODER.decode(bytes)
    // NUL bytes mean UTF-16/32 or binary: a keyword there would not match.
    return text.includes('\u0000') ? undefined : text
  } catch {
    return undefined
  }
}

function encodeBase64Text(text: string): string {
  const bytes = UTF8_ENCODER.encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

function mediaTypeOf(part: Record<string, unknown>): string {
  const value = part.mimeType ?? part.mime_type ?? part.media_type ?? part.mediaType
  return typeof value === 'string' ? value.toLowerCase() : ''
}

/** Masks strings for one payload and adds one `entries` item per replacement. */
export class PayloadMasker {
  /** `opaqueBlobs` receives the base64 runs this masker leaves whole, for the
   *  egress guard (`findEgressResidual`). */
  constructor(
    private readonly masking: CompiledMasking,
    readonly entries: ReplacementEntry[],
    readonly opaqueBlobs: Set<string> = new Set(),
  ) {}

  /** Records as left whole each base64 run under `value` held by an
   *  `OPAQUE_DATA_FIELDS` key, or `value` itself when `isData`; `key` is the
   *  field holding `value`. */
  private keepWhole(value: unknown, isData: boolean, key?: string): void {
    if (typeof value === 'string') {
      // A `url` field is data only as a data URL; any other URL stays scanned.
      const data = isData && (key !== 'url' || value.startsWith('data:'))
      const blob = data ? opaqueBlobOf(value) : undefined
      if (blob !== undefined) this.opaqueBlobs.add(blob)
    } else if (value instanceof Map) {
      for (const [k, item] of value) this.keepWhole(item, OPAQUE_DATA_FIELDS.has(k), k)
    } else if (Array.isArray(value)) {
      for (const item of value) this.keepWhole(item, isData, key)
    } else if (value && typeof value === 'object') {
      for (const [k, item] of Object.entries(value)) this.keepWhole(item, OPAQUE_DATA_FIELDS.has(k), k)
    }
  }

  text(value: string, where: string): string {
    const hits: MaskingHit[] = []
    const masked = this.masking.maskText(value, hit => hits.push(hit), false).text
    if (hits.length > 0) traceEntries('out', where, value, masked, hits, this.entries)
    return masked
  }

  /** Every string value and object key under `value`; parts by their type. */
  deep<T>(value: T, where: string): T {
    if (typeof value === 'string') return this.text(value, where) as T
    if (Array.isArray(value)) {
      let changed = false
      const out = value.map(item => {
        const next = this.deep(item, where)
        if (next !== item) changed = true
        return next
      })
      return (changed ? out : value) as T
    }
    if (value && typeof value === 'object') return this.object(value as Record<string, unknown>, where) as T
    return value
  }

  private object(value: Record<string, unknown>, where: string): Record<string, unknown> {
    const type = typeof value.type === 'string' ? value.type : undefined
    if (type !== undefined && OPAQUE_PARTS.has(type)) {
      this.keepWhole(value, false)
      return value
    }
    if (type === 'document') return this.document(value, where)
    const keep = type !== undefined ? OPAQUE_PART_FIELDS[type] : undefined
    let changed = false
    const out: Record<string, unknown> = {}
    const sourceKey = new Map<string, string>()
    for (const [key, item] of Object.entries(value)) {
      const nextKey = this.text(key, where)
      const next = keep?.has(key) ? this.opaqueField(item, where) : this.deep(item, where)
      if (nextKey !== key || next !== item) changed = true
      // Two keys that mask to one would merge and lose a value: refuse.
      const earlier = sourceKey.get(nextKey)
      if (earlier !== undefined) {
        const rule = this.masking.residualIn(key) ?? this.masking.residualIn(earlier) ?? 0
        throw new MaskingResidualError({ where, rule })
      }
      sourceKey.set(nextKey, key)
      out[nextKey] = next
    }
    return changed ? out : value
  }

  /**
   * A provider-signed field is left as is, except a host replay envelope
   * (`velloc-replay-v1:{…}`): its `value` is reasoning text the provider will
   * read, so its text is masked while the signatures and encrypted blobs it
   * carries stay byte-exact; `provider`, `model` and `field` are kept so the
   * envelope still matches its target. An envelope that is not JSON is left
   * whole for the egress guard to judge.
   */
  private opaqueField(item: unknown, where: string): unknown {
    if (typeof item !== 'string' || !item.startsWith(REASONING_REPLAY_PREFIX)) {
      this.keepWhole(item, true)
      return item
    }
    const envelope = parseHostJson(item.slice(REASONING_REPLAY_PREFIX.length))
    if (!isHostDict(envelope) || !envelope.has('value')) return item
    const value = envelope.get('value') as HostValue
    const masked = this.replayValue(value, where)
    if (masked === value) return item
    const out = new Map(envelope)
    out.set('value', masked)
    return REASONING_REPLAY_PREFIX + writeHostJson(out)
  }

  /** A replay value with its reasoning text masked; signed or encrypted
   *  members and object keys stay as they are. Opaque parts stay whole and
   *  text documents are masked inside their base64, as elsewhere. */
  private replayValue(value: HostValue, where: string): HostValue {
    if (typeof value === 'string') return this.text(value, where)
    if (isHostDict(value)) {
      const type = findString(value, 'type')
      if (type !== undefined && OPAQUE_PARTS.has(type)) {
        this.keepWhole(value, false)
        return value
      }
      if (type === 'document') {
        const part = hostValueToJs(value) as Record<string, unknown>
        const masked = this.document(part, where)
        return masked === part ? value : (hostValueFromJs(masked) ?? value)
      }
    }
    if (Array.isArray(value)) {
      let changed = false
      const out = value.map(item => {
        const next = this.replayValue(item, where)
        if (next !== item) changed = true
        return next
      })
      return changed ? out : value
    }
    if (isHostDict(value)) {
      let out: Map<string, HostValue> | undefined
      for (const [key, item] of value) {
        if (REPLAY_SIGNED_FIELDS.has(key)) {
          this.keepWhole(item, true)
          continue
        }
        const next = this.replayValue(item, where)
        if (next !== item) {
          out ??= new Map(value)
          out.set(key, next)
        }
      }
      return out ?? value
    }
    return value
  }

  /** A `text/*` document is masked inside its base64; any other is left whole.
   *  Throws `MaskingUndecodableError` when its data is not base64 UTF-8 text. */
  private document(value: Record<string, unknown>, where: string): Record<string, unknown> {
    if (!mediaTypeOf(value).startsWith('text/')) {
      this.keepWhole(value, false)
      return value
    }
    let out: Record<string, unknown> | undefined
    for (const field of ['data', 'document'] as const) {
      if (!(field in value) || value[field] === undefined) continue
      const data = value[field]
      const text = typeof data === 'string' ? decodeBase64Text(data) : undefined
      if (text === undefined) throw new MaskingUndecodableError(where)
      const masked = this.text(text, where)
      const sent = masked !== text ? encodeBase64Text(masked) : data
      if (sent !== data) {
        out ??= { ...value }
        out[field] = sent
      }
      this.keepWhole(sent, true)
    }
    return out ?? value
  }
}

function maskContent(
  masker: PayloadMasker,
  content: string | BridgeModelContentPart[] | undefined,
): string | BridgeModelContentPart[] | undefined {
  if (typeof content === 'string') return masker.text(content, 'messages')
  if (!Array.isArray(content)) return content
  return masker.deep(content, 'messages')
}

function maskMessage(masker: PayloadMasker, message: BridgeModelInputMessage): BridgeModelInputMessage {
  let out: BridgeModelInputMessage | undefined
  if (message.content !== undefined) {
    const content = maskContent(masker, message.content)
    if (content !== message.content) out = { ...message, content }
  }
  if (message.message && message.message.content !== undefined) {
    const content = maskContent(masker, message.message.content)
    if (content !== message.message.content) {
      out = { ...(out ?? message), message: { ...message.message, content } }
    }
  }
  return out ?? message
}

function maskTool(masker: PayloadMasker, tool: BridgeModelToolDefinition): BridgeModelToolDefinition {
  const { type: _type, strict: _strict, ...prose } = tool
  const masked = masker.deep(prose, 'tools')
  return masked === prose ? tool : { ...tool, ...masked }
}

/** `payload` with the rules applied; `payload` itself is unchanged. */
export function maskPayload(
  payload: BridgeModelRequestPayload,
  masker: PayloadMasker,
): BridgeModelRequestPayload {
  const out: BridgeModelRequestPayload = { ...payload }
  out.messages = payload.messages.map(message => maskMessage(masker, message))
  if (payload.systemPrompt !== undefined) out.systemPrompt = masker.deep(payload.systemPrompt, 'system')
  if (payload.userContext) out.userContext = masker.deep(payload.userContext, 'system')
  if (payload.systemContext) out.systemContext = masker.deep(payload.systemContext, 'system')
  if (payload.tools) out.tools = payload.tools.map(tool => maskTool(masker, tool))
  if (payload.providerBodyExtension) out.providerBodyExtension = masker.deep(payload.providerBodyExtension, 'extension')
  if (payload.toolUseContext) out.toolUseContext = masker.deep(payload.toolUseContext, 'extension')
  return out
}
