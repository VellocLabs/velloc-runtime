import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { REQUEST_BASES_LIMITS } from '../../../browser/modelShare/delta/requestBases'
import { revoke } from '../../../browser/modelShare/sharer/people'
import { NOW, at, must } from '../sharer/fixtures'
import { bytesOf, enveloped, hashOf, pairOf, type Conversation, type Pair, type Sent } from './pair'

/** Text that differs from seed to seed and does not repeat. */
const words = (seed: number, length: number): string => {
  let [state, out] = [seed * 7919 + 17, '']
  while (out.length < length) {
    state = (state * 48271) % 2147483647
    out += `${state.toString(36)} `
  }
  return out.slice(0, length)
}
type Message = Conversation['messages'][number]
const says = (role: 'user' | 'assistant', text: string): Message => ({ role, content: [{ type: 'text', text }] }) as Message
/** One round of an agent: a tool call and its result. */
const round = (n: number, size = 6000): Message[] => [
  { role: 'assistant', content: [{ type: 'text', text: words(n, 200) }, { type: 'tool-call', toolCallId: `call_${n}`, toolName: 'Read', args: { path: `src/${n}.ts` } }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: `call_${n}`, toolName: 'Read', result: [{ type: 'text', text: words(n + 5000, size) }] }] },
] as unknown as Message[]
const tool = (n: number, patch: object = {}) => ({
  type: 'function', name: `tool_${n}`, description: words(n + 9000, 1500),
  parameters: { type: 'object', properties: { path: { type: 'string', description: words(n, 60) } } }, ...patch,
}) as NonNullable<Conversation['tools']>[number]

let pair: Pair
let talk: Conversation
const change = (patch: Partial<Conversation>): Conversation => (talk = { ...talk, ...patch })
const append = (...messages: Message[]): Conversation => change({ messages: [...talk.messages, ...messages] })
const send = (): Promise<Sent> => pair.send(talk)
/** Sends, and expects a single change that leads to exactly the whole request. */
const sendsChange = async (bytesMax: number): Promise<Sent> => {
  const sent = await send()
  expect(sent).toMatchObject({ how: ['change'], failure: null, exact: true })
  expect(sent.bytes).toBeLessThan(bytesMax)
  return sent
}
/** What a change costs beside the new content: the hashes and the way to the place. */
const FRAME = 400

beforeEach(async () => {
  pair = await pairOf()
  talk = {
    systemPrompt: [words(1, 20_000)],
    tools: Array.from({ length: 30 }, (_, n) => tool(n)),
    messages: [says('user', words(2, 200))],
  }
  const first = await send()
  expect(first).toMatchObject({ how: ['whole'], failure: null, exact: true })
  expect(first.bytes).toBe(first.wholeBytes)
})
afterEach(async () => {
  pair.ownBases.clear()
  await pair.requests().dispose()
})

describe('a conversation that grows', () => {
  it('sends only what each round added, however long it gets', async () => {
    const sizes: number[] = []
    for (let n = 0; n < 30; n += 1) {
      const added = round(n)
      append(...added)
      sizes.push((await sendsChange(bytesOf(added) + FRAME)).bytes)
    }
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(100)
    expect(pair.provider.calls).toHaveLength(31)
  })

  it('sends the answer and the next prompt', async () => {
    append(...round(1))
    await send()
    const added = [says('assistant', words(3, 500)), says('user', words(4, 200))]
    append(...added)
    await sendsChange(bytesOf(added) + FRAME)
  })

  it('sends several results at once', async () => {
    const added = [...round(1), ...round(2), ...round(3)]
    append(...added)
    await sendsChange(bytesOf(added) + FRAME)
  })

  it('does not send an image again', async () => {
    append({ role: 'user', content: [{ type: 'image', image: `data:image/png;base64,${'iVBORw0K'.repeat(20_000)}`, mimeType: 'image/png' }] } as unknown as Message)
    expect((await send()).bytes).toBeGreaterThan(160_000)
    append(...round(1))
    await sendsChange(bytesOf(round(1)) + FRAME)
  })

  it('sends a repeated request as a change of nothing', async () => {
    const sent = await sendsChange(FRAME)
    expect(sent.payloads[0]!.diff).toEqual({ o: {} })
  })
})

