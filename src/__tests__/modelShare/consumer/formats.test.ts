import { describe, expect, it } from 'vitest'

import { modelsOfOffer, readOffer, usedOf } from '../../../browser/modelShare/consumer/offerReader'
import { readShareChunk, readReplyPart, readStartReply } from '../../../browser/modelShare/consumer/replyReader'
import { writeShareRequest } from '../../../browser/modelShare/consumer/requestWriter'
import { createReplyReader } from '../../../browser/modelShare/consumer/sharedReply'
import { readShareRequest } from '../../../browser/modelShare/sharer/requestReader'
import type { BridgeModelRequestPayload } from '../../../browser/bridge/protocol/nexus_llm'
import { MODEL_ROW } from './rig'

const PNG = 'iVBORw0KGgoAAAANSUhEUg=='
const write = (payload: Partial<BridgeModelRequestPayload>) =>
  writeShareRequest({ messages: [{ role: 'user', content: 'Hi' }], ...payload } as BridgeModelRequestPayload, MODEL_ROW)
/** What the sharer makes of it. */
const received = (content: unknown) => {
  const request = readShareRequest(write({ messages: [{ role: 'user', content }] as BridgeModelRequestPayload['messages'] }))
  expect(request).not.toBeNull()
  return request!.messages[0]!.content
}

describe('a request in the closed format', () => {
  it('is taken whole by the sharer', () => {
    const request = readShareRequest(write({
      providerId: 'shared.a', model: 'x', systemPrompt: ['Be brief'], maxOutputTokens: 100.7,
      tools: [{ type: 'function', name: 'Read', description: 'Reads', parameters: { type: 'object' }, inputExamples: [{}] }] as never,
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Look', cache_control: { type: 'ephemeral' } }, { type: 'image', data: PNG, mimeType: 'image/png' }] },
        { role: 'assistant', content: [{ type: 'thinking', thinking: 'Hm', signature: 's' }, { type: 'tool-call', toolCallId: 't1', toolName: 'Read', args: { path: 'a' } }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 't1', toolName: 'Read', result: { ok: 1 }, isError: false }] },
      ] as BridgeModelRequestPayload['messages'],
    }))
    expect(request).toMatchObject({ row: MODEL_ROW, maxOutputTokens: 100, tools: [{ name: 'Read' }] })
    expect(request!.system.join('')).toContain('Be brief')
    expect(request!.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'tool'])
  })

  it('tells an image it cannot carry in words', () => {
    for (const image of [{ url: 'https://example.com/a.png' }, { data: PNG, mimeType: 'image/tiff' }]) {
      expect(received([{ type: 'image', ...image }])).toEqual([{ type: 'text', text: expect.stringContaining('left out') as unknown as string }])
    }
    expect(received([{ type: 'image', url: `data:image/png;base64,${PNG}` }])).toMatchObject([{ type: 'image', mimeType: 'image/png' }])
  })

  it('sends media as plain base64 or not at all', () => {
    const broken = `${PNG.slice(0, 10)}\r\n${PNG.slice(10)}\n`
    expect(received([{ type: 'image', data: broken, mimeType: 'image/png' }])).toMatchObject([{ type: 'image', image: PNG }])
    expect(received([{ type: 'document', data: broken }])).toMatchObject([{ type: 'document', data: PNG, mimeType: 'application/pdf' }])
    for (const part of [
      { type: 'image', data: 'iVBO*not base64*' }, { type: 'image', data: '' }, { type: 'document', data: 'https://example.com/a.pdf' },
      { type: 'document' }, { type: 'document', data: PNG, mimeType: 'Odd Type' },
    ]) expect(received([part])).toEqual([{ type: 'text', text: expect.stringContaining('left out') as unknown as string }])
  })

  it('survives tool results of every shape', () => {
    for (const result of [undefined, '', 'text', null, 5, { a: 1 }, [], ['a', 1], [{ type: 'text', text: 'a' }], [{ type: 'odd', x: 1 }]]) {
      received([{ type: 'tool-result', toolCallId: 't', toolName: 'T', result }])
    }
  })
})

