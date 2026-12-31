import { describe, expect, it } from 'vitest'

import { documentTokens } from '../../../browser/modelShare/sharer/documentTokens'
import { readShareRequest } from '../../../browser/modelShare/sharer/requestReader'
import { replyBytes } from '../../../browser/modelShare/bill/replySize'
import { readFailure, restoreSignatures, shareChunk } from '../../../browser/modelShare/sharer/replyFilter'
import { buildHostPrompt, buildHostRequest, encodeReasoningReplaySignature } from '../../../models/drivers/hostCallOptions'

const read = (content: unknown, patch: object = {}) =>
  readShareRequest({ row: 'r', messages: [{ role: 'user', content }], ...patch })
const PNG = 'iVBORw0KGgo='
const ORIGIN = { providerId: 'acme', modelId: 'acme-large-2031' }

describe('reading a request', () => {
  it('builds the parts again from what it knows', () => {
    expect(read([
      { type: 'text', text: 'a' },
      { type: 'image', image: `data:image/jpeg;base64,${PNG}` },
      { type: 'document', data: PNG },
    ])!.messages[0]!.content).toEqual([
      { type: 'text', text: 'a' },
      { type: 'image', image: PNG, mimeType: 'image/jpeg' },
      { type: 'document', data: PNG, mimeType: 'application/pdf' },
    ])
    const tools = [
      { type: 'tool-call', toolCallId: 'c', toolName: 'Read', args: { path: 'a' } },
      { type: 'thinking', thinking: 'hm', signature: 's' },
      { type: 'redacted_thinking', data: 'x' },
    ]
    expect(read(tools)!.messages[0]!.content).toEqual(tools)
  })

  it.each([
    ['an image address', [{ type: 'image', image: 'https://intranet.example/x.png' }]],
    ['an image address inside a tool result', [{ type: 'tool-result', toolCallId: 'c', result: [{ type: 'image', image: 'http://10.0.0.1/' }] }]],
    ['an image of another type', [{ type: 'image', image: PNG, mimeType: 'image/svg+xml' }]],
    ['a field it does not know', [{ type: 'text', text: 'a', cache_control: { type: 'ephemeral' } }]],
    ['a part it does not know', [{ type: 'file', url: 'file:///c:/x' }]],
    ['a tool call inside a tool result', [{ type: 'tool-result', toolCallId: 'c', result: [{ type: 'tool-call', toolCallId: 'd', toolName: 'x', args: {} }] }]],
    ['content that is not a list', { type: 'text', text: 'a' }],
  ])('refuses %s', (_what, content) => {
    expect(read(content)).toBeNull()
  })

  it('refuses unknown fields and wrong values at the top', () => {
    for (const patch of [
      { providerId: 'x' }, { maxOutputTokens: 0 }, { maxOutputTokens: 1.5 }, { system: 5 }, { row: '' }, { messages: [] },
      { messages: [{ role: 'root', content: 'a' }] }, { messages: [{ role: 'user', content: 'a', name: 'b' }] },
      { tools: [{ name: 'a', parameters: {}, type: 'web_search' }] }, { tools: [{ name: 'a' }] },
    ]) expect(read('a', patch), JSON.stringify(patch)).toBeNull()
    for (const other of [null, 'x', [], 5]) expect(readShareRequest(other)).toBeNull()
  })

  it.each([
    ['any other list', [1, { a: 2 }], '[1,{"a":2}]'],
    ['a string', 'done', 'done'],
    ['a string that spells out parts', '[{"type":"image","image":"http://10.0.0.1/x"}]', '[{"type":"image","image":"http://10.0.0.1/x"}]'],
  ])('hands on %s in a tool result as text, also past the model path\u2019s own reading', (_what, result, text) => {
    const { messages } = read([{ type: 'tool-result', toolCallId: 'c', toolName: 'Read', result }])!
    expect((messages[0]!.content as { result: unknown }[])[0]!.result).toEqual([{ type: 'text', text }])
    const prompt = buildHostPrompt(buildHostRequest({ messages, model: 'm', providerId: 'acme' } as never))
    const plain = (value: unknown): unknown =>
      value instanceof Map ? Object.fromEntries(Array.from(value, ([key, item]) => [key, plain(item)])) : Array.isArray(value) ? value.map(plain) : value
    expect(JSON.stringify(plain(prompt))).not.toContain('"type":"image"')
    expect(JSON.stringify(plain(prompt))).toContain(JSON.stringify({ type: 'text', text }))
  })

  it('estimates text by its bytes and media by what providers count', () => {
    const plain = read('')!.estimatedInputTokens
    expect(read('\u4f60'.repeat(1000))!.estimatedInputTokens - plain).toBe(1000)
    const image = read([{ type: 'image', image: 'A'.repeat(400_000) }])!.estimatedInputTokens
    expect(image).toBeGreaterThan(2000)
    expect(image).toBeLessThan(2100)
  })
})

