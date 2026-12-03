/**
 * Writing an edited body as the codec wrote it (models/drivers/hostValue.ts
 * `writeEditedHostJson` / `rewriteHostJsonBody`): every dict sorted, host
 * escaping, and a number keeps the form of the equal number at its path.
 */
import { describe, expect, it } from 'vitest'
import {
  HostDouble,
  HostInt,
  hostValueFromJs,
  parseHostJson,
  rewriteHostJsonBody,
  writeEditedHostJson,
  writeHostJson,
  type HostValue,
} from '../models/drivers/hostValue'

const read = (text: string): HostValue => parseHostJson(text)!

describe('writeEditedHostJson', () => {
  it('an unedited value is written byte for byte as writeHostJson wrote it', () => {
    const tree = new Map<string, HostValue>([
      ['z', new HostDouble(2)],
      ['a', [new HostInt(1), new HostDouble(1e12), new HostDouble(0.5), '<b>', null, true]],
      ['m', new Map<string, HostValue>([['zeta', new HostInt(1)], ['alpha', new HostDouble(3)]])],
    ])
    const text = writeHostJson(tree)
    expect(writeEditedHostJson(read(text), JSON.parse(text))).toBe(text)
  })

  it('a sorted dict stays sorted: keys a hook adds take their sorted place, at every level', () => {
    const before = writeHostJson(hostValueFromJs({ contents: [], generationConfig: {}, tools: [] })!)
    const after = { ...JSON.parse(before), sessionId: 's', nested: { y: 1, b: 2 } }
    expect(writeEditedHostJson(read(before), after)).toBe(
      '{"contents":[],"generationConfig":{},"nested":{"b":2,"y":1},"sessionId":"s","tools":[]}',
    )
  })

  it('a dict the hook built in its own order is written sorted', () => {
    expect(writeEditedHostJson(read('{"tools":[]}'), { tools: [{ name: 'T', description: 'd', parameters: { type: 'object' } }] }))
      .toBe('{"tools":[{"description":"d","name":"T","parameters":{"type":"object"}}]}')
  })

  it('numbers: an unchanged double keeps its form; a new or changed one is classified as the host reads it', () => {
    const before = writeHostJson(new Map<string, HostValue>([['t', new HostDouble(1)], ['u', new HostDouble(1)]]))
    expect(before).toBe('{"t":1.0,"u":1.0}')
    expect(writeEditedHostJson(read(before), { t: 1, u: 2, big: 1.5e12, int: 7, neg0: -0, nan: Number.NaN }))
      .toBe('{"big":1.5e+12,"int":7,"nan":null,"neg0":0,"t":1.0,"u":2}')
  })

  it('strings and keys use the host escaping', () => {
    expect(writeEditedHostJson(undefined, { 'k<': 'a<b \u0001' })).toBe('{"k\\u003C":"a\\u003Cb\\u2028\\u0001"}')
  })

  it('a value with no counterpart is written as hostValueFromJs reads it', () => {
    const value = { b: [1, 2.5, { z: null, a: 'x' }], a: false }
    expect(writeEditedHostJson(undefined, value)).toBe(writeHostJson(hostValueFromJs(value)!))
  })

  it('a member that JSON would drop is dropped; one in a list is null', () => {
    expect(writeEditedHostJson(undefined, { a: undefined, b: [undefined] })).toBe('{"b":[null]}')
  })

  it('refuses a value that is not JSON', () => {
    expect(() => writeEditedHostJson(undefined, { n: 1n })).toThrow(/not JSON/)
  })

  it('rewriteHostJsonBody reads the bytes before and writes the bytes after', () => {
    const before = new TextEncoder().encode('{"a":{"x":2,"y":1},"b":1.0}')
    const out = new TextDecoder().decode(rewriteHostJsonBody(before, { b: 1, a: { y: 1, x: 3 }, c: 0 }))
    expect(out).toBe('{"a":{"x":3,"y":1},"b":1.0,"c":0}')
  })

  it('rewriteHostJsonBody over bytes that are not JSON writes the value as new', () => {
    const out = new TextDecoder().decode(rewriteHostJsonBody(new TextEncoder().encode('nope'), { b: 1, a: 2 }))
    expect(out).toBe('{"a":2,"b":1}')
  })
})