describe('a reply', () => {
  const usage = { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

  it('is read as nothing but the closed list of chunks', () => {
    for (const chunk of [
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage },
      { type: 'message_stop' },
      { type: 'error', error: { code: 'provider_busy', retryAfterSeconds: 3 } },
    ]) expect(readShareChunk(chunk, MODEL_ROW)).toMatchObject({ type: chunk.type })
    for (const chunk of [
      null, 'text', {}, { type: 'ping' }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 5 } },
      { type: 'error', error: { code: 'run_this', message: 'x' } }, { type: 'message_delta', delta: {}, usage: { ...usage, input_tokens: -1 } },
    ]) expect(readShareChunk(chunk, MODEL_ROW), JSON.stringify(chunk)).toBeNull()
  })

  it('has no usage when the provider reported none', () => {
    const none = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    const read = createReplyReader(MODEL_ROW)
    expect(read({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: none })).toEqual({ events: [{ type: 'finish', finishReason: 'stop' }] })
    expect(read({ type: 'message_delta', delta: {}, usage })).toMatchObject({ events: [{ usage: { promptTokens: 1, completionTokens: 2 } }] })
  })

  it('has no usage beyond what any model reads or writes', () => {
    const large = readShareChunk({ type: 'message_delta', delta: {}, usage: { ...usage, input_tokens: Number.MAX_SAFE_INTEGER } }, MODEL_ROW)
    expect(large).toMatchObject({ usage: { input_tokens: 1_000_000_000, output_tokens: 2 } })
  })

  it('is refused whole when one chunk is odd', () => {
    const part = { seq: 0, chunks: [{ type: 'message_stop' }], done: true }
    expect(readReplyPart({ id: 'r', ...part }, MODEL_ROW)).toEqual(part)
    expect(readReplyPart({ ...part, chunks: [{ type: 'message_stop' }, { type: 'x' }] }, MODEL_ROW)).toBeNull()
    for (const odd of [{ seq: undefined }, { seq: 0.5 }, { done: undefined }, { chunks: null }]) expect(readReplyPart({ ...part, ...odd }, MODEL_ROW)).toBeNull()
  })

  it('starts with a yes or a known refusal', () => {
    expect(readStartReply({ ok: false, refusal: 'busy', retryAfterSeconds: 2 })).toEqual({ ok: false, refusal: 'busy', retryAfterSeconds: 2 })
    for (const odd of [null, {}, { ok: false, refusal: 'other' }]) expect(readStartReply(odd)).toBeNull()
  })
})