describe('what a document is taken for', () => {
  const pdf = (text: string): number => documentTokens(btoa(`%PDF-1.7\n${text}`), 'application/pdf')
  const page = '<< /Type /Page /Parent 1 0 R >>\n'

  it('is by its pages when a PDF has many small ones', () => {
    expect(pdf(page.repeat(40))).toBe(120_000)
    expect(pdf(`<< /Type /Pages /Kids [2 0 R] /Count 90 >>\n${page}`)).toBe(270_000)
    expect(pdf(`<< /Count 7 /Type /Pages >>\n${page}`)).toBe(21_000)
  })

  it('is by its pages also when it is large, for no less than a small part of its size', () => {
    expect(pdf(page.repeat(20) + 'x'.repeat(600_000))).toBe(60_000)
    expect(pdf(page + 'x'.repeat(600_000))).toBeGreaterThan(50_000)
  })

  it('is by more of its size when it shows no page', () => {
    expect(pdf('x'.repeat(600_000))).toBeGreaterThan(100_000)
  })

  it('takes a count from the page tree alone', () => {
    expect(pdf(`<< /Type /Outlines /Count 900 >> << /Type /Pages /Count 5 >> << /Count 800 >>\n${page}`)).toBe(15_000)
  })

  it.each(['/Count 111111 ', '/Type/Pages ', '/Type /Pages /Count 1 '])('takes no longer for one that is full of %s', text => {
    const data = btoa(text.repeat(Math.floor(3_000_000 / text.length)))
    const before = performance.now()
    documentTokens(data, 'application/pdf')
    expect(performance.now() - before).toBeLessThan(2_000)
  })

  it('is never less than text of its size when it is text', () => {
    expect(documentTokens('A'.repeat(400_000), 'text/plain')).toBe(100_000)
    expect(documentTokens('AAAA', 'text/plain')).toBe(2_000)
    expect(documentTokens('*'.repeat(400), 'application/pdf')).toBe(2_000)
  })
})

describe('what of a reply is passed on', () => {
  it('names the row in place of the model and drops what else the provider said', () => {
    expect(shareChunk({ type: 'message_start', message: { id: 'msg', model: 'acme-large-2031', usage: { input_tokens: 5 } }, route: 'x' } as never, 'r1', ORIGIN))
      .toEqual({
        type: 'message_start',
        message: { model: 'r1', usage: { input_tokens: 5, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
      })
    expect(shareChunk({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_details: { a: 'acme' } } } as never, 'r1', ORIGIN))
      .toMatchObject({ delta: { stop_reason: 'tool_use' } })
    expect(shareChunk({ type: 'provider_note', text: 'acme' } as never, 'r1', ORIGIN)).toBeNull()
  })

  it('says nothing of why a reply stopped when the provider did not', () => {
    expect(shareChunk({ type: 'message_delta', usage: { output_tokens: 4 } } as never, 'r1', ORIGIN)).toMatchObject({ delta: {}, usage: { output_tokens: 4 } })
    expect(shareChunk({ type: 'message_delta', usage: {} } as never, 'r1', ORIGIN)).not.toHaveProperty('delta.stop_reason')
  })

  it('names neither provider nor model in a replay signature, and gives the provider its own back', () => {
    const made = encodeReasoningReplaySignature('acme', 'acme-large-2031', new Map([['field', 'reasoning_content'], ['value', 'hm']]))!
    const signed = (signature: string) =>
      shareChunk({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature } } as never, 'r1', ORIGIN)
    const shared = (signed(made) as { delta: { signature: string } }).delta.signature
    expect(shared).not.toContain('acme')
    const back = (signature: string, row = 'r1') =>
      restoreSignatures([{ role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature }] }] as never, ORIGIN, row)[0]!.content
    expect(back(shared)).toEqual([{ type: 'thinking', thinking: 'hm', signature: made }])
    expect(back(shared, 'r2')).toEqual([{ type: 'thinking', thinking: 'hm' }])
    expect(back(made)).toEqual([{ type: 'thinking', thinking: 'hm' }])
    expect([signed('opaque'), back('opaque')]).toMatchObject([{ delta: { signature: 'opaque' } }, [{ signature: 'opaque' }]])
  })

  it('is measured in bytes, so text in any language weighs what it costs', () => {
    expect(replyBytes({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '\u4f60\u597d' } })).toBe(6)
  })

  it.each([
    [401, 'invalid api key', 'provider_refused'],
    [403, 'forbidden', 'provider_refused'],
    [402, 'insufficient credits', 'provider_refused'],
    [429, 'rate limit exceeded', 'provider_busy'],
    [400, 'prompt is too long: 300000 tokens > 200000 maximum', 'context_too_long'],
    [422, 'field x is wrong', 'request_rejected'],
    [400, 'bad request', 'request_rejected'],
    [400, 'Repetitive tool calls detected in the conversation history', 'request_rejected'],
    [503, 'service unavailable', 'provider_failed'],
  ])('says of a %i only its kind', (httpStatus, message, code) => {
    const { chunk } = readFailure({ type: 'provider_error', message: `acme: ${message}`, httpStatus } as never)
    expect(chunk.error.code).toBe(code)
    expect(JSON.stringify(chunk)).not.toContain('acme')
  })
})
