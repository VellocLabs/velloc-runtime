import { describe, expect, it } from 'vitest'

import { alignItems } from '../../../browser/modelShare/delta/alignItems'
import { applyChange, changeBetween } from '../../../browser/modelShare/delta/jsonChange'

type Dict = Record<string, unknown>
const json = (value: unknown): string => JSON.stringify(value)
const wire = <T>(value: T): T => JSON.parse(json(value)) as T
const goesTo = (before: Dict, after: Dict): string => {
  const was = json(before)
  const change = wire(changeBetween(before, after))
  expect(json(applyChange(before, change))).toBe(json(after))
  expect(json(before)).toBe(was)
  return json(change)
}

describe('a change', () => {
  it('keeps the order of keys, also of ones that come and go', () => {
    expect(goesTo({ a: 1, b: 'text', c: [1] }, { c: [1], a: 1, d: null })).not.toContain('text')
    goesTo({ '2': 'x', b: 1 }, { b: 1, '10': 'y', '2': 'x' })
  })

  it('treats __proto__ as a key like any other', () => {
    const [before, after] = ['{"__proto__":{"a":1},"b":2}', '{"b":2,"__proto__":{"a":2}}'].map(text => JSON.parse(text) as Dict)
    goesTo(before!, after!)
    goesTo({ b: 2 }, after!)
    expect(({} as Dict).a).toBeUndefined()
  })

  it('may cut a string inside a character', () => {
    goesTo({ text: 'so \u{1F600} it goes on for a while here' }, { text: 'so \u{1F601} it goes on for a while here' })
  })

  it('replaces what is nested very deep as a whole', () => {
    const deep = (leaf: string): Dict => JSON.parse(`${'{"a":['.repeat(200)}"${leaf}"${']}'.repeat(200)}`) as Dict
    goesTo(deep('one'), deep('two'))
  })

  it('leads to the right value for any two', () => {
    let state = 20_261_228
    const pick = (below: number): number => (state = (state * 48271) % 2147483647) % below
    const make = (depth: number): unknown => {
      switch (pick(depth > 0 ? 6 : 4)) {
        case 0: return pick(5)
        case 1: return 's\u{1F600}\u00e9'.repeat(pick(9)) + pick(4)
        case 2: return null
        case 3: return pick(2) === 1
        case 4: return Array.from({ length: pick(6) }, () => make(depth - 1))
        default: return Object.fromEntries(Array.from({ length: pick(4) }, () => [`k${pick(4)}`, make(depth - 1)]))
      }
    }
    const edit = (value: unknown, depth: number): unknown => {
      if (pick(5) === 0) return make(Math.max(depth, 0))
      if (typeof value === 'string') return `${value.slice(0, pick(9))}\u{1F601}${value.slice(pick(9))}`
      if (Array.isArray(value)) {
        return value.flatMap(item => [[], [make(1), item], [item], [item], [edit(item, depth - 1)], [edit(item, depth - 1)]][pick(6)]!)
      }
      if (typeof value !== 'object' || value === null) return value
      return Object.fromEntries(Object.entries(value).filter(() => pick(6) > 0).map(([key, item]) => [key, edit(item, depth - 1)]))
    }
    for (let i = 0; i < 20_000; i += 1) {
      const before = wire({ root: make(4), more: make(3) })
      goesTo(before, wire(edit(before, 4) as Dict) ?? {})
    }
  })
})

describe('a change that does not fit', () => {
  const before = { text: 'abcdef', list: [1, 2, 3], inner: { a: 1 } }
  it.each<[string, unknown]>([
    ['nothing', null],
    ['no known kind', {}],
    ['two kinds', { v: 1, s: [0, 0, ''] }],
    ['a string whose kept ends overlap', { o: { text: { s: [4, 4, ''] } } }],
    ['a negative length', { o: { text: { s: [-1, 0, 'x'] } } }],
    ['a string change of a list', { o: { list: { s: [0, 0, 'x'] } } }],
    ['a list that is not used up', { o: { list: { a: [2] } } }],
    ['more items than there are', { o: { list: { a: [4] } } }],
    ['a step of zero', { o: { list: { a: [3, 0] } } }],
    ['a step that is no whole number', { o: { list: { a: [1.5, 1.5] } } }],
    ['a change past the end', { o: { list: { a: [3, { o: {} }] } } }],
    ['a changed key that is not there', { o: { other: { o: {} } } }],
    ['a listed key without a value', { o: {}, k: ['text', 'list', 'inner', 'more'] }],
    ['a listed key changed from nothing', { o: { more: { s: [0, 0, 'x'] } }, k: ['more'] }],
    ['a key listed twice', { o: {}, k: ['text', 'text'] }],
    ['keys that are no strings', { o: {}, k: [1] }],
  ])('is unusable: %s', (_name, change) => {
    expect(applyChange(before, wire(change))).toBeUndefined()
  })

  it('is unusable when it is nested too deep', () => {
    const value = JSON.parse(`${'['.repeat(100)}1${']'.repeat(100)}`) as unknown
    const change = JSON.parse(`${'{"a":['.repeat(100)}{"v":2},-1${']}'.repeat(100)}`) as unknown
    expect(applyChange(value, change)).toBeUndefined()
  })
})

describe('pairing items', () => {
  it('goes on after changes at both ends of a long list', () => {
    const items = Array.from({ length: 3000 }, (_, n) => `item ${n}`)
    const pairs = alignItems(items, ['new', ...items.slice(1, -1), 'other', 'last'])
    expect(pairs.filter(([i, j]) => j === i)).toHaveLength(2998)
  })

  it('pairs only in order', () => {
    expect(alignItems(['a', 'b', 'c', 'd'], ['c', 'd', 'a', 'b'])).toHaveLength(2)
    expect(alignItems([], ['a'])).toEqual([])
  })

  it('stops comparing when a request has too many changed stretches', () => {
    const stretch = (n: number, end: string) => Array.from({ length: 100 }, (_, i) => `a changed item of stretch ${n}, ${i} ${end}`)
    const list = (end: string) => Array.from({ length: 30 }, (_, n) => [`mark ${n}`, ...stretch(n, end)]).flat()
    const pairs = alignItems(list('was'), list('is now'))
    // Twenty stretches of 100 by 100 are what the budget allows; the marks stay paired.
    expect(pairs).toHaveLength(30 + 20 * 100)
  })
})
