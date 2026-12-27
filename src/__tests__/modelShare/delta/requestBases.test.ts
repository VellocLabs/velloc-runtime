import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createRequestBases, type RequestBase, type RequestBases } from '../../../browser/modelShare/delta/requestBases'

const base = (hash: string, bytes = 10): RequestBase => ({ hash, encoded: new Uint8Array(bytes) })
const hashes = (bases: RequestBases, person: string): string[] => bases.of(person).map(({ hash }) => hash)

describe('the requests kept', () => {
  let bases: RequestBases
  beforeEach(() => {
    vi.useFakeTimers()
    bases = createRequestBases({ perPerson: 3, personBytes: 100, totalBytes: 150, idleMs: 1000 })
  })
  afterEach(() => {
    bases.clear()
    vi.useRealTimers()
  })

  it('are the few kept last, whichever were used since', () => {
    for (const hash of ['a', 'b', 'c']) bases.keep('ada', base(hash))
    bases.find('ada', 'a')
    bases.keep('ada', base('d'))
    expect(hashes(bases, 'ada')).toEqual(['b', 'c', 'd'])
    bases.keep('ada', base('b'))
    expect(hashes(bases, 'ada')).toEqual(['c', 'd', 'b'])
  })

  it('stay within the size for one person and for all', () => {
    bases.keep('ada', base('a', 60))
    bases.keep('ada', base('b', 60))
    expect(hashes(bases, 'ada')).toEqual(['b'])
    bases.keep('bob', base('c', 95))
    expect([hashes(bases, 'ada'), hashes(bases, 'bob')]).toEqual([[], ['c']])
    bases.keep('bob', base('d', 101))
    expect(hashes(bases, 'bob')).toEqual([])
  })

  it('go after a while, unless kept again', () => {
    bases.keep('ada', base('a'))
    bases.keep('ada', base('b'))
    vi.advanceTimersByTime(900)
    bases.keep('ada', base('a'))
    vi.advanceTimersByTime(900)
    expect(hashes(bases, 'ada')).toEqual(['a'])
    vi.advanceTimersByTime(200)
    expect(hashes(bases, 'ada')).toEqual([])
  })

  it('are found under their person alone, and go with them', () => {
    bases.keep('ada', base('a'))
    bases.keep('bob', base('b'))
    expect(bases.find('bob', 'a')).toBeUndefined()
    bases.retain(person => person === 'bob')
    expect([hashes(bases, 'ada'), hashes(bases, 'bob')]).toEqual([[], ['b']])
  })
})