describe('a request that changes elsewhere', () => {
  beforeEach(async () => {
    append(...Array.from({ length: 20 }, (_, n) => round(n)).flat())
    await sendsChange(200_000)
  })

  it.each<[string, (tools: NonNullable<Conversation['tools']>) => NonNullable<Conversation['tools']>, number]>([
    ['one added in the middle', tools => [...tools.slice(0, 9), tool(90), ...tools.slice(9)], bytesOf(tool(90))],
    ['two added far apart', tools => [tool(90), ...tools.slice(0, 20), tool(91), ...tools.slice(20)], 2 * bytesOf(tool(90))],
    ['one removed', tools => tools.filter((_, n) => n !== 11), 0],
    ['a changed description', tools => tools.map((one, n) => (n === 7 ? { ...one, description: `${one.description} More.` } : one)), 0],
    ['a new parameter', tools => tools.map((one, n) => (n === 7 ? { ...one, parameters: { type: 'object', properties: { ...(one.parameters.properties as object), limit: { type: 'number' } } } } : one)), 200],
    ['three changed, two added and one removed', tools => {
      const next = tools.map((one, n) => ([3, 9, 25].includes(n) ? { ...one, description: `Now ${one.description}` } : one))
      next.splice(15, 1)
      next.splice(6, 0, tool(90))
      next.splice(20, 0, tool(91))
      return next
    }, 2 * bytesOf(tool(90)) + 300],
    ['another order', tools => [tools[5]!, ...tools.filter((_, n) => n !== 5)], bytesOf(tool(5))],
  ])('sends only the tools that differ: %s', async (_name, edit, added) => {
    change({ tools: edit(talk.tools!) })
    await sendsChange(added + FRAME)
    // The same with messages added at the same time.
    change({ tools: edit(talk.tools!) })
    append(...round(50))
    await sendsChange(added + bytesOf(round(50)) + FRAME)
  })

  it('does not send the conversation when tools or a thinking tier come and go', async () => {
    const { tools } = talk
    change({ tools: [] })
    await sendsChange(FRAME)
    change({ tools: tools!.slice(0, 1), thinkingTier: 'high' })
    await sendsChange(bytesOf(tools![0]) + FRAME)
    change({ thinkingTier: 'low' })
    await sendsChange(FRAME)
  })

  it('sends the words that changed in the system prompt', async () => {
    const [prompt] = talk.systemPrompt as string[]
    change({ systemPrompt: [`${prompt!.slice(0, 9000)}2026-12-28${prompt!.slice(9010)}`] })
    await sendsChange(FRAME)
  })

  it('keeps the untouched messages when others are cleared, edited, added and removed between them', async () => {
    const messages = talk.messages.flatMap((message, n) => {
      if (message.role === 'tool' && n < 20) return [{ ...message, content: [{ ...(message.content as object[])[0], result: '[cleared]' }] } as Message]
      if (n === 25) return [says('user', 'A note'), message]
      return n === 30 ? [] : [message]
    })
    change({ messages })
    await sendsChange(3000)
  })

  it('finds its way back after a rewind, and in a compacted conversation', async () => {
    change({ messages: [...talk.messages.slice(0, -6), says('user', words(70, 200))] })
    await sendsChange(200 + FRAME)
    change({ messages: [says('user', words(71, 4000)), ...talk.messages.slice(-4)] })
    await sendsChange(4000 + 2 * FRAME)
  })

  it('sends a stretch that is too complex whole, and only that', async () => {
    const many = Array.from({ length: 300 }, (_, n) => says('user', words(n + 200, 60)))
    change({ messages: [...talk.messages.slice(0, 20), ...many, ...talk.messages.slice(20)] })
    await sendsChange(bytesOf(many) + 300 * 10 + FRAME)
    const others = many.map((_, n) => says('user', words(n + 700, 60)))
    change({ messages: [...talk.messages.slice(0, 20), ...others, ...talk.messages.slice(320)] })
    await sendsChange(bytesOf(others) + 300 * 10 + FRAME)
  })
})

