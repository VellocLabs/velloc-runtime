import { beforeEach, describe, expect, it } from 'vitest'

import { createSharedStarts, type SharedStarts } from '../../../browser/modelShare/consumer/sharedStart'

const BLOCK = 256
const HOUR = 60 * 60_000
const system = 'You help with code. '.repeat(400)
const tools = [{ name: 'Read', description: 'Reads a file. '.repeat(200), parameters: { type: 'object' } }]
const said = (role: string, text: string) => ({ role, content: [{ type: 'text', text: `${text} `.repeat(200) }] })
const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength
const FRONT = jsonBytes(system) + jsonBytes(tools)
const request = (messages: unknown[], patch: Record<string, unknown> = {}) => ({ row: 'one', messages, system, tools, maxOutputTokens: 100, ...patch })

let now: number
let starts: SharedStarts
/** Sends it and tells what it shares with those sent before. */
const send = (asked: Record<string, unknown>, place = 'ada'): number => {
  const { same, taken } = starts.measure(place, asked)
  taken()
  return same
}
beforeEach(() => {
  now = 1_000_000
  starts = createSharedStarts(() => now)
})

describe('how much a request begins like an earlier one', () => {
  const first = [said('user', 'one')]
  const second = [...first, said('assistant', 'two'), said('user', 'three')]

  it('is nothing for the first request', () => {
    expect(send(request(first))).toBe(0)
  })

  it('has all of the system text, the tools and the earlier messages while a conversation grows', () => {
    send(request(first))
    const same = send(request(second))
    // All but the bracket that ended the list, down to a whole block.
    expect(same).toBe(FRONT + Math.floor((jsonBytes(first) - 1) / BLOCK) * BLOCK)
    expect(send(request(second))).toBe(FRONT + jsonBytes(second))
  })

  it('does not depend on the output cap or the thinking tier', () => {
    send(request(first))
    expect(send(request(first, { maxOutputTokens: 7, thinkingTier: 'high' }))).toBe(FRONT + jsonBytes(first))
  })

  it('has the system text and the tools for another conversation', () => {
    send(request(first))
    expect(send(request([said('user', 'else')]))).toBe(FRONT)
  })

  it('is nothing after a change of the model, and is there again when the model comes back', () => {
    send(request(first))
    expect(send(request(second, { row: 'two' }))).toBe(0)
    expect(send(request(second))).toBeGreaterThan(FRONT)
  })

  it('ends in a changed system text or in changed tools, with the other of the two whole and no messages', () => {
    send(request(first))
    const changed = `${system.slice(0, 3 * BLOCK + 10)}CHANGED${system.slice(3 * BLOCK + 10)}`
    expect(send(request(first, { system: changed }))).toBe(jsonBytes(tools) + 3 * BLOCK)
    starts = createSharedStarts(() => now)
    send(request(first))
    expect(send(request(first, { tools: [...tools, { name: 'Edit', parameters: {} }] })))
      .toBe(jsonBytes(system) + Math.floor((jsonBytes(tools) - 1) / BLOCK) * BLOCK)
    // Neither is the same: the one that begins alike for longer counts.
    starts = createSharedStarts(() => now)
    send(request(first))
    expect(send(request(first, { system: changed, tools: [{ name: 'Edit', parameters: {} }] }))).toBe(3 * BLOCK)
    expect(send(request(first, { system: 'Other', tools: undefined }))).toBe(0)
  })

  it('counts bytes, not characters', () => {
    const chinese = '你好'.repeat(1_000)
    send(request([], { system: chinese, tools: undefined }))
    expect(send(request([], { system: chinese, tools: undefined }))).toBe(6_002 + 2)
  })

  it('takes the most that any earlier one shares', () => {
    send(request(second))
    send(request([said('user', 'else')]))
    expect(send(request([...second, said('assistant', 'four')]))).toBeGreaterThan(FRONT + jsonBytes(second) - BLOCK - 1)
  })

  it('compares only with what the sharer took, at the same place', () => {
    starts.measure('ada', request(first))
    expect(send(request(first))).toBe(0)
    expect(send(request(first), 'bob')).toBe(0)
  })

  it('forgets a request after an hour', () => {
    send(request(first))
    now += HOUR - 1
    expect(starts.measure('ada', request(first)).same).toBeGreaterThan(0)
    now += 1
    expect(send(request(first))).toBe(0)
  })

  it('still knows a conversation while another one makes many requests', () => {
    send(request(second))
    let long = [said('user', 'busy')]
    for (let turn = 0; turn < 40; turn += 1) {
      long = [...long, said('assistant', `turn ${turn}`)]
      send(request(long))
    }
    expect(starts.measure('ada', request(second)).same).toBe(FRONT + jsonBytes(second))
    // Of requests that do not go on from each other only the latest are kept.
    for (let turn = 0; turn < 32; turn += 1) send(request([said('user', `chat ${turn}`)]))
    expect(starts.measure('ada', request(second)).same).toBe(FRONT)
  })
})