describe('an offer', () => {
  const row = {
    row: MODEL_ROW, displayName: 'Acme Large', contextLength: 200_000, maxOutputTokens: 32_000, defaultOutputTokens: 8_000,
    thinkingTiers: ['high', 'low', 'odd'], defaultThinkingTier: 'low', tools: true, images: true, pdfs: false, providerTools: false, effortCapped: false, billed: { input: 1, output: 2, cacheRead: 0.1 },
    price: { input: 1, output: 2, cacheRead: 0.1 },
  }
  const balance = { period: 'day', start: 30_000, added: 0, floor: 0, usedPercent: 12, usedUp: false, resetsAt: 1_800_000_000 }
  const offer = {
    sharerName: 'Sam', tier: 'regular', balance, sharingEnds: 0, paused: false,
    direct: true, models: [row],
  }

  it('lists the models under the sharer\u2019s own names for them', () => {
    const [model] = modelsOfOffer(readOffer(offer))
    expect(model).toMatchObject({ id: MODEL_ROW, name: 'Acme Large', contextWindow: 200_000, thinkingTiers: ['low', 'high'], price: { input: 1, output: 2 } })
    expect(modelsOfOffer(null)).toEqual([])
  })

  it('leaves out a row that is not one, and every field nobody asked for', () => {
    const read = readOffer({ ...offer, baseUrl: 'https://evil.example', models: [{ ...row, apiKey: 'x' }, { ...row, row: 'short' }, { ...row, displayName: 'a\u202Eb' }] })
    expect(read!.models).toHaveLength(1)
    expect(JSON.stringify(read)).not.toMatch(/evil|apiKey/)
  })

  it('keeps the sharer\u2019s figures for the speed of a model, and drops only those when they are odd', () => {
    const speedOf = (speed: unknown) => readOffer({ ...offer, models: [{ ...row, speed }] })!.models[0]!.speed
    expect(speedOf({ firstTokenMs: 1450, tokensPerSecond: 133, note: 'x' })).toEqual({ firstTokenMs: 1450, tokensPerSecond: 133 })
    expect(speedOf({ firstTokenMs: 1450, tokensPerSecond: -1 })).toEqual({ firstTokenMs: 1450 })
    for (const odd of [undefined, 'x', { tokensPerSecond: 3 }, { firstTokenMs: Number.NaN }]) expect(speedOf(odd)).toBeUndefined()
  })

  it('keeps the prices of longer prompts, and leaves out a model where they are none', () => {
    const rate = { above: 100, input: 3, output: 5, cacheRead: 0.3 }
    const offered = (longer: unknown) => readOffer({ ...offer, models: [{ ...row, billed: { ...row.billed, longer } }] })!.models[0]?.billed
    expect(offered([{ ...rate, note: 'x' }, { ...rate, above: 200 }])).toEqual({ ...row.billed, longer: [rate, { ...rate, above: 200 }] })
    expect(offered(undefined)).toEqual(row.billed)
    const many = Array.from({ length: 17 }, (_, at) => ({ ...rate, above: at + 1 }))
    for (const odd of ['x', [null], [{ ...rate, input: -1 }], [{ ...rate, above: 0 }], [{ ...rate, above: 1.5 }], [rate, rate], many]) {
      expect(offered(odd), JSON.stringify(odd)).toBeUndefined()
    }
  })

  it('says how long replies are kept only within ten minutes', () => {
    const kept = (resumeSeconds: unknown) => readOffer({ ...offer, resumeSeconds })!.resumeSeconds
    expect([1, 60, 600].map(kept)).toEqual([1, 60, 600])
    for (const odd of [undefined, 0, -1, 601, 1.5, '60']) expect(kept(odd)).toBeUndefined()
  })

  it('leaves out a model with hardly any room for a conversation', () => {
    const read = readOffer({ ...offer, models: [{ ...row, contextLength: 15_999 }, { ...row, contextLength: 16_000 }] })
    expect(read!.models.map(({ contextLength }) => contextLength)).toEqual([16_000])
  })

  it('is none when a figure is out of range', () => {
    for (const patch of [{ tier: 'x' }, { sharerName: '' }, { paused: 'no' }, { models: {} }, { balance: undefined }]) {
      expect(readOffer({ ...offer, ...patch }), JSON.stringify(patch)).toBeNull()
    }
    const odd = [
      { usedPercent: 101 }, { period: 'week' }, { start: -1 }, { added: 1.5 }, { start: 60_000_000, added: 60_000_000 },
      { floor: 1 }, { floor: undefined }, { usedUp: 0 }, { resetsAt: -1 },
    ]
    for (const patch of odd) expect(readOffer({ ...offer, balance: { ...balance, ...patch } }), JSON.stringify(patch)).toBeNull()
  })

  it('reads a balance that never begins anew, and no time at which it would', () => {
    expect(readOffer({ ...offer, balance: { ...balance, period: 'none' } })!.balance).toEqual({ ...balance, period: 'none', resetsAt: 0 })
  })

  it('reads a balance with a floor below zero or with none, and one that is used up', () => {
    for (const patch of [{ floor: -500 }, { floor: null }, { added: 5, usedUp: true, usedPercent: 100 }, { resetsAt: 0 }]) {
      expect(readOffer({ ...offer, balance: { ...balance, ...patch } })!.balance, JSON.stringify(patch)).toEqual({ ...balance, ...patch })
    }
  })

  it('takes an amount used that agrees with the percentage, and works it out from that where there is none', () => {
    const read = (patch: object) => readOffer({ ...offer, balance: { ...balance, ...patch } })!.balance
    for (const used of [3_600, 3_725, 3_899]) expect([read({ used }).used, usedOf(read({ used }))]).toEqual([used, used])
    // A reply may cost more than what was left.
    expect(usedOf(read({ usedPercent: 100, usedUp: true, used: 30_250 }))).toBe(30_250)
    expect(read({})).not.toHaveProperty('used')
    expect(usedOf(read({}))).toBe(3_600)
    expect(usedOf(read({ added: 10_000 }))).toBe(4_800)
    expect(usedOf(read({ usedPercent: 100, usedUp: true }))).toBe(30_000)
  })

  it('leaves out an amount used that cannot be right, and keeps the rest', () => {
    for (const used of [-1, NaN, Infinity, 3_700.5, '3700', null, 0, 3_500, 4_000, 30_000, 2 ** 60]) {
      const read = readOffer({ ...offer, balance: { ...balance, used } })!.balance
      expect(read, String(used)).toEqual(balance)
      expect(usedOf(read)).toBe(3_600)
    }
    const all = { ...balance, usedPercent: 100, usedUp: true }
    for (const used of [20_000, 100_000_001]) expect(readOffer({ ...offer, balance: { ...all, used } })!.balance).toEqual(all)
  })
})