it('keeps equal messages in place when one is added among them', async () => {
  const same = says('user', words(3, 2000))
  change({ messages: Array<Message>(20).fill(same) })
  await send()
  change({ messages: [...Array<Message>(9).fill(same), says('user', 'x'), ...Array<Message>(13).fill(same)] })
  await sendsChange(2 * bytesOf(same) + 2 * FRAME)
})

it('keeps the same requests on both sides while one of several conversations goes ahead', async () => {
  const main = talk
  const task = change({ systemPrompt: [words(90, 9000)], messages: [says('user', words(91, 9000))] })
  await send()
  talk = main
  for (let n = 0; n < REQUEST_BASES_LIMITS.perPerson - 1; n += 1) {
    append(...round(n))
    await sendsChange(bytesOf(round(n)) + FRAME)
  }
  talk = task
  append(...round(50))
  await sendsChange(bytesOf(round(50)) + FRAME)
})

it('finds the right earlier request when a session and a subtask take turns', async () => {
  append(...round(1), ...round(2))
  await send()
  const main = talk
  let sub: Conversation = { systemPrompt: [words(80, 6000)], tools: main.tools!.slice(0, 10), messages: [says('user', words(81, 900))] }
  await pair.send(sub)
  for (let n = 10; n < 14; n += 1) {
    append(...round(n))
    await sendsChange(bytesOf(round(n)) + FRAME)
    sub = { ...sub, messages: [...sub.messages, ...round(n + 100)] }
    const sent = await pair.send(sub)
    expect(sent).toMatchObject({ how: ['change'], exact: true })
    expect(sent.bytes).toBeLessThan(bytesOf(round(n + 100)) + FRAME)
  }
})

describe('when the two sides do not hold the same', () => {
  const next = (n = 1): Conversation => append(...round(n))

  it('sends the whole request once after the sharer lost it, then changes again', async () => {
    await pair.restart()
    next()
    const sent = await send()
    expect(sent).toMatchObject({ how: ['change', 'whole'], failure: null, exact: true })
    expect(pair.rows).toBe(2)
    next(2)
    await sendsChange(bytesOf(round(2)) + FRAME)
  })

  it('recovers from a change that leads elsewhere', async () => {
    pair.between = (payload, pass) => {
      if ('diff' in payload) payload.diff = { o: { row: { v: 'other' } } }
      return pass()
    }
    next()
    expect(await send()).toMatchObject({ how: ['change', 'whole'], failure: null, exact: true })
    pair.between = null
    next(2)
    await sendsChange(bytesOf(round(2)) + FRAME)
  })

  it('sends whole requests to a sharer that keeps none', async () => {
    pair.ownBases.clear()
    pair.between = async (_payload, pass) => {
      const { kept: _kept, ...answer } = (await pass()) as { kept?: true }
      return answer
    }
    for (const n of [1, 2]) {
      next(n)
      expect(await send()).toMatchObject({ how: ['whole'], exact: true })
    }
  })

  it('sends the whole request to a sharer that no longer reads changes', async () => {
    pair.between = (payload, pass) => {
      if ('diff' in payload) delete payload.hash
      return pass()
    }
    next()
    expect(await send()).toMatchObject({ how: ['change', 'whole'], failure: null, exact: true })
  })

  it('does not take a request with no answer for kept, nor sends it again', async () => {
    pair.between = async (_payload, pass) => {
      await pass()
      throw new Error('the connection broke')
    }
    next()
    expect(await send()).toMatchObject({ how: ['change'], failure: 'sharer_offline' })
    pair.between = null
    next(2)
    await sendsChange(bytesOf([...round(1), ...round(2)]) + FRAME)
  })

  it('goes on with changes after a refusal, whether or not the request was kept', async () => {
    const refusedAs = async (failure: string): Promise<void> => {
      next(Number(failure.length))
      expect(await send()).toMatchObject({ how: ['change'], failure })
    }
    const { state } = pair
    pair.state = { ...state, invites: state.invites.map(share => ({ ...share, rules: { ...share.rules!, models: [] } })) }
    await refusedAs('model_not_shared')
    pair.state = { ...state, credentials: state.credentials.map(one => ({ ...one, paused: true })) }
    await refusedAs('paused')
    pair.state = state
    next(40)
    await sendsChange(bytesOf([...round(6), ...round(40)]) + FRAME)
  })

  it('rebuilds nothing for someone over the request rate', async () => {
    pair = await pairOf({ perMinute: 2 })
    await send()
    next()
    await sendsChange(bytesOf(round(1)) + FRAME)
    next(2)
    const over = await send()
    expect(over).toMatchObject({ how: ['change'], failure: 'busy' })
    // A change that cannot be rebuilt gets the same answer: nobody looked.
    const caller = { connectionId: 'c', credentialId: pair.credentialId, signal: new AbortController().signal }
    const strange = { ...over.payloads[0], base: await hashOf('unknown') }
    expect(await pair.requests().start(caller, enveloped(strange))).toMatchObject({ ok: false, refusal: 'busy' })
    pair.clock.ms += 61_000
    next(3)
    await sendsChange(bytesOf([...round(2), ...round(3)]) + FRAME)
  })

  it('refuses a change that grows past the size limit', async () => {
    pair = await pairOf({ requestBytes: 90_000 })
    await send()
    append(...round(1, 30_000))
    expect(await send()).toMatchObject({ how: ['change'], failure: 'request_too_large' })
    change({ messages: [says('user', 'Short again')] })
    await sendsChange(FRAME)
  })
})

describe('who can refer to a request', () => {
  it('is only the person who sent it, while they have access', async () => {
    const caller = (credentialId: string) => ({ connectionId: 'c', credentialId, signal: new AbortController().signal })
    const [bob] = pair.state.credentials.map(one => ({ ...one, id: 'B'.repeat(22), name: 'Bob' }))
    pair.state = { ...pair.state, credentials: [...pair.state.credentials, bob!] }
    const { payloads } = await sendsChange(FRAME)
    expect(await pair.requests().start(caller(bob!.id), enveloped(payloads[0]))).toEqual({ ok: false, needFull: true })
    expect(await pair.requests().start(caller(pair.credentialId), enveloped(payloads[0]))).toMatchObject({ ok: true, kept: true })

    const before = pair.state
    pair.state = must(revoke(pair.state, at(NOW), pair.credentialId)).state
    pair.requests().peopleChanged()
    pair.state = before
    expect(await pair.requests().start(caller(pair.credentialId), enveloped(payloads[0]))).toEqual({ ok: false, needFull: true })
  })

  it('is nobody when access ended while the request was being hashed', async () => {
    const { payloads } = await sendsChange(FRAME)
    const caller = { connectionId: 'c', credentialId: pair.credentialId, signal: new AbortController().signal }
    pair.ownBases.clear()
    const [whole] = (await send()).payloads
    await pair.restart()

    const before = pair.state
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce((...args) => {
      pair.state = must(revoke(pair.state, at(NOW), pair.credentialId)).state
      return digest(...args)
    })
    const answer = await pair.requests().start(caller, enveloped(whole))
    spy.mockRestore()
    expect(answer).toEqual({ ok: false, refusal: 'revoked' })
    pair.state = before
    expect(await pair.requests().start(caller, enveloped(payloads[0]))).toEqual({ ok: false, needFull: true })
  })

  it('is nobody once it is too old', async () => {
    pair = await pairOf({ bases: { ...REQUEST_BASES_LIMITS, idleMs: 20 } })
    await send()
    await new Promise(resolve => setTimeout(resolve, 60))
    append(...round(1))
    expect(await send()).toMatchObject({ how: ['change', 'whole'], failure: null, exact: true })
  })
})

it('reads a rebuilt request in the closed format', async () => {
  const [whole] = (await (async () => {
    pair.ownBases.clear()
    return send()
  })()).payloads
  const base = await hashOf(whole)
  const named = { ...whole!, providerId: 'x' }
  const delta = { base, hash: await hashOf(named), diff: { o: { providerId: { v: 'x' } }, k: Object.keys(named) } }
  const caller = { connectionId: 'c', credentialId: pair.credentialId, signal: new AbortController().signal }
  await expect(pair.requests().start(caller, enveloped(delta))).rejects.toMatchObject({ code: 'bad_payload' })
})
